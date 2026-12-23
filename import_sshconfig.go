package main

import (
	"errors"
	"net"
	"os"
	"path/filepath"
	"regexp"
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

	s.ForwardAgent = strings.EqualFold(get("ForwardAgent"), "yes")
	s.ForwardX11 = strings.EqualFold(get("ForwardX11"), "yes") || strings.EqualFold(get("ForwardX11Trusted"), "yes")

	var unsupported []string
	if jump := get("ProxyJump"); jump != "" && !strings.EqualFold(jump, "none") {
		s.JumpHost = resolveJumpAliases(cfg, jump, defaultUser)
	}
	for _, kind := range []string{"LocalForward", "RemoteForward"} {
		values, _ := cfg.GetAll(alias, kind)
		for _, v := range values {
			if f, ok := parseConfigForward(kind, v); ok {
				s.Forwards = append(s.Forwards, f)
			} else {
				unsupported = append(unsupported, kind+" "+strings.TrimSpace(v))
			}
		}
	}
	dynamic, _ := cfg.GetAll(alias, "DynamicForward")
	for _, v := range dynamic {
		v = strings.TrimSpace(v)
		port := v
		if i := strings.LastIndex(port, ":"); i >= 0 {
			port = port[i+1:]
		}
		if n, err := strconv.Atoi(port); err == nil {
			s.Forwards = append(s.Forwards, Forward{Type: "dynamic", ListenPort: n})
		} else {
			unsupported = append(unsupported, "DynamicForward "+v)
		}
	}
	var notes []string
	// ProxyJump wins over ProxyCommand, as in OpenSSH.
	if proxy := get("ProxyCommand"); proxy != "" && !strings.EqualFold(proxy, "none") && s.JumpHost == "" {
		if hop, ok := bastionOf(proxy); ok {
			// "ssh -W %h:%p bastion" is the old way to write ProxyJump.
			s.JumpHost = resolveJumpAliases(cfg, hop, defaultUser)
		} else {
			s.ProxyCommand = proxy
			notes = append(notes, "runs on connect: "+proxy)
		}
	}
	c := ImportCandidate{Session: s, Source: "OpenSSH"}
	if len(unsupported) > 0 {
		notes = append(notes, "ignored: "+strings.Join(unsupported, ", "))
	}
	c.Note = strings.Join(notes, "; ")
	return c
}

// bastionRe matches the pre-ProxyJump way to hop through a host:
// "ssh -W %h:%p bastion", with optional -q and a -p port or user@ on the bastion.
var bastionRe = regexp.MustCompile(`^ssh(?:\s+-q)?\s+-W\s+%h:%p\s+(\S+)$`)

// bastionOf returns the host of such a command, and whether it is one.
func bastionOf(proxy string) (string, bool) {
	m := bastionRe.FindStringSubmatch(strings.TrimSpace(proxy))
	if m == nil {
		return "", false
	}
	return m[1], true
}

// resolveJumpAliases turns ProxyJump hops that name Host aliases into
// user@host:port using the alias's own HostName, User and Port.
func resolveJumpAliases(cfg *ssh_config.Config, jump, defaultUser string) string {
	var hops []string
	for _, hop := range strings.Split(jump, ",") {
		hop = strings.TrimSpace(hop)
		user := ""
		name := hop
		if i := strings.LastIndex(hop, "@"); i >= 0 {
			user, name = hop[:i], hop[i+1:]
		}
		if strings.Contains(name, ":") {
			hops = append(hops, hop) // already host:port
			continue
		}
		host, _ := cfg.Get(name, "HostName")
		port, _ := cfg.Get(name, "Port")
		if user == "" {
			user, _ = cfg.Get(name, "User")
		}
		if user == "" {
			user = defaultUser
		}
		if host == "" {
			host = name
		}
		if port == "" {
			port = "22"
		}
		hops = append(hops, user+"@"+net.JoinHostPort(strings.ReplaceAll(host, "%h", name), port))
	}
	return strings.Join(hops, ",")
}

// parseConfigForward reads "[bind:]port host:hostport" from LocalForward or
// RemoteForward. Unix socket forwards are not supported.
func parseConfigForward(kind, value string) (Forward, bool) {
	fields := strings.Fields(value)
	if len(fields) != 2 {
		return Forward{}, false
	}
	listen := fields[0]
	if i := strings.LastIndex(listen, ":"); i >= 0 {
		listen = listen[i+1:]
	}
	listenPort, err := strconv.Atoi(listen)
	if err != nil {
		return Forward{}, false
	}
	host, port, err := net.SplitHostPort(fields[1])
	if err != nil {
		return Forward{}, false
	}
	targetPort, err := strconv.Atoi(port)
	if err != nil {
		return Forward{}, false
	}
	f := Forward{Type: "local", ListenPort: listenPort, Host: host, Port: targetPort}
	if kind == "RemoteForward" {
		f.Type = "remote"
	}
	return f, true
}
