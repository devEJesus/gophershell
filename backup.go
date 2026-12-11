package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

const backupFormat = "gophershell-backup"

// Backup is everything Gophershell keeps except passwords, which stay in the
// OS keyring and are never written to a file.
type Backup struct {
	Format   string    `json:"format"` // always backupFormat
	Version  int       `json:"version"`
	Created  string    `json:"created"`
	App      string    `json:"app"` // Gophershell version that wrote it
	Sessions []Session `json:"sessions"`
	Folders  []string  `json:"folders"`
	Snippets []Snippet `json:"snippets"`
	Settings *Settings `json:"settings"`
}

// RestoreResult says what RestoreBackup added.
type RestoreResult struct {
	Sessions int `json:"sessions"`
	Skipped  int `json:"skipped"` // sessions already saved (same user, host and port)
	Snippets int `json:"snippets"`
	Folders  int `json:"folders"`
}

func (a *App) collectBackup() (Backup, error) {
	b := Backup{Format: backupFormat, Version: 1, Created: time.Now().UTC().Format(time.RFC3339), App: version}
	var err error
	if b.Sessions, err = a.ListSessions(); err != nil {
		return b, err
	}
	if b.Folders, err = a.ListFolders(); err != nil {
		return b, err
	}
	if b.Snippets, err = a.ListSnippets(); err != nil {
		return b, err
	}
	settings, err := a.GetSettings()
	if err != nil {
		return b, err
	}
	b.Settings = &settings
	// A restored session has no keyring entry on the new machine.
	for i := range b.Sessions {
		b.Sessions[i].SavePassword = false
	}
	return b, nil
}

// ExportBackup asks where to save and writes a backup file. It returns the
// path, or "" when the dialog was cancelled.
func (a *App) ExportBackup() (string, error) {
	p, err := runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{
		Title:           "Save Gophershell backup",
		DefaultFilename: "gophershell-backup-" + time.Now().Format("2006-01-02") + ".json",
		Filters:         []runtime.FileFilter{{DisplayName: "Gophershell backup (*.json)", Pattern: "*.json"}},
	})
	if err != nil || p == "" {
		return "", err
	}
	return p, a.writeBackup(p)
}

func (a *App) writeBackup(p string) error {
	b, err := a.collectBackup()
	if err != nil {
		return err
	}
	data, err := json.MarshalIndent(b, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(p, data, 0o600)
}

// OpenBackup asks for a backup file and reads it, so the UI can show what it
// holds before RestoreBackup. A cancelled dialog returns an empty Backup.
func (a *App) OpenBackup() (Backup, error) {
	p, err := runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{
		Title:   "Restore a Gophershell backup",
		Filters: []runtime.FileFilter{{DisplayName: "Gophershell backup (*.json)", Pattern: "*.json"}},
	})
	if err != nil || p == "" {
		return Backup{}, err
	}
	return readBackup(p)
}

func readBackup(p string) (Backup, error) {
	var b Backup
	data, err := os.ReadFile(p)
	if err != nil {
		return b, err
	}
	if err := json.Unmarshal(data, &b); err != nil || b.Format != backupFormat {
		return Backup{}, fmt.Errorf("%s is not a Gophershell backup", p)
	}
	if b.Version > 1 {
		return Backup{}, fmt.Errorf("this backup was made by a newer Gophershell (%s); update first", b.App)
	}
	return b, nil
}

// RestoreBackup merges a backup into this machine's data: sessions that are not
// saved yet (by user, host and port), every folder, snippets that are not saved
// yet (by name and command), and, when withSettings, the settings.
func (a *App) RestoreBackup(b Backup, withSettings bool) (RestoreResult, error) {
	var res RestoreResult
	if b.Format != backupFormat {
		return res, errors.New("not a Gophershell backup")
	}
	existing, err := a.ListSessions()
	if err != nil {
		return res, err
	}
	known := map[string]bool{}
	for _, s := range existing {
		known[sessionKey(s)] = true
	}
	for _, s := range b.Sessions {
		if known[sessionKey(s)] {
			res.Skipped++
			continue
		}
		s.ID = ""
		s.SavePassword = false
		if _, err := a.SaveSession(s); err != nil {
			return res, fmt.Errorf("session %s: %w", s.Name, err)
		}
		known[sessionKey(s)] = true
		res.Sessions++
	}

	folders, err := a.ListFolders()
	if err != nil {
		return res, err
	}
	haveFolder := map[string]bool{}
	for _, f := range folders {
		haveFolder[f] = true
	}
	for _, f := range b.Folders {
		if f = cleanFolder(f); f != "" && !haveFolder[f] {
			if _, err := a.CreateFolder(f); err != nil {
				return res, err
			}
			haveFolder[f] = true
			res.Folders++
		}
	}

	snippets, err := a.ListSnippets()
	if err != nil {
		return res, err
	}
	snippetKey := func(s Snippet) string { return strings.ToLower(s.Name) + "\x00" + s.Command }
	haveSnippet := map[string]bool{}
	for _, s := range snippets {
		haveSnippet[snippetKey(s)] = true
	}
	for _, s := range b.Snippets {
		if haveSnippet[snippetKey(s)] {
			continue
		}
		s.ID = ""
		if _, err := a.SaveSnippet(s); err != nil {
			return res, fmt.Errorf("snippet %s: %w", s.Name, err)
		}
		haveSnippet[snippetKey(s)] = true
		res.Snippets++
	}

	if withSettings && b.Settings != nil {
		if _, err := a.SaveSettings(*b.Settings); err != nil {
			return res, err
		}
	}
	return res, nil
}
