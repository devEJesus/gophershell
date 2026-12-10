package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// Session folders are names like "Acme / Production". A folder exists while a
// session uses it or while it is listed in folders.json, so empty folders survive.
// Folder changes take the session store lock because renames rewrite sessions.

const folderSep = " / "

func (a *App) foldersPath() string {
	return filepath.Join(filepath.Dir(a.store.path), "folders.json")
}

func (a *App) loadFolders() ([]string, error) {
	data, err := os.ReadFile(a.foldersPath())
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var list []string
	return list, json.Unmarshal(data, &list)
}

func (a *App) saveFolders(list []string) error {
	data, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	tmp := a.foldersPath() + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, a.foldersPath())
}

// cleanFolder trims each part of a folder path: " a /b " -> "a / b".
func cleanFolder(name string) string {
	parts := strings.Split(strings.ReplaceAll(name, "\\", "/"), "/")
	kept := parts[:0]
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			kept = append(kept, p)
		}
	}
	return strings.Join(kept, folderSep)
}

// inFolder reports whether folder is name itself or one of its subfolders.
func inFolder(folder, name string) bool {
	return folder == name || strings.HasPrefix(folder, name+folderSep)
}

// ListFolders returns every folder: the stored ones plus those sessions use, sorted.
func (a *App) ListFolders() ([]string, error) {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	stored, err := a.loadFolders()
	if err != nil {
		return nil, err
	}
	sessions, err := a.store.load()
	if err != nil {
		return nil, err
	}
	set := map[string]bool{}
	for _, f := range stored {
		set[f] = true
	}
	for _, s := range sessions {
		if s.Folder != "" {
			set[s.Folder] = true
		}
	}
	list := make([]string, 0, len(set))
	for f := range set {
		list = append(list, f)
	}
	sort.Slice(list, func(i, j int) bool { return strings.ToLower(list[i]) < strings.ToLower(list[j]) })
	return list, nil
}

func (a *App) CreateFolder(name string) (string, error) {
	name = cleanFolder(name)
	if name == "" {
		return "", errors.New("folder name is empty")
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	stored, err := a.loadFolders()
	if err != nil {
		return "", err
	}
	for _, f := range stored {
		if f == name {
			return name, nil
		}
	}
	return name, a.saveFolders(append(stored, name))
}

// RenameFolder renames a folder and its subfolders, moving their sessions along.
func (a *App) RenameFolder(oldName, newName string) (string, error) {
	newName = cleanFolder(newName)
	if newName == "" {
		return "", errors.New("folder name is empty")
	}
	if inFolder(newName, oldName) && newName != oldName {
		return "", errors.New("a folder cannot be moved into itself")
	}
	rename := func(f string) string { return newName + strings.TrimPrefix(f, oldName) }
	return newName, a.rewriteFolders(oldName, rename, rename)
}

// DeleteFolder removes a folder and its subfolders. Their sessions are kept and
// move up to the deleted folder's parent.
func (a *App) DeleteFolder(name string) error {
	parent := ""
	if i := strings.LastIndex(name, folderSep); i >= 0 {
		parent = name[:i]
	}
	toParent := func(string) string { return parent }
	drop := func(string) string { return "" }
	return a.rewriteFolders(name, toParent, drop)
}

// rewriteFolders maps the folders inside name: sessionFn for sessions' folders,
// storedFn for stored folders (an empty result drops a stored folder).
func (a *App) rewriteFolders(name string, sessionFn, storedFn func(string) string) error {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()

	sessions, err := a.store.load()
	if err != nil {
		return err
	}
	for i := range sessions {
		if inFolder(sessions[i].Folder, name) {
			sessions[i].Folder = sessionFn(sessions[i].Folder)
		}
	}
	stored, err := a.loadFolders()
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	kept := stored[:0]
	for _, f := range stored {
		if inFolder(f, name) {
			f = storedFn(f)
		}
		if f != "" && !seen[f] {
			seen[f] = true
			kept = append(kept, f)
		}
	}
	if err := a.store.save(sessions); err != nil {
		return err
	}
	return a.saveFolders(kept)
}
