package main

import (
	"bufio"
	"errors"
	"io"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strconv"
	"strings"
)

// mobaXtermPaths lists where the installed edition keeps MobaXterm.ini.
// The portable edition keeps it next to its .exe; use ImportFile for that.
func mobaXtermPaths(home string) []string {
	if goruntime.GOOS != "windows" {
		return nil
	}
	var paths []string
	if appData := os.Getenv("APPDATA"); appData != "" {
		paths = append(paths, filepath.Join(appData, "MobaXterm", "MobaXterm.ini"))
	}
	paths = append(paths, filepath.Join(home, "Documents", "MobaXterm", "MobaXterm.ini"))
	return paths
}

func scanMobaXtermFile(p string, env importEnv) ([]ImportCandidate, ImportSource) {
	src := ImportSource{Name: "MobaXterm", Path: p}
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
	cands, err := parseMobaXterm(f, env)
	if err != nil {
		src.Error = err.Error()
	}
	return cands, src
}

// parseMobaXterm reads SSH sessions from the [Bookmarks], [Bookmarks_1], ... sections.
// SubRep names the session folder; other session types (RDP, VNC, ...) are skipped.
func parseMobaXterm(r io.Reader, env importEnv) ([]ImportCandidate, error) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 1024*1024)

	var cands []ImportCandidate
	inBookmarks := false
	folder := ""
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			section := strings.ToLower(line[1 : len(line)-1])
			inBookmarks = section == "bookmarks" || strings.HasPrefix(section, "bookmarks_")
			folder = ""
			continue
		}
		if !inBookmarks {
			continue
		}
		name, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		switch name {
		case "SubRep":
			folder = strings.ReplaceAll(strings.TrimSpace(value), `\`, " / ")
			continue
		case "ImgNum":
			continue
		}
		if c, ok := mobaCandidate(name, strings.TrimSpace(value), folder, env); ok {
			cands = append(cands, c)
		}
	}
	return cands, sc.Err()
}

// mobaCandidate decodes one bookmark. The value looks like
// "#109#0%host%port%user%...%keyfile%...#terminal settings#...": after the icon
// number come %-separated fields, where field 0 is the session type (0 = SSH),
// 1 host, 2 port, 3 user and 14 the private key file.
func mobaCandidate(name, value, folder string, env importEnv) (ImportCandidate, bool) {
	parts := strings.SplitN(value, "#", 4)
	if len(parts) < 3 || parts[0] != "" {
		return ImportCandidate{}, false
	}
	fields := strings.Split(parts[2], "%")
	if len(fields) < 4 || fields[0] != "0" || strings.TrimSpace(fields[1]) == "" {
		return ImportCandidate{}, false
	}

	s := Session{Name: name, Host: strings.TrimSpace(fields[1]), User: strings.TrimSpace(fields[3]), AuthType: "password"}
	if folder != "" {
		s.Name = folder + " / " + name
	}
	s.Port, _ = strconv.Atoi(strings.TrimSpace(fields[2]))
	if s.Port <= 0 {
		s.Port = 22
	}

	c := ImportCandidate{Source: "MobaXterm"}
	if s.User == "" {
		s.User = env.defaultUser
		c.Note = "no user in MobaXterm; using " + env.defaultUser
	}
	if len(fields) > 14 {
		key := strings.TrimSpace(fields[14])
		key = strings.ReplaceAll(key, "_ProfileDir_", env.home)
		switch {
		case key == "":
		case strings.EqualFold(filepath.Ext(key), ".ppk"):
			c.Note = joinNotes(c.Note, ppkNote(key))
		default:
			s.AuthType = "key"
			s.KeyPath = key
		}
	}
	c.Session = s
	return c, true
}

func joinNotes(a, b string) string {
	if a == "" {
		return b
	}
	return a + "; " + b
}
