package main

import (
	"context"
	"errors"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
)

// LocalHome returns the user's home folder, where the local pane of the files
// panel starts.
func (a *App) LocalHome() (string, error) {
	return os.UserHomeDir()
}

// LocalList lists a folder on this computer for the local pane. Symlinks to
// folders count as folders; entries that cannot be read are skipped.
func (a *App) LocalList(dir string) ([]FileEntry, error) {
	if dir == "" {
		return nil, errors.New("no folder given")
	}
	items, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	entries := make([]FileEntry, 0, len(items))
	for _, item := range items {
		fi, err := item.Info()
		if err != nil {
			continue
		}
		isDir := fi.IsDir()
		if fi.Mode()&os.ModeSymlink != 0 {
			if target, err := os.Stat(filepath.Join(dir, item.Name())); err == nil {
				isDir = target.IsDir()
				fi = target
			}
		}
		entries = append(entries, FileEntry{
			Name:    item.Name(),
			Size:    fi.Size(),
			Mode:    fi.Mode().String(),
			ModTime: fi.ModTime().Unix(),
			IsDir:   isDir,
		})
	}
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir
		}
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})
	return entries, nil
}

// LocalMkdir creates a folder on this computer.
func (a *App) LocalMkdir(dir string) error {
	return os.Mkdir(dir, 0o755)
}

// DownloadInto downloads a remote file or folder into a local folder, without
// asking where: the target of a drag from the remote list to the local pane.
// It returns the transfer ID.
func (a *App) DownloadInto(connID, remotePath string, isDir bool, localDir string) (string, error) {
	client, err := a.sftpClient(connID)
	if err != nil {
		return "", err
	}
	fi, err := os.Stat(localDir)
	if err != nil {
		return "", err
	}
	if !fi.IsDir() {
		return "", errors.New(localDir + " is not a folder")
	}
	name := path.Base(remotePath)
	dest := localDir
	if !isDir {
		dest = filepath.Join(localDir, name) // a file is written to its full path
	}
	info := Transfer{ConnID: connID, Kind: "download", Name: name, Dest: localDir}
	return a.startTransfer(info, func(ctx context.Context, t *transfer) error {
		return downloadTree(ctx, client, remotePath, dest, isDir, t)
	}), nil
}
