package main

import (
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strings"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// ImportCandidate is one session found in another tool's configuration.
type ImportCandidate struct {
	Session   Session `json:"session"`
	Source    string  `json:"source"`    // "OpenSSH", "MobaXterm", "PuTTY", "Remote Desktop" or "Remmina"
	Exists    bool    `json:"exists"`    // a saved session already has the same user, host and port
	Duplicate bool    `json:"duplicate"` // an earlier candidate has the same user, host and port
	Note      string  `json:"note"`      // settings Gophershell could not carry over
}

// ImportSource reports one place that was checked, so the UI can show where it looked.
type ImportSource struct {
	Name  string `json:"name"`
	Path  string `json:"path"`
	Found bool   `json:"found"`
	Count int    `json:"count"`
	Error string `json:"error"`
}

type ImportScan struct {
	Candidates []ImportCandidate `json:"candidates"`
	Sources    []ImportSource    `json:"sources"`
}

// importEnv holds the local defaults that fill gaps in imported sessions.
type importEnv struct {
	home        string
	defaultUser string
	hasAgent    bool
}

func newImportEnv() importEnv {
	home, _ := os.UserHomeDir()
	return importEnv{home: home, defaultUser: defaultUsername(), hasAgent: agentAvailable()}
}

// ScanImports checks every known source: OpenSSH config files, MobaXterm.ini,
// .rdp files, Remmina and, on Windows, PuTTY's and Remote Desktop's registry keys.
func (a *App) ScanImports() (ImportScan, error) {
	env := newImportEnv()
	var scan ImportScan
	add := func(cands []ImportCandidate, src ImportSource) {
		src.Count = len(cands)
		scan.Candidates = append(scan.Candidates, cands...)
		scan.Sources = append(scan.Sources, src)
	}

	for _, p := range sshConfigPaths(env.home) {
		add(scanSSHConfigFile(p, env))
	}
	for _, p := range mobaXtermPaths(env.home) {
		add(scanMobaXtermFile(p, env))
	}
	if cands, src, ok := scanPuTTY(env); ok {
		add(cands, src)
	}
	if cands, src, ok := scanMSTSC(env); ok {
		add(cands, src)
	}
	for _, dir := range rdpFileDirs(env.home) {
		add(scanRDPFiles(dir, env))
	}
	if dir := remminaDir(env.home); dir != "" {
		add(scanRemmina(dir, env))
	}
	return a.markKnown(scan)
}

// ImportFile asks for MobaXterm.ini, OpenSSH config, .rdp or .remmina files,
// for portable installs or files in unusual places. A cancelled dialog returns
// an empty scan.
func (a *App) ImportFile() (ImportScan, error) {
	paths, err := runtime.OpenMultipleFilesDialog(a.ctx, runtime.OpenDialogOptions{
		Title: "Import sessions from MobaXterm.ini, OpenSSH config, .rdp or .remmina files",
	})
	if err != nil || len(paths) == 0 {
		return ImportScan{}, err
	}
	return a.scanFiles(paths)
}

func (a *App) scanFiles(paths []string) (ImportScan, error) {
	env := newImportEnv()
	var scan ImportScan
	for _, p := range paths {
		cands, src, err := scanFile(p, env)
		if err != nil {
			return ImportScan{}, err
		}
		src.Count = len(cands)
		scan.Candidates = append(scan.Candidates, cands...)
		scan.Sources = append(scan.Sources, src)
	}
	return a.markKnown(scan)
}

// scanFile picks the reader by the file's extension.
func scanFile(p string, env importEnv) ([]ImportCandidate, ImportSource, error) {
	ext := strings.ToLower(filepath.Ext(p))
	var cands []ImportCandidate
	var src ImportSource
	switch ext {
	case ".ini":
		cands, src = scanMobaXtermFile(p, env)
	case ".rdp", ".remmina":
		text, err := readText(p)
		if err != nil {
			return nil, src, fmt.Errorf("%s: %w", p, err)
		}
		var c ImportCandidate
		var ok bool
		if ext == ".rdp" {
			src = ImportSource{Name: "Remote Desktop file", Path: p, Found: true}
			c, ok = parseRDPFile(text, strings.TrimSuffix(filepath.Base(p), filepath.Ext(p)), env)
		} else {
			src = ImportSource{Name: "Remmina", Path: p, Found: true}
			c, ok = parseRemmina(text, env)
		}
		if ok {
			cands = []ImportCandidate{c}
		}
	default:
		cands, src = scanSSHConfigFile(p, env)
	}
	if src.Error != "" {
		return nil, src, fmt.Errorf("%s: %s", p, src.Error)
	}
	return cands, src, nil
}

// markKnown flags candidates that are already saved or repeat an earlier candidate.
func (a *App) markKnown(scan ImportScan) (ImportScan, error) {
	existing, err := a.ListSessions()
	if err != nil {
		return scan, err
	}
	saved := map[string]bool{}
	for _, s := range existing {
		saved[sessionKey(s)] = true
	}
	seen := map[string]bool{}
	for i := range scan.Candidates {
		key := sessionKey(scan.Candidates[i].Session)
		scan.Candidates[i].Exists = saved[key]
		scan.Candidates[i].Duplicate = seen[key]
		seen[key] = true
	}
	if scan.Candidates == nil {
		scan.Candidates = []ImportCandidate{}
	}
	return scan, nil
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
