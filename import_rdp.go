package main

// Remote desktop sessions from .rdp files (Windows' Remote Desktop Connection
// and others) and from Remmina's files on Linux.

import (
	"bufio"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strconv"
	"strings"
	"unicode/utf16"
)

const maxImportFile = 1 << 20

// rdpFileDirs are the folders people keep .rdp files in.
func rdpFileDirs(home string) []string {
	dirs := []string{filepath.Join(home, "Documents"), filepath.Join(home, "Desktop")}
	// Windows often moves both into OneDrive.
	if oneDrive := os.Getenv("OneDrive"); goruntime.GOOS == "windows" && oneDrive != "" {
		dirs = append(dirs, filepath.Join(oneDrive, "Documents"), filepath.Join(oneDrive, "Desktop"))
	}
	return dirs
}

// readText reads a file as text. Remote Desktop Connection writes UTF-16.
func readText(p string) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxImportFile))
	if err != nil {
		return "", err
	}
	if len(data) >= 2 && data[0] == 0xff && data[1] == 0xfe {
		units := make([]uint16, (len(data)-2)/2)
		for i := range units {
			units[i] = binary.LittleEndian.Uint16(data[2+2*i:])
		}
		return string(utf16.Decode(units)), nil
	}
	return strings.TrimPrefix(string(data), "\ufeff"), nil
}

// splitAddress separates "host", "host:port" and "[v6]:port".
func splitAddress(address string, port int) (string, int) {
	address = strings.TrimSpace(address)
	if host, p, err := net.SplitHostPort(address); err == nil {
		if n, err := strconv.Atoi(p); err == nil {
			return host, n
		}
	}
	return strings.Trim(address, "[]"), port
}

// rdpCandidate builds a session; account is "user", "DOMAIN\user" or empty.
func rdpCandidate(source, name, folder, address, account, domain string, port int, env importEnv) (ImportCandidate, bool) {
	host, port := splitAddress(address, port)
	if host == "" {
		return ImportCandidate{}, false
	}
	if port <= 0 || port > 65535 {
		port = 3389
	}
	user := strings.TrimSpace(account)
	if d, u, ok := strings.Cut(user, `\`); ok {
		user, domain = u, d
	}
	c := ImportCandidate{Source: source}
	if user == "" {
		user = env.defaultUser
		c.Note = "no user saved; using " + env.defaultUser
	}
	if name == "" {
		name = host
	}
	c.Session = Session{Protocol: protocolRDP, Name: name, Folder: folder, Host: host, Port: port, User: user, Domain: strings.TrimSpace(domain), AuthType: "password"}
	return c, true
}

// parseRDPFile reads the "name:type:value" lines of a .rdp file.
func parseRDPFile(text, name string, env importEnv) (ImportCandidate, bool) {
	values := map[string]string{}
	for _, line := range strings.Split(text, "\n") {
		parts := strings.SplitN(strings.TrimSpace(line), ":", 3)
		if len(parts) == 3 {
			values[strings.ToLower(parts[0])] = parts[2]
		}
	}
	port, _ := strconv.Atoi(values["server port"])
	c, ok := rdpCandidate("Remote Desktop", name, "", values["full address"], values["username"], values["domain"], port, env)
	if ok && values["gatewayhostname"] != "" && values["gatewayusagemethod"] != "0" {
		c.Note = joinNotes(c.Note, "uses a Remote Desktop gateway, which Gophershell does not support")
	}
	return c, ok
}

// scanRDPFiles reads the .rdp files directly inside dir.
func scanRDPFiles(dir string, env importEnv) ([]ImportCandidate, ImportSource) {
	src := ImportSource{Name: "Remote Desktop files", Path: dir}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, src
	}
	if err != nil {
		src.Error = err.Error()
		return nil, src
	}
	var cands []ImportCandidate
	for _, e := range entries {
		ext := filepath.Ext(e.Name())
		if !e.Type().IsRegular() || !strings.EqualFold(ext, ".rdp") {
			continue
		}
		text, err := readText(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		name := strings.TrimSuffix(e.Name(), ext)
		if strings.EqualFold(name, "Default") {
			name = "" // mstsc's last connection: named after the host
		}
		if c, ok := parseRDPFile(text, name, env); ok {
			src.Found = true
			cands = append(cands, c)
		}
	}
	return cands, src
}

// parseRemmina reads one .remmina profile. SSH and RDP profiles are imported.
func parseRemmina(text string, env importEnv) (ImportCandidate, bool) {
	values := map[string]string{}
	sc := bufio.NewScanner(strings.NewReader(text))
	sc.Buffer(make([]byte, 64*1024), maxImportFile)
	for sc.Scan() {
		if key, value, ok := strings.Cut(sc.Text(), "="); ok {
			values[strings.TrimSpace(key)] = strings.TrimSpace(value)
		}
	}
	folder := strings.ReplaceAll(values["group"], "/", " / ")
	switch strings.ToUpper(values["protocol"]) {
	case "RDP":
		return rdpCandidate("Remmina", values["name"], folder, values["server"], values["username"], values["domain"], 3389, env)
	case "SSH":
		c, ok := rdpCandidate("Remmina", values["name"], folder, values["server"], values["username"], "", 22, env)
		c.Session.Protocol, c.Session.Domain, c.Session.AuthType = "", "", "auto"
		return c, ok
	}
	return ImportCandidate{}, false
}

func remminaDir(home string) string {
	if goruntime.GOOS != "linux" {
		return ""
	}
	return filepath.Join(home, ".local", "share", "remmina")
}

func scanRemmina(dir string, env importEnv) ([]ImportCandidate, ImportSource) {
	src := ImportSource{Name: "Remmina", Path: dir}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, src
	}
	src.Found = true
	if err != nil {
		src.Error = err.Error()
		return nil, src
	}
	var cands []ImportCandidate
	for _, e := range entries {
		if !e.Type().IsRegular() || filepath.Ext(e.Name()) != ".remmina" {
			continue
		}
		if text, err := readText(filepath.Join(dir, e.Name())); err == nil {
			if c, ok := parseRemmina(text, env); ok {
				cands = append(cands, c)
			}
		}
	}
	return cands, src
}
