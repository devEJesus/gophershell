package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
)

// Session is a saved connection profile. Passwords and passphrases are never stored.
type Session struct {
	ID string `json:"id"`
	// Protocol is "rdp" for a remote desktop session and empty for SSH.
	Protocol string `json:"protocol,omitempty"`
	// Domain is the Windows domain of a remote desktop account, if any.
	Domain string `json:"domain,omitempty"`
	// Resolution of a remote desktop as "1920x1080"; empty fits the window.
	Resolution string `json:"resolution,omitempty"`
	Name       string `json:"name"`
	Host       string `json:"host"`
	Port       int    `json:"port"`
	User       string `json:"user"`
	AuthType   string `json:"authType"` // "password", "key", "agent" or "auto" (agent, default keys, then password)
	KeyPath    string `json:"keyPath"`
	Folder     string `json:"folder"` // sidebar group; "" = top level
	// SavePassword keeps the password or key passphrase in the OS keyring.
	SavePassword bool `json:"savePassword"`
	// StartCommand is typed into the shell after connecting, such as "tmux attach".
	StartCommand string `json:"startCommand,omitempty"`
	// JumpHost is an OpenSSH ProxyJump list: "[user@]host[:port]", several hops
	// separated by commas, connected in order. Empty means a direct connection.
	JumpHost string `json:"jumpHost"`
	// ProxyCommand is a shell command whose input and output carry the
	// connection instead of a TCP socket (OpenSSH's ProxyCommand). %h, %p and %r
	// stand for the host, port and user. Not used together with JumpHost.
	ProxyCommand string `json:"proxyCommand"`
	// Forwards are port forwards opened with the connection.
	Forwards []Forward `json:"forwards"`
	// ForwardAgent lets the server use the local ssh-agent (ssh -A).
	ForwardAgent bool `json:"forwardAgent"`
	// ForwardX11 lets programs on the server open windows on this computer's
	// X server (ssh -X). Linux only.
	ForwardX11 bool `json:"forwardX11"`
	// Color marks the session's tabs and sidebar entry: one of sessionColors, or "".
	Color string `json:"color"`
	// Favorite pins the session to the top of the sidebar.
	Favorite bool `json:"favorite"`
	// Tags are free labels the sidebar search matches, as "#tag".
	Tags []string `json:"tags"`
	// LastUsed is the Unix time of the last connection, 0 if never. Set by TouchSession only.
	LastUsed int64 `json:"lastUsed"`
}

// cleanTags trims tags, drops a leading "#", empty and repeated ones (case-insensitive)
// and keeps at most maxTags.
func cleanTags(tags []string) []string {
	const maxTags, maxLen = 10, 30
	out := []string{}
	seen := map[string]bool{}
	for _, t := range tags {
		t = strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(t), "#"))
		t = strings.Join(strings.Fields(t), "-")
		if r := []rune(t); len(r) > maxLen {
			t = string(r[:maxLen])
		}
		key := strings.ToLower(t)
		if t == "" || seen[key] || len(out) >= maxTags {
			continue
		}
		seen[key] = true
		out = append(out, t)
	}
	return out
}

const protocolRDP = "rdp"

// sessionColors are the colours a session can be marked with.
var sessionColors = map[string]bool{"red": true, "orange": true, "yellow": true, "green": true, "blue": true, "purple": true}

type sessionStore struct {
	mu   sync.Mutex
	path string
}

func (s *sessionStore) load() ([]Session, error) {
	data, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return []Session{}, nil
	}
	if err != nil {
		return nil, err
	}
	var list []Session
	if err := json.Unmarshal(data, &list); err != nil {
		return nil, fmt.Errorf("parse %s: %w", s.path, err)
	}
	return list, nil
}

func (s *sessionStore) save(list []Session) error {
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

func (a *App) ListSessions() ([]Session, error) {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()

	list, err := a.store.load()
	if err != nil {
		return nil, err
	}
	sort.Slice(list, func(i, j int) bool {
		fi, fj := strings.ToLower(list[i].Folder), strings.ToLower(list[j].Folder)
		if fi != fj {
			return fi < fj
		}
		return strings.ToLower(list[i].Name) < strings.ToLower(list[j].Name)
	})
	return list, nil
}

// SaveSession creates the session when ID is empty, otherwise replaces it.
func (a *App) SaveSession(s Session) (Session, error) {
	s.Host = strings.TrimSpace(s.Host)
	s.User = strings.TrimSpace(s.User)
	s.Name = strings.TrimSpace(s.Name)
	s.KeyPath = strings.TrimSpace(s.KeyPath)
	s.Folder = cleanFolder(s.Folder)
	if s.Host == "" || s.User == "" {
		return s, errors.New("host and user are required")
	}
	s.Domain = strings.TrimSpace(s.Domain)
	if s.Protocol == protocolRDP {
		if s.Port <= 0 || s.Port > 65535 {
			s.Port = 3389
		}
		// Only SSH has these. A jump host is allowed for both.
		s.AuthType, s.KeyPath, s.ProxyCommand, s.StartCommand = "password", "", "", ""
		s.Forwards, s.ForwardAgent, s.ForwardX11 = nil, false, false
	} else {
		s.Protocol, s.Domain, s.Resolution = "", "", ""
		if s.Port <= 0 || s.Port > 65535 {
			s.Port = 22
		}
	}
	if s.Name == "" {
		s.Name = s.User + "@" + s.Host
	}
	s.JumpHost = strings.TrimSpace(s.JumpHost)
	s.StartCommand = strings.TrimSpace(s.StartCommand)
	if _, err := parseJumpHosts(s.JumpHost, s.User); err != nil {
		return s, err
	}
	s.ProxyCommand = strings.TrimSpace(s.ProxyCommand)
	if s.ProxyCommand != "" && s.JumpHost != "" {
		return s, errors.New("use either a jump host or a proxy command, not both")
	}
	forwards, err := cleanForwards(s.Forwards)
	if err != nil {
		return s, err
	}
	s.Forwards = forwards
	if !sessionColors[s.Color] {
		s.Color = ""
	}
	s.Tags = cleanTags(s.Tags)
	switch s.AuthType {
	case "password", "agent", "auto":
	case "key":
		if s.KeyPath == "" {
			return s, errors.New("key file is required for key authentication")
		}
	default:
		s.AuthType = "password"
	}

	a.store.mu.Lock()
	defer a.store.mu.Unlock()

	list, err := a.store.load()
	if err != nil {
		return s, err
	}
	replaced := false
	if s.ID != "" {
		for i := range list {
			if list[i].ID == s.ID {
				s.LastUsed = list[i].LastUsed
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
	if err := a.store.save(list); err != nil {
		return s, err
	}
	if !s.SavePassword {
		_ = a.ForgetSecret(s.ID)
	}
	return s, nil
}

// SetResolution changes only the desktop size of a saved session; a deleted
// session stays deleted.
func (a *App) SetResolution(id, resolution string) error {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()

	list, err := a.store.load()
	if err != nil {
		return err
	}
	for i := range list {
		if list[i].ID == id && list[i].Protocol == protocolRDP {
			list[i].Resolution = resolution
			return a.store.save(list)
		}
	}
	return nil
}

func (a *App) DeleteSession(id string) error {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()

	list, err := a.store.load()
	if err != nil {
		return err
	}
	kept := list[:0]
	for _, s := range list {
		if s.ID != id {
			kept = append(kept, s)
		}
	}
	if err := a.store.save(kept); err != nil {
		return err
	}
	_ = a.ForgetSecret(id)
	return nil
}

// TouchSession records that the session was just used to connect.
func (a *App) TouchSession(id string) error {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()

	list, err := a.store.load()
	if err != nil {
		return err
	}
	for i := range list {
		if list[i].ID == id {
			list[i].LastUsed = time.Now().Unix()
			return a.store.save(list)
		}
	}
	return nil
}
