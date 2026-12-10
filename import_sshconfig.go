package main

import (
	"errors"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strconv"
	"strings"

	"github.com/kevinburke/ssh_config"
)

// sshConfigPaths lists the user config first, then the system-wide one.
func sshConfigPaths(home string) []string {
	paths := []string{filepath.Join(home, ".ssh", "config")}
	if goruntime.GOOS == "windows" {
		programData := os.Getenv("ProgramData")
		if programData == "" {
			programData = `C:\ProgramData`
		}
		paths = append(paths, filepath.Join(programData, "ssh", "ssh_config"))
	} else {
		paths = append(paths, "/etc/ssh/ssh_config")
	}
	return paths
}

// scanSSHConfigFile lists the concrete Host aliases in one OpenSSH config file.
// Wildcard patterns are skipped; they are defaults, not connectable hosts.
func scanSSHConfigFile(p string, env importEnv) ([]ImportCandidate, ImportSource) {
	src := ImportSource{Name: "OpenSSH", Path: p}
	f, err := os.Open(p)
	if errors.Is(err, os.ErrNotExist) {
		return nil, src
	}
	src.Found = true
	if err != nil {
		src.Error = err.Error()
		return nil, src
	}
	defer f.Close()
	cfg, err := ssh_config.Decode(f)
	if err != nil {
		src.Error = err.Error()
		return nil, src
	}

	var cands []ImportCandidate
	seen := map[string]bool{}
	for _, host := range cfg.Hosts {
		for _, pattern := range host.Patterns {
			alias := pattern.String()
			if alias == "" || strings.ContainsAny(alias, "*?!") || seen[alias] {
				continue
			}
			seen[alias] = true
			cands = append(cands, candidateFor(cfg, alias, env.defaultUser, env.hasAgent))
		}
	}
	return cands, src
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
	c := ImportCandidate{Session: s, Source: "OpenSSH"}
	if len(unsupported) > 0 {
		c.Note = "ignored: " + strings.Join(unsupported, ", ")
	}
	return c
}
