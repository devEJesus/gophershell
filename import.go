package main

import (
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/kevinburke/ssh_config"
)

// ImportCandidate is one Host alias from ~/.ssh/config, ready to save as a Session.
type ImportCandidate struct {
	Session Session `json:"session"`
	Exists  bool    `json:"exists"` // a saved session already has the same user, host and port
	Note    string  `json:"note"`   // settings goterm does not support yet
}

// ScanSSHConfig lists the concrete Host aliases in ~/.ssh/config.
// Wildcard patterns are skipped; they are defaults, not connectable hosts.
func (a *App) ScanSSHConfig() ([]ImportCandidate, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	f, err := os.Open(filepath.Join(home, ".ssh", "config"))
	if errors.Is(err, os.ErrNotExist) {
		return []ImportCandidate{}, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	cfg, err := ssh_config.Decode(f)
	if err != nil {
		return nil, fmt.Errorf("parse ~/.ssh/config: %w", err)
	}

	existing, err := a.ListSessions()
	if err != nil {
		return nil, err
	}
	saved := map[string]bool{}
	for _, s := range existing {
		saved[sessionKey(s)] = true
	}

	defaultUser := defaultUsername()
	hasAgent := agentAvailable()

	candidates := []ImportCandidate{}
	seen := map[string]bool{}
	for _, host := range cfg.Hosts {
		for _, pattern := range host.Patterns {
			alias := pattern.String()
			if alias == "" || strings.ContainsAny(alias, "*?!") || seen[alias] {
				continue
			}
			seen[alias] = true
			c := candidateFor(cfg, alias, defaultUser, hasAgent)
			c.Exists = saved[sessionKey(c.Session)]
			candidates = append(candidates, c)
		}
	}
	return candidates, nil
}

// defaultUsername is the local login name, which ssh uses when no User is set.
// On Windows user.Current returns DOMAIN\user, so the domain is dropped.
func defaultUsername() string {
	u, err := user.Current()
	if err != nil {
		return ""
	}
	name := u.Username
	if i := strings.LastIndex(name, `\`); i >= 0 {
		name = name[i+1:]
	}
	return name
}

func candidateFor(cfg *ssh_config.Config, alias, defaultUser string, hasAgent bool) ImportCandidate {
	get := func(key string) string {
		v, _ := cfg.Get(alias, key)
		return strings.TrimSpace(v)
	}

	s := Session{Name: alias, Host: get("HostName"), User: get("User"), AuthType: "password"}
	if s.Host == "" {
		s.Host = alias
	}
	// HostName may use %h for the alias itself.
	s.Host = strings.ReplaceAll(s.Host, "%h", alias)
	if s.User == "" {
		s.User = defaultUser
	}
	s.Port, _ = strconv.Atoi(get("Port"))
	if s.Port == 0 {
		s.Port = 22
	}
	if key := get("IdentityFile"); key != "" {
		s.AuthType = "key"
		s.KeyPath = key
	} else if hasAgent {
		s.AuthType = "agent"
	}

	var unsupported []string
	for _, key := range []string{"ProxyJump", "ProxyCommand", "LocalForward", "RemoteForward", "DynamicForward"} {
		if get(key) != "" {
			unsupported = append(unsupported, key)
		}
	}
	c := ImportCandidate{Session: s}
	if len(unsupported) > 0 {
		c.Note = "ignored: " + strings.Join(unsupported, ", ")
	}
	return c
}

func sessionKey(s Session) string {
	return strings.ToLower(fmt.Sprintf("%s@%s:%d", s.User, s.Host, s.Port))
}

// ImportSessions saves the given sessions as new entries and returns how many were saved.
func (a *App) ImportSessions(list []Session) (int, error) {
	for i, s := range list {
		s.ID = ""
		if _, err := a.SaveSession(s); err != nil {
			return i, fmt.Errorf("import %s: %w", s.Name, err)
		}
	}
	return len(list), nil
}
