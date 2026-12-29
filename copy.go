package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"strings"

	"github.com/pkg/sftp"
)

// Copying between two servers. The data goes through this computer, from one
// SFTP session into the other, and is never written to the local disk. The
// servers do not need to reach each other.

// copyPartSuffix marks a file that is still being copied.
const copyPartSuffix = ".gophershell-part"

// CopyToServer copies a file or folder of one connection into the folder dstDir
// of another, in the background. It returns the transfer ID. Files that already
// exist there are replaced, each one only after its new content has arrived.
func (a *App) CopyToServer(srcConnID, srcPath string, isDir bool, dstConnID, dstDir string) (string, error) {
	src, err := a.sftpClient(srcConnID)
	if err != nil {
		return "", err
	}
	dst, err := a.sftpClient(dstConnID)
	if err != nil {
		return "", err
	}
	target, err := a.getConn(dstConnID)
	if err != nil {
		return "", err
	}
	dstDir = path.Clean(dstDir)
	if info, err := dst.Stat(dstDir); err != nil {
		return "", fmt.Errorf("folder %s on %s: %w", dstDir, target.client.name, err)
	} else if !info.IsDir() {
		return "", errors.New(dstDir + " on " + target.client.name + " is not a folder")
	}

	name := path.Base(srcPath)
	info := Transfer{
		ConnID: srcConnID, Kind: "copy", Name: name,
		Dest: target.client.name + ":" + dstDir, DestConnID: dstConnID, DestDir: dstDir,
	}
	return a.startTransfer(info, func(ctx context.Context, t *transfer) error {
		return copyTree(ctx, src, dst, path.Clean(srcPath), path.Join(dstDir, name), isDir, t)
	}), nil
}

// copyTree copies the remote file or folder from to the path to on the other
// server. Symlinks and special files inside a folder are skipped.
func copyTree(ctx context.Context, src, dst *sftp.Client, from, to string, isDir bool, t *transfer) error {
	type job struct {
		from, to string
		mode     fs.FileMode
	}
	var dirs, files []job
	var total int64
	if !isDir {
		info, err := src.Stat(from)
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return errors.New(from + " is not a regular file")
		}
		total = info.Size()
		files = append(files, job{from, to, info.Mode()})
	} else {
		walker := src.Walk(from)
		for walker.Step() {
			if err := walker.Err(); err != nil {
				return err
			}
			rel := strings.TrimPrefix(strings.TrimPrefix(walker.Path(), from), "/")
			target := path.Join(to, rel)
			if target != to && !strings.HasPrefix(target, to+"/") {
				return fmt.Errorf("refusing remote path outside the folder: %q", rel)
			}
			info := walker.Stat()
			switch {
			case info.IsDir():
				dirs = append(dirs, job{walker.Path(), target, info.Mode()})
			case info.Mode().IsRegular():
				total += info.Size()
				files = append(files, job{walker.Path(), target, info.Mode()})
			}
		}
	}
	t.setTotal(total, len(files))

	for _, j := range dirs {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := dst.MkdirAll(j.to); err != nil {
			return fmt.Errorf("create %s: %w", j.to, err)
		}
	}
	for _, j := range files {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := copyOne(ctx, src, dst, j.from, j.to, j.mode, t.add); err != nil {
			return fmt.Errorf("copy %s: %w", path.Base(j.from), err)
		}
	}
	return nil
}

// copyOne streams one file into a temporary file next to the target and then
// renames it over the target. A failed or cancelled copy leaves an existing
// file as it was, and copying a file onto itself cannot empty it.
func copyOne(ctx context.Context, src, dst *sftp.Client, from, to string, mode fs.FileMode, add func(int64)) (err error) {
	in, err := src.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()

	part := to + "." + newID() + copyPartSuffix
	out, err := dst.OpenFile(part, os.O_WRONLY|os.O_CREATE|os.O_EXCL)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = dst.Remove(part)
		}
	}()
	// Before any content arrives, so a private file is never readable by others.
	// Servers without permissions (some SFTP gateways) may refuse this.
	_ = out.Chmod(mode.Perm())

	// WriteTo reads with several requests in flight; the pipe hands the data
	// to the writer, which does the same.
	r, w := io.Pipe()
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, err := in.WriteTo(w)
		w.CloseWithError(err)
	}()
	_, err = out.ReadFromWithConcurrency(&progressReader{ctx: ctx, r: r, add: add}, uploadConcurrency)
	r.CloseWithError(io.ErrClosedPipe) // stops the reader when writing failed
	<-done
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	if err = dst.PosixRename(part, to); err == nil {
		return nil
	}
	// Without the posix-rename extension a rename does not replace a file.
	if info, serr := dst.Lstat(to); serr == nil && !info.IsDir() {
		if rerr := dst.Remove(to); rerr != nil {
			return rerr
		}
	}
	err = dst.Rename(part, to)
	return err
}
