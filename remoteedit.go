package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/pkg/sftp"
)

// Remote files edited locally: EditRemoteFile downloads a file into a private
// temporary folder and opens it in a local editor. A watcher uploads it again
// each time it is saved, until StopEdit, the tab's connection closes or the
// app quits; then the temporary copy is deleted.

// maxEditSize keeps editing to text-sized files; bigger ones are downloaded.
const maxEditSize = 32 << 20

// editPollInterval is how often the local copy is checked. A save is uploaded
// once the file has stopped changing for one interval, so a half-written file
// is never sent.
var editPollInterval = 700 * time.Millisecond

// openEditor opens a file in the user's editor. Tests replace it.
var openEditor = openInEditor

// RemoteEdit is one remote file being edited, as the frontend sees it.
type RemoteEdit struct {
	ID     string `json:"id"`
	ConnID string `json:"connId"`
	Path   string `json:"path"` // remote path
	Name   string `json:"name"`
	// State is "open" (watching for saves), "uploading", "saved", "conflict"
	// (the server's copy changed too; see ResolveEdit), "error" or "closed".
	State string `json:"state"`
	Error string `json:"error"`
	Saved int64  `json:"saved"` // unix milliseconds of the last upload, 0 if none
}

type remoteEdit struct {
	info  RemoteEdit
	local string // the local copy
	dir   string // its private temporary folder

	mu sync.Mutex
	// remote is the server's file as of the download or the last upload; a
	// different one at upload time means someone else changed it.
	remote fileStamp
	// seen is the local copy as last uploaded (or skipped); pending is a
	// change waiting to settle for one poll interval.
	seen, pending fileStamp
	// force uploads the next save even if the server's copy changed.
	force bool

	stop     chan struct{}
	stopOnce sync.Once
	done     chan struct{} // closed when the watcher has cleaned up
}

type fileStamp struct {
	mod  time.Time
	size int64
}

func stampOf(fi os.FileInfo) fileStamp { return fileStamp{fi.ModTime(), fi.Size()} }

// EditRemoteFile opens a remote file in the local editor (the LocalEditor
// setting, or the system's default app) and uploads every save. Opening a
// file that is already being edited opens the same local copy again.
func (a *App) EditRemoteFile(connID, remotePath string) (RemoteEdit, error) {
	settings, err := a.GetSettings()
	if err != nil {
		return RemoteEdit{}, err
	}
	a.editsMu.Lock()
	for _, e := range a.edits {
		if e.info.ConnID == connID && e.info.Path == remotePath {
			a.editsMu.Unlock()
			return e.snapshot(), openEditor(e.local, settings.LocalEditor)
		}
	}
	a.editsMu.Unlock()

	client, err := a.sftpClient(connID)
	if err != nil {
		return RemoteEdit{}, err
	}
	fi, err := client.Stat(remotePath)
	if err != nil {
		return RemoteEdit{}, err
	}
	if fi.IsDir() {
		return RemoteEdit{}, errors.New("a folder cannot be edited")
	}
	if fi.Size() > maxEditSize {
		return RemoteEdit{}, fmt.Errorf("%s is too big to edit (%d MB); download it instead", path.Base(remotePath), fi.Size()>>20)
	}

	dir, err := os.MkdirTemp("", "gophershell-edit-")
	if err != nil {
		return RemoteEdit{}, err
	}
	local := filepath.Join(dir, localFileName(path.Base(remotePath)))
	if err := downloadOne(context.Background(), client, remotePath, local, func(int64) {}); err != nil {
		os.RemoveAll(dir)
		return RemoteEdit{}, err
	}
	lfi, err := os.Stat(local)
	if err != nil {
		os.RemoveAll(dir)
		return RemoteEdit{}, err
	}
	if err := openEditor(local, settings.LocalEditor); err != nil {
		os.RemoveAll(dir)
		return RemoteEdit{}, err
	}

	e := &remoteEdit{
		info:   RemoteEdit{ID: newID(), ConnID: connID, Path: remotePath, Name: path.Base(remotePath), State: "open"},
		local:  local,
		dir:    dir,
		remote: stampOf(fi),
		seen:   stampOf(lfi),
		stop:   make(chan struct{}),
		done:   make(chan struct{}),
	}
	e.pending = e.seen
	a.editsMu.Lock()
	a.edits[e.info.ID] = e
	a.editsMu.Unlock()
	go a.watchEdit(e)
	return e.snapshot(), nil
}

func (e *remoteEdit) snapshot() RemoteEdit {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.info
}

func (a *App) publishEdit(e *remoteEdit, state, errText string) {
	e.mu.Lock()
	e.info.State = state
	e.info.Error = errText
	info := e.info
	e.mu.Unlock()
	a.emit("edit:update", info)
}

func (a *App) watchEdit(e *remoteEdit) {
	defer close(e.done)
	ticker := time.NewTicker(editPollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-e.stop:
			a.endEdit(e, "closed", "")
			return
		case <-ticker.C:
		}
		if _, err := a.getConn(e.info.ConnID); err != nil {
			a.endEdit(e, "closed", "The connection closed; saves are no longer uploaded.")
			return
		}
		fi, err := os.Stat(e.local)
		if err != nil {
			continue // an editor that saves by replacing the file; look again next time
		}
		now := stampOf(fi)
		e.mu.Lock()
		changed := now != e.seen
		settled := changed && now == e.pending
		e.pending = now
		e.mu.Unlock()
		if settled {
			a.uploadEdit(e, now)
		}
	}
}

// uploadEdit sends the local copy to the server, unless the server's copy
// changed since Gophershell last read or wrote it: then it asks first.
func (a *App) uploadEdit(e *remoteEdit, local fileStamp) {
	e.mu.Lock()
	if e.info.State == "conflict" {
		e.mu.Unlock()
		return // waiting for ResolveEdit
	}
	force := e.force
	e.force = false
	e.mu.Unlock()

	client, err := a.sftpClient(e.info.ConnID)
	if err != nil {
		a.publishEdit(e, "error", err.Error())
		return
	}
	if !force {
		if fi, err := client.Stat(e.info.Path); err == nil && stampOf(fi) != e.remote {
			e.mu.Lock()
			e.pending = local
			e.mu.Unlock()
			a.publishEdit(e, "conflict", "")
			return
		}
	}
	a.publishEdit(e, "uploading", "")
	if err := writeRemoteFile(client, e.local, e.info.Path); err != nil {
		e.mu.Lock()
		e.seen = local // retried on the next save, not in a loop
		e.mu.Unlock()
		a.publishEdit(e, "error", err.Error())
		return
	}
	fi, err := client.Stat(e.info.Path)
	e.mu.Lock()
	e.seen = local
	if err == nil {
		e.remote = stampOf(fi)
	}
	e.info.Saved = time.Now().UnixMilli()
	e.mu.Unlock()
	a.publishEdit(e, "saved", "")
}

// writeRemoteFile replaces the remote file's content in place, so its owner
// and permissions stay as they are.
func writeRemoteFile(client *sftp.Client, localPath, remotePath string) error {
	src, err := os.Open(localPath)
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := client.OpenFile(remotePath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
	if err != nil {
		return err
	}
	_, err = dst.ReadFrom(src)
	if cerr := dst.Close(); err == nil {
		err = cerr
	}
	return err
}

// ResolveEdit answers a conflict: overwrite uploads the local copy over the
// server's changed one (the watcher does it on its next look); otherwise this
// save is skipped and the next one asks again.
func (a *App) ResolveEdit(id string, overwrite bool) {
	e := a.edit(id)
	if e == nil {
		return
	}
	e.mu.Lock()
	if e.info.State != "conflict" {
		e.mu.Unlock()
		return
	}
	e.info.State = "open"
	if overwrite {
		e.force = true
	} else {
		e.seen = e.pending
	}
	e.mu.Unlock()
	if !overwrite {
		a.publishEdit(e, "open", "Not uploaded: the server's copy was kept.")
	}
}

// StopEdit stops uploading saves and deletes the local copy.
func (a *App) StopEdit(id string) {
	if e := a.edit(id); e != nil {
		e.stopOnce.Do(func() { close(e.stop) })
		<-e.done
	}
}

func (a *App) edit(id string) *remoteEdit {
	a.editsMu.Lock()
	defer a.editsMu.Unlock()
	return a.edits[id]
}

func (a *App) endEdit(e *remoteEdit, state, msg string) {
	a.editsMu.Lock()
	delete(a.edits, e.info.ID)
	a.editsMu.Unlock()
	os.RemoveAll(e.dir)
	a.publishEdit(e, state, msg)
}

// stopAllEdits runs at shutdown, so no temporary copies stay behind.
func (a *App) stopAllEdits() {
	a.editsMu.Lock()
	var ids []string
	for id := range a.edits {
		ids = append(ids, id)
	}
	a.editsMu.Unlock()
	for _, id := range ids {
		a.StopEdit(id)
	}
}

// localFileName keeps a remote name usable on this computer: characters
// Windows does not allow in file names become "_".
func localFileName(name string) string {
	name = strings.Map(func(r rune) rune {
		if strings.ContainsRune(`<>:"/\|?*`, r) || unicode.IsControl(r) {
			return '_'
		}
		return r
	}, name)
	name = strings.TrimRight(name, ". ")
	if name == "" {
		return "file"
	}
	return name
}

// openInEditor runs the editor command with the file as its last argument, or
// opens the file with the system's default app when the command is empty.
func openInEditor(file, command string) error {
	command = strings.TrimSpace(command)
	if command == "" {
		ext := strings.ToLower(filepath.Ext(file))
		if runsWhenOpened[ext] {
			return fmt.Errorf("the default app for %s files may run them instead of opening them; set a local editor under Settings, Files", ext)
		}
		return systemOpen(file)
	}
	args := splitCommand(command)
	cmd := exec.Command(args[0], append(args[1:], file)...)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("could not start the editor %q: %w", args[0], err)
	}
	go cmd.Wait()
	return nil
}

// splitCommand splits a command line at spaces, keeping "double-quoted" parts
// together, so a Windows path with spaces can be given in quotes.
func splitCommand(s string) []string {
	var args []string
	var cur strings.Builder
	quoted, started := false, false
	for _, r := range s {
		switch {
		case r == '"':
			quoted = !quoted
			started = true
		case r == ' ' && !quoted:
			if started {
				args = append(args, cur.String())
				cur.Reset()
				started = false
			}
		default:
			cur.WriteRune(r)
			started = true
		}
	}
	if started {
		args = append(args, cur.String())
	}
	return args
}
