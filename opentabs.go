package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

// OpenTab is a tab that was open, saved so the next start can reopen it.
// Only saved sessions and local shells are kept: a quick-connect tab has no
// session to connect again from.
type OpenTab struct {
	SessionID string `json:"sessionId"` // "" for a local shell
	Local     bool   `json:"local"`
	// Label is the tab's name when the user renamed it.
	Label string `json:"label"`
	// Active marks the tab that was in front.
	Active bool `json:"active"`
}

// maxOpenTabs keeps a runaway list from reopening hundreds of connections.
const maxOpenTabs = 50

func (a *App) openTabsPath() string {
	return filepath.Join(filepath.Dir(a.store.path), "tabs.json")
}

// SaveOpenTabs stores the open tabs, in order, in tabs.json.
func (a *App) SaveOpenTabs(list []OpenTab) error {
	kept := []OpenTab{}
	for _, t := range list {
		if len(kept) == maxOpenTabs {
			break
		}
		if t.Local {
			t.SessionID = ""
		} else if t.SessionID == "" {
			continue
		}
		kept = append(kept, t)
	}
	data, err := json.MarshalIndent(kept, "", "  ")
	if err != nil {
		return err
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	path := a.openTabsPath()
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// LoadOpenTabs returns the tabs saved by SaveOpenTabs; none when there is no
// file or it cannot be read (an unreadable list must not stop the app).
func (a *App) LoadOpenTabs() []OpenTab {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	data, err := os.ReadFile(a.openTabsPath())
	list := []OpenTab{}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return list
	}
	if json.Unmarshal(data, &list) != nil || list == nil {
		return []OpenTab{}
	}
	if len(list) > maxOpenTabs {
		list = list[:maxOpenTabs]
	}
	return list
}
