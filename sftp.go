package main

import (
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"

	"github.com/pkg/sftp"
	"github.com/wailsapp/wails/v2/pkg/runtime"
)

type FileEntry struct {
	Name    string `json:"name"`
	Size    int64  `json:"size"`
	Mode    string `json:"mode"`
	ModTime int64  `json:"modTime"` // unix seconds
	IsDir   bool   `json:"isDir"`
}

// sftpClient lazily opens an SFTP subsystem on the existing SSH connection.
func (a *App) sftpClient(id string) (*sftp.Client, error) {
	c, err := a.getConn(id)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.sftp == nil {
		client, err := sftp.NewClient(c.client.Client)
		if err != nil {
			return nil, fmt.Errorf("open sftp: %w", err)
		}
		c.sftp = client
	}
	return c.sftp, nil
}

func (a *App) SftpHome(id string) (string, error) {
	client, err := a.sftpClient(id)
	if err != nil {
		return "", err
	}
	return client.Getwd()
}

func (a *App) SftpList(id, dir string) ([]FileEntry, error) {
	client, err := a.sftpClient(id)
	if err != nil {
		return nil, err
	}
	infos, err := client.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	entries := make([]FileEntry, 0, len(infos))
	for _, fi := range infos {
		isDir := fi.IsDir()
		// Follow symlinks so linked directories are navigable.
		if fi.Mode()&os.ModeSymlink != 0 {
			if target, err := client.Stat(path.Join(dir, fi.Name())); err == nil {
				isDir = target.IsDir()
			}
		}
		entries = append(entries, FileEntry{
			Name:    fi.Name(),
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

// SftpDownload asks for a local destination and copies the remote file there.
// It returns the local path, or "" when the user cancels.
func (a *App) SftpDownload(id, remotePath string) (string, error) {
	localPath, err := runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{
		Title:           "Download " + path.Base(remotePath),
		DefaultFilename: path.Base(remotePath),
	})
	if err != nil || localPath == "" {
		return "", err
	}
	return localPath, a.downloadFile(id, remotePath, localPath)
}

func (a *App) downloadFile(id, remotePath, localPath string) error {
	client, err := a.sftpClient(id)
	if err != nil {
		return err
	}
	src, err := client.Open(remotePath)
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := os.Create(localPath)
	if err != nil {
		return err
	}
	if _, err := io.Copy(dst, src); err != nil {
		dst.Close()
		return err
	}
	return dst.Close()
}

// SftpUpload asks for local files and copies them into remoteDir.
// It returns the number of uploaded files.
func (a *App) SftpUpload(id, remoteDir string) (int, error) {
	localPaths, err := runtime.OpenMultipleFilesDialog(a.ctx, runtime.OpenDialogOptions{
		Title: "Upload to " + remoteDir,
	})
	if err != nil {
		return 0, err
	}
	return a.uploadFiles(id, remoteDir, localPaths)
}

func (a *App) uploadFiles(id, remoteDir string, localPaths []string) (int, error) {
	client, err := a.sftpClient(id)
	if err != nil {
		return 0, err
	}
	for i, lp := range localPaths {
		if err := uploadFile(client, lp, path.Join(remoteDir, filepath.Base(lp))); err != nil {
			return i, fmt.Errorf("upload %s: %w", filepath.Base(lp), err)
		}
	}
	return len(localPaths), nil
}

func uploadFile(client *sftp.Client, localPath, remotePath string) error {
	src, err := os.Open(localPath)
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := client.Create(remotePath)
	if err != nil {
		return err
	}
	if _, err := io.Copy(dst, src); err != nil {
		dst.Close()
		return err
	}
	return dst.Close()
}

func (a *App) SftpMkdir(id, dir string) error {
	client, err := a.sftpClient(id)
	if err != nil {
		return err
	}
	return client.Mkdir(dir)
}

// SftpRemove deletes a file or an empty directory.
func (a *App) SftpRemove(id, p string, isDir bool) error {
	client, err := a.sftpClient(id)
	if err != nil {
		return err
	}
	if isDir {
		return client.RemoveDirectory(p)
	}
	return client.Remove(p)
}
