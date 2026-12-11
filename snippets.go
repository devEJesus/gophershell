package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"
	"strings"
	"sync"
)

// Snippet is a saved command that can be typed into one tab or all of them.
type Snippet struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Command string `json:"command"` // may span several lines
	// Run presses Enter after the command; otherwise it is typed and left for editing.
	Run bool `json:"run"`
}

type snippetStore struct {
	mu   sync.Mutex
	path string
}

func (s *snippetStore) load() ([]Snippet, error) {
	data, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return []Snippet{}, nil
	}
	if err != nil {
		return nil, err
	}
	var list []Snippet
	if err := json.Unmarshal(data, &list); err != nil {
		return nil, fmt.Errorf("parse %s: %w", s.path, err)
	}
	return list, nil
}

func (s *snippetStore) save(list []Snippet) error {
	data, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

// ListSnippets returns the saved snippets sorted by name.
func (a *App) ListSnippets() ([]Snippet, error) {
	a.snippets.mu.Lock()
	defer a.snippets.mu.Unlock()

	list, err := a.snippets.load()
	if err != nil {
		return nil, err
	}
	sort.SliceStable(list, func(i, j int) bool {
		return strings.ToLower(list[i].Name) < strings.ToLower(list[j].Name)
	})
	return list, nil
}

// SaveSnippet creates the snippet when ID is empty, otherwise replaces it.
func (a *App) SaveSnippet(s Snippet) (Snippet, error) {
	s.Name = strings.TrimSpace(s.Name)
	// Keep inner whitespace (indentation in scripts) but drop trailing newlines:
	// pressing Enter is what Run is for.
	s.Command = strings.TrimRight(strings.ReplaceAll(s.Command, "\r\n", "\n"), "\n")
	if strings.TrimSpace(s.Command) == "" {
		return s, errors.New("the command is empty")
	}
	if s.Name == "" {
		s.Name = strings.TrimSpace(strings.SplitN(s.Command, "\n", 2)[0])
	}

	a.snippets.mu.Lock()
	defer a.snippets.mu.Unlock()

	list, err := a.snippets.load()
	if err != nil {
		return s, err
	}
	replaced := false
	if s.ID != "" {
		for i := range list {
			if list[i].ID == s.ID {
				list[i] = s
				replaced = true
				break
			}
		}
	} else {
		s.ID = newID()
	}
	if !replaced {
		list = append(list, s)
	}
	return s, a.snippets.save(list)
}

func (a *App) DeleteSnippet(id string) error {
	a.snippets.mu.Lock()
	defer a.snippets.mu.Unlock()

	list, err := a.snippets.load()
	if err != nil {
		return err
	}
	kept := list[:0]
	for _, s := range list {
		if s.ID != id {
			kept = append(kept, s)
		}
	}
	return a.snippets.save(kept)
}
