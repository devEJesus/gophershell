package main

import (
	"net/url"
	"path/filepath"
	"strings"
)

// puttyValues are the registry values Gophershell reads from one PuTTY saved session.
type puttyValues struct {
	HostName      string
	UserName      string
	Protocol      string
	PublicKeyFile string
	PortNumber    int
}

// puttyCandidate converts one PuTTY session. Only SSH sessions with a host are used.
// Registry key names are URL-escaped ("My%20Server").
func puttyCandidate(keyName string, v puttyValues, env importEnv) (ImportCandidate, bool) {
	name, err := url.PathUnescape(keyName)
	if err != nil {
		name = keyName
	}
	if name == "Default Settings" || !strings.EqualFold(v.Protocol, "ssh") {
		return ImportCandidate{}, false
	}
	host := strings.TrimSpace(v.HostName)
	user := strings.TrimSpace(v.UserName)
	// PuTTY accepts "user@host" in the host field.
	if u, h, ok := strings.Cut(host, "@"); ok {
		if user == "" {
			user = u
		}
		host = h
	}
	if host == "" {
		return ImportCandidate{}, false
	}

	s := Session{Name: name, Host: host, User: user, Port: v.PortNumber, AuthType: "password"}
	if s.Port <= 0 {
		s.Port = 22
	}
	c := ImportCandidate{Source: "PuTTY"}
	if s.User == "" {
		s.User = env.defaultUser
		c.Note = "no user in PuTTY; using " + env.defaultUser
	}
	if key := strings.TrimSpace(v.PublicKeyFile); key != "" {
		if strings.EqualFold(filepath.Ext(key), ".ppk") {
			c.Note = joinNotes(c.Note, ppkNote(key))
		} else {
			s.AuthType = "key"
			s.KeyPath = key
		}
	}
	c.Session = s
	return c, true
}
