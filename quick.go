package main

import (
	"errors"
	"net"
	"strconv"
	"strings"
)

// ParseQuickConnect turns quick-connect input into an unsaved Session:
// an ~/.ssh/config alias ("vps") uses that host's settings; otherwise
// "user@host:port", "host:port", "host" or "[ipv6]:port" with automatic auth.
func (a *App) ParseQuickConnect(input string) (Session, error) {
	input = strings.TrimSpace(input)
	if input == "" || strings.ContainsAny(input, " \t") {
		return Session{}, errors.New("enter user@host, host:port or an ~/.ssh/config alias")
	}
	env := newImportEnv()

	if !strings.ContainsAny(input, "@:") {
		for _, p := range sshConfigPaths(env.home) {
			cands, _ := scanSSHConfigFile(p, env)
			for _, c := range cands {
				if c.Session.Name == input {
					return c.Session, nil
				}
			}
		}
	}
	return parseQuickTarget(input, env.defaultUser)
}

func parseQuickTarget(input, defaultUser string) (Session, error) {
	user, hostport := defaultUser, input
	if i := strings.LastIndex(input, "@"); i >= 0 {
		user, hostport = input[:i], input[i+1:]
	}
	host, port := hostport, 22
	// Split off a port for "host:port" and "[v6]:port", but not for a bare IPv6 address.
	if strings.HasPrefix(hostport, "[") || strings.Count(hostport, ":") == 1 {
		h, p, err := net.SplitHostPort(hostport)
		if err != nil {
			return Session{}, err
		}
		host = h
		if port, err = strconv.Atoi(p); err != nil || port < 1 || port > 65535 {
			return Session{}, errors.New("invalid port " + p)
		}
	}
	if host == "" || user == "" {
		return Session{}, errors.New("missing user or host")
	}
	return Session{Name: input, Host: host, Port: port, User: user, AuthType: "auto"}, nil
}
