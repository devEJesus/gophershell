package main

import (
	"errors"
	"fmt"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"

	"github.com/pkg/sftp"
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
		client, err := sftp.NewClient(c.client.Client, sftp.UseConcurrentWrites(true))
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

func (a *App) SftpMkdir(id, dir string) error {
	client, err := a.sftpClient(id)
	if err != nil {
		return err
	}
	return client.Mkdir(dir)
}

// SftpRename renames or moves a remote file or folder.
func (a *App) SftpRename(id, from, to string) error {
	client, err := a.sftpClient(id)
	if err != nil {
		return err
	}
	return client.Rename(from, to)
}

// SftpChmod sets the permissions of a file or folder from octal digits, such as "644".
func (a *App) SftpChmod(id, p, mode string) error {
	bits, err := strconv.ParseUint(mode, 8, 32)
	if err != nil || bits > 0o777 {
		return errors.New("enter three octal digits, such as 644 or 755")
	}
	client, err := a.sftpClient(id)
	if err != nil {
		return err
	}
	return client.Chmod(p, os.FileMode(bits))
}

// SftpMkdirAll creates dir and any missing parents.
func (a *App) SftpMkdirAll(id, dir string) error {
	client, err := a.sftpClient(id)
	if err != nil {
		return err
	}
	return client.MkdirAll(dir)
}

// SftpRemove deletes a file, or a directory with everything in it.
func (a *App) SftpRemove(id, p string, isDir bool) error {
	client, err := a.sftpClient(id)
	if err != nil {
		return err
	}
	if isDir {
		return client.RemoveAll(p)
	}
	return client.Remove(p)
}
