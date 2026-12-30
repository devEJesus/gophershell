package main

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// progressInterval limits "transfer:update" events to a few per second per transfer.
const progressInterval = 150 * time.Millisecond

// Transfer is the state of one background upload, download or copy, sent to the UI
// on the "transfer:update" event.
type Transfer struct {
	ID     string `json:"id"`
	ConnID string `json:"connId"`
	Kind   string `json:"kind"`  // "upload", "download" or "copy" (server to server)
	Name   string `json:"name"`  // file or folder name shown in the UI
	Dest   string `json:"dest"`  // remote folder for uploads, local path for downloads
	Total  int64  `json:"total"` // bytes; -1 while still counting
	Done   int64  `json:"done"`  // bytes copied so far
	Files  int    `json:"files"` // number of files
	State  string `json:"state"` // "running", "done", "error" or "cancelled"
	Error  string `json:"error"`
	// The other connection and folder of a copy between servers.
	DestConnID string `json:"destConnId"`
	DestDir    string `json:"destDir"`
}

type transfer struct {
	mu       sync.Mutex
	info     Transfer
	lastEmit time.Time
	emit     func(Transfer)
	cancel   context.CancelFunc
}

func (t *transfer) setTotal(total int64, files int) {
	t.mu.Lock()
	t.info.Total, t.info.Files = total, files
	t.mu.Unlock()
	t.publish(true)
}

func (t *transfer) add(n int64) {
	t.mu.Lock()
	t.info.Done += n
	t.mu.Unlock()
	t.publish(false)
}

// publish sends a snapshot; unless forced, at most once per progressInterval.
func (t *transfer) publish(force bool) {
	t.mu.Lock()
	if !force && time.Since(t.lastEmit) < progressInterval {
		t.mu.Unlock()
		return
	}
	t.lastEmit = time.Now()
	snapshot := t.info
	t.mu.Unlock()
	t.emit(snapshot)
}

// startTransfer runs fn in the background and reports its progress and outcome.
func (a *App) startTransfer(info Transfer, fn func(ctx context.Context, t *transfer) error) string {
	ctx, cancel := context.WithCancel(context.Background())
	info.ID = newID()
	info.Total = -1
	info.State = "running"
	t := &transfer{info: info, cancel: cancel, emit: func(tr Transfer) { a.emit("transfer:update", tr) }}

	a.transfersMu.Lock()
	a.transfers[info.ID] = t
	a.transfersMu.Unlock()
	t.publish(true)

	go func() {
		defer cancel()
		err := fn(ctx, t)
		t.mu.Lock()
		switch {
		case ctx.Err() != nil:
			t.info.State = "cancelled"
		case err != nil:
			t.info.State = "error"
			t.info.Error = err.Error()
		default:
			t.info.State = "done"
		}
		t.mu.Unlock()
		t.publish(true)

		a.transfersMu.Lock()
		delete(a.transfers, info.ID)
		a.transfersMu.Unlock()
		trimMemory()
	}()
	return info.ID
}

func (a *App) CancelTransfer(id string) {
	a.transfersMu.Lock()
	t := a.transfers[id]
	a.transfersMu.Unlock()
	if t != nil {
		t.cancel()
	}
}

// uploadConcurrency is how many 32 KB write requests an upload keeps in flight
// (pkg/sftp's default is 64, which holds 2 MB per file). 16 is 512 KB, still about
// 5 MB/s on a 100 ms link.
const uploadConcurrency = 16

// StartDownload asks where to save a remote file or folder and downloads it in
// the background. It returns the transfer ID, or "" when the user cancels.
func (a *App) StartDownload(connID, remotePath string, isDir bool) (string, error) {
	client, err := a.sftpClient(connID)
	if err != nil {
		return "", err
	}
	name := path.Base(remotePath)
	var dest string
	if isDir {
		dest, err = runtime.OpenDirectoryDialog(a.ctx, runtime.OpenDialogOptions{Title: "Download " + name + " into…"})
	} else {
		dest, err = runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{Title: "Download " + name, DefaultFilename: name})
	}
	if err != nil || dest == "" {
		return "", err
	}
	info := Transfer{ConnID: connID, Kind: "download", Name: name, Dest: dest}
	return a.startTransfer(info, func(ctx context.Context, t *transfer) error {
		return downloadTree(ctx, client, remotePath, dest, isDir, t)
	}), nil
}

// PickUpload asks for local files (or one folder) to upload into remoteDir and
// returns their paths, so the window can ask before anything is replaced.
func (a *App) PickUpload(remoteDir string, folder bool) ([]string, error) {
	if folder {
		dir, err := runtime.OpenDirectoryDialog(a.ctx, runtime.OpenDialogOptions{Title: "Upload a folder to " + remoteDir})
		if err != nil || dir == "" {
			return []string{}, err
		}
		return []string{dir}, nil
	}
	return runtime.OpenMultipleFilesDialog(a.ctx, runtime.OpenDialogOptions{Title: "Upload to " + remoteDir})
}

// UploadPaths uploads local files and folders into remoteDir in the background.
// Used directly for drag and drop.
func (a *App) UploadPaths(connID, remoteDir string, paths []string) (string, error) {
	if len(paths) == 0 {
		return "", nil
	}
	client, err := a.sftpClient(connID)
	if err != nil {
		return "", err
	}
	name := filepath.Base(paths[0])
	if len(paths) > 1 {
		name = fmt.Sprintf("%s and %d more", name, len(paths)-1)
	}
	info := Transfer{ConnID: connID, Kind: "upload", Name: name, Dest: remoteDir}
	return a.startTransfer(info, func(ctx context.Context, t *transfer) error {
		return uploadTree(ctx, client, paths, remoteDir, t)
	}), nil
}

// uploadTree copies local files and folders (recursively) into remoteDir.
// Symlinks and special files are skipped.
func uploadTree(ctx context.Context, client *sftp.Client, localPaths []string, remoteDir string, t *transfer) error {
	type job struct {
		local, remote string
		dir           bool
	}
	var jobs []job
	var total int64
	files := 0
	for _, root := range localPaths {
		base := path.Join(remoteDir, filepath.Base(root))
		err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			rel, _ := filepath.Rel(root, p)
			remote := base
			if rel != "." {
				remote = path.Join(base, filepath.ToSlash(rel))
			}
			switch {
			case d.IsDir():
				jobs = append(jobs, job{p, remote, true})
			case d.Type().IsRegular():
				info, err := d.Info()
				if err != nil {
					return err
				}
				total += info.Size()
				files++
				jobs = append(jobs, job{p, remote, false})
			}
			return nil
		})
		if err != nil {
			return err
		}
	}
	t.setTotal(total, files)

	for _, j := range jobs {
		if err := ctx.Err(); err != nil {
			return err
		}
		if j.dir {
			if err := client.MkdirAll(j.remote); err != nil {
				return fmt.Errorf("create %s: %w", j.remote, err)
			}
			continue
		}
		if err := uploadOne(ctx, client, j.local, j.remote, t.add); err != nil {
			return fmt.Errorf("upload %s: %w", filepath.Base(j.local), err)
		}
	}
	return nil
}

func uploadOne(ctx context.Context, client *sftp.Client, localPath, remotePath string, add func(int64)) error {
	src, err := os.Open(localPath)
	if err != nil {
		return err
	}
	defer src.Close()
	// The new content goes next to the target and replaces it only when complete,
	// so a failed or cancelled upload leaves an existing file as it was.
	target := resolveLink(client, remotePath)
	old, statErr := client.Stat(target)
	part := target + "." + newID() + copyPartSuffix
	dst, err := client.OpenFile(part, os.O_WRONLY|os.O_CREATE|os.O_EXCL)
	inPlace := false
	if err != nil {
		// A writable file in a folder we cannot add to can only be written over.
		if statErr != nil || !errors.Is(err, os.ErrPermission) {
			return err
		}
		if dst, err = client.OpenFile(target, os.O_WRONLY|os.O_TRUNC); err != nil {
			return err
		}
		inPlace = true
	} else if statErr == nil {
		_ = dst.Chmod(old.Mode().Perm())
	}
	_, err = dst.ReadFromWithConcurrency(&progressReader{ctx: ctx, r: src, add: add}, uploadConcurrency)
	if cerr := dst.Close(); err == nil {
		err = cerr
	}
	if inPlace {
		return err
	}
	if err == nil {
		err = replaceRemote(client, part, target)
	}
	if err != nil {
		_ = client.Remove(part)
	}
	return err
}

// resolveLink follows symlinks, so that writing to one changes the file it
// points to and keeps the link.
func resolveLink(client *sftp.Client, p string) string {
	for range 8 {
		info, err := client.Lstat(p)
		if err != nil || info.Mode()&os.ModeSymlink == 0 {
			break
		}
		to, err := client.ReadLink(p)
		if err != nil {
			break
		}
		if !path.IsAbs(to) {
			to = path.Join(path.Dir(p), to)
		}
		p = to
	}
	return p
}

// replaceRemote renames part over target.
func replaceRemote(client *sftp.Client, part, target string) error {
	if err := client.PosixRename(part, target); err == nil {
		return nil
	}
	// Without the posix-rename extension a rename does not replace a file.
	if info, err := client.Lstat(target); err == nil && !info.IsDir() {
		if err := client.Remove(target); err != nil {
			return err
		}
	}
	return client.Rename(part, target)
}

// downloadTree copies a remote file to localDest, or a remote folder (recursively)
// into the local folder localDest.
func downloadTree(ctx context.Context, client *sftp.Client, remotePath, localDest string, isDir bool, t *transfer) error {
	if !isDir {
		info, err := client.Stat(remotePath)
		if err != nil {
			return err
		}
		t.setTotal(info.Size(), 1)
		return downloadOne(ctx, client, remotePath, localDest, t.add)
	}

	root := filepath.Join(localDest, path.Base(remotePath))
	type job struct {
		remote, local string
		dir           bool
	}
	var jobs []job
	var total int64
	files := 0
	walker := client.Walk(remotePath)
	for walker.Step() {
		if err := walker.Err(); err != nil {
			return err
		}
		rel := strings.TrimPrefix(strings.TrimPrefix(walker.Path(), remotePath), "/")
		local, err := safeJoin(root, rel)
		if err != nil {
			return err
		}
		info := walker.Stat()
		switch {
		case info.IsDir():
			jobs = append(jobs, job{walker.Path(), local, true})
		case info.Mode().IsRegular():
			total += info.Size()
			files++
			jobs = append(jobs, job{walker.Path(), local, false})
		}
	}
	t.setTotal(total, files)

	for _, j := range jobs {
		if err := ctx.Err(); err != nil {
			return err
		}
		if j.dir {
			if err := os.MkdirAll(j.local, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := downloadOne(ctx, client, j.remote, j.local, t.add); err != nil {
			return fmt.Errorf("download %s: %w", path.Base(j.remote), err)
		}
	}
	return nil
}

// safeJoin joins a server-supplied relative path under root and refuses names
// that would escape it (for example "..\\x" on Windows from a hostile server).
func safeJoin(root, rel string) (string, error) {
	if rel == "" {
		return root, nil
	}
	if strings.Contains(rel, `\`) && filepath.Separator == '\\' {
		return "", fmt.Errorf("refusing remote name with a backslash: %q", rel)
	}
	p := filepath.Join(root, filepath.FromSlash(rel))
	if p != root && !strings.HasPrefix(p, root+string(filepath.Separator)) {
		return "", fmt.Errorf("refusing remote path outside the download folder: %q", rel)
	}
	return p, nil
}

func downloadOne(ctx context.Context, client *sftp.Client, remotePath, localPath string, add func(int64)) error {
	src, err := client.Open(remotePath)
	if err != nil {
		return err
	}
	defer src.Close()
	// As for uploads: an existing file is replaced only by a complete one.
	target := localPath
	if real, err := filepath.EvalSymlinks(localPath); err == nil {
		target = real
	}
	part := target + "." + newID() + copyPartSuffix
	dst, err := os.OpenFile(part, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
	if err != nil {
		return err
	}
	if old, err := os.Stat(target); err == nil {
		_ = dst.Chmod(old.Mode().Perm())
	}
	_, err = src.WriteTo(&progressWriter{ctx: ctx, w: dst, add: add})
	if cerr := dst.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(part, target)
	}
	if err != nil {
		_ = os.Remove(part)
	}
	return err
}

// progressReader and progressWriter count bytes and stop the copy on cancel.
type progressReader struct {
	ctx context.Context
	r   io.Reader
	add func(int64)
}

func (p *progressReader) Read(b []byte) (int, error) {
	if err := p.ctx.Err(); err != nil {
		return 0, err
	}
	n, err := p.r.Read(b)
	p.add(int64(n))
	return n, err
}

type progressWriter struct {
	ctx context.Context
	w   io.Writer
	add func(int64)
}

func (p *progressWriter) Write(b []byte) (int, error) {
	if err := p.ctx.Err(); err != nil {
		return 0, err
	}
	n, err := p.w.Write(b)
	p.add(int64(n))
	return n, err
}

// FinishUpload puts a file uploaded in chunks under its temporary name in place.
func (a *App) FinishUpload(connID, part, remotePath string) error {
	client, err := a.sftpClient(connID)
	if err != nil {
		return err
	}
	target := resolveLink(client, remotePath)
	if old, err := client.Stat(target); err == nil {
		_ = client.Chmod(part, old.Mode().Perm())
	}
	return replaceRemote(client, part, target)
}

// UploadChunk writes base64 data at offset into remotePath; offset 0 creates or
// truncates the file. Drag and drop uses it when the webview only exposes the
// dropped files' contents, not their paths (WebKitGTK).
func (a *App) UploadChunk(connID, remotePath string, offset int64, data string) error {
	client, err := a.sftpClient(connID)
	if err != nil {
		return err
	}
	b, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return err
	}
	flags := os.O_WRONLY | os.O_CREATE
	if offset == 0 {
		flags |= os.O_TRUNC
	}
	f, err := client.OpenFile(remotePath, flags)
	if err != nil {
		return err
	}
	if _, err := f.WriteAt(b, offset); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}
