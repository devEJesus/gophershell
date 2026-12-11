package main

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"os"
	"strings"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

// KnownHost is one line of a known_hosts file, for the settings list.
type KnownHost struct {
	Hosts       string `json:"hosts"` // comma-separated patterns; hashed entries show as "(hashed)"
	KeyType     string `json:"keyType"`
	Fingerprint string `json:"fingerprint"`
	File        string `json:"file"`
	Line        int    `json:"line"` // 1-based
	// Removable is true for Gophershell's own file; ~/.ssh/known_hosts is
	// only read, never changed.
	Removable bool `json:"removable"`
}

func (a *App) rememberChangedKey(hostname string, key ssh.PublicKey) {
	a.hostKeyMu.Lock()
	defer a.hostKeyMu.Unlock()
	if a.changedKeys == nil {
		a.changedKeys = map[string]ssh.PublicKey{}
	}
	a.changedKeys[hostname] = key
}

// ListKnownHosts returns the entries of ~/.ssh/known_hosts and Gophershell's own file.
func (a *App) ListKnownHosts() ([]KnownHost, error) {
	list := []KnownHost{}
	for _, p := range a.extraKnownHosts {
		entries, err := readKnownHosts(p, false)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		list = append(list, entries...)
	}
	own, err := readKnownHosts(a.knownHostsPath, true)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return append(list, own...), nil
}

func readKnownHosts(path string, removable bool) ([]KnownHost, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var list []KnownHost
	sc := bufio.NewScanner(bytes.NewReader(data))
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	for n := 1; sc.Scan(); n++ {
		_, hosts, key, _, _, err := ssh.ParseKnownHosts(sc.Bytes())
		if err != nil || key == nil {
			continue // blank, comment or a line we cannot read
		}
		for i, h := range hosts {
			if strings.HasPrefix(h, "|1|") {
				hosts[i] = "(hashed)"
			}
		}
		list = append(list, KnownHost{
			Hosts:       strings.Join(hosts, ", "),
			KeyType:     key.Type(),
			Fingerprint: ssh.FingerprintSHA256(key),
			File:        path,
			Line:        n,
			Removable:   removable,
		})
	}
	return list, sc.Err()
}

// RemoveKnownHost deletes one line from Gophershell's known_hosts. The
// fingerprint must still match, so a file changed in between is not damaged.
func (a *App) RemoveKnownHost(line int, fingerprint string) error {
	a.hostKeyMu.Lock()
	defer a.hostKeyMu.Unlock()
	return editKnownHosts(a.knownHostsPath, func(n int, hosts []string, key ssh.PublicKey) bool {
		return n == line && ssh.FingerprintSHA256(key) == fingerprint
	}, "")
}

// TrustChangedHostKey replaces the key of a host whose key changed (the
// connection was refused with HOST KEY CHANGED) with the new one. Old entries
// for the host in Gophershell's file are removed; ~/.ssh/known_hosts is left
// alone, and the new entry is enough for the host to be accepted.
func (a *App) TrustChangedHostKey(hostname string) error {
	a.hostKeyMu.Lock()
	defer a.hostKeyMu.Unlock()
	key, ok := a.changedKeys[hostname]
	if !ok {
		return fmt.Errorf("no changed key is waiting for %s; connect again first", hostname)
	}
	name := knownhosts.Normalize(hostname)
	err := editKnownHosts(a.knownHostsPath, func(_ int, hosts []string, _ ssh.PublicKey) bool {
		for _, h := range hosts {
			if h == name {
				return true
			}
		}
		return false
	}, knownhosts.Line([]string{name}, key))
	if err == nil {
		delete(a.changedKeys, hostname)
	}
	return err
}

// editKnownHosts rewrites a known_hosts file without the lines drop matches,
// then appends add (if set). Lines it cannot parse are kept as they are.
func editKnownHosts(path string, drop func(line int, hosts []string, key ssh.PublicKey) bool, add string) error {
	data, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	var out []string
	removed := false
	lines := strings.Split(strings.TrimRight(string(data), "\n"), "\n")
	for i, line := range lines {
		if line == "" && i == len(lines)-1 {
			continue
		}
		_, hosts, key, _, _, err := ssh.ParseKnownHosts([]byte(line))
		if err == nil && key != nil && drop(i+1, hosts, key) {
			removed = true
			continue
		}
		out = append(out, line)
	}
	if add == "" && !removed {
		return errors.New("that entry is no longer in the file")
	}
	if add != "" {
		out = append(out, add)
	}
	text := strings.Join(out, "\n")
	if text != "" {
		text += "\n"
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(text), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
