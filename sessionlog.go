package main

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

// sessionLog writes a tab's output to a text file, without the escape codes
// that colour and move things in the terminal.
type sessionLog struct {
	mu    sync.Mutex
	f     *os.File
	strip ansiStripper
}

func (l *sessionLog) write(b []byte) {
	l.mu.Lock()
	defer l.mu.Unlock()
	_, _ = l.f.Write(l.strip.strip(b))
}

func (l *sessionLog) close() {
	l.mu.Lock()
	defer l.mu.Unlock()
	fmt.Fprintf(l.f, "\n# log closed %s\n", time.Now().Format("2006-01-02 15:04:05"))
	l.f.Close()
}

// logFolder is where session logs go: the configured folder or <config>/logs.
func (a *App) logFolder() string {
	if s, err := a.GetSettings(); err == nil && s.LogFolder != "" {
		return expandHome(s.LogFolder)
	}
	return filepath.Join(a.ConfigFolder(), "logs")
}

var unsafeFileChars = regexp.MustCompile(`[^\w.@-]+`)

// StartLog starts logging a tab's output to a new file named after the tab and
// the time, and returns the file's path. Output from then on is written to it
// until the tab closes.
func (a *App) StartLog(id, name string) (string, error) {
	dir := a.logFolder()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	safe := strings.Trim(unsafeFileChars.ReplaceAllString(name, "_"), "_")
	if safe == "" {
		safe = "session"
	}
	now := time.Now()
	p := filepath.Join(dir, fmt.Sprintf("%s_%s.log", safe, now.Format("2006-01-02_15-04-05")))
	f, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return "", err
	}
	fmt.Fprintf(f, "# Gophershell log of %s, started %s\n", name, now.Format("2006-01-02 15:04:05"))
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.logs == nil {
		a.logs = map[string]*sessionLog{}
	}
	if old := a.logs[id]; old != nil {
		old.close()
	}
	a.logs[id] = &sessionLog{f: f}
	return p, nil
}

// OpenLogFolder shows the session log folder in the file manager.
func (a *App) OpenLogFolder() error {
	dir := a.logFolder()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	a.openFolder(dir)
	return nil
}

func (a *App) getLog(id string) *sessionLog {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.logs[id]
}

func (a *App) closeLog(id string) {
	a.mu.Lock()
	l := a.logs[id]
	delete(a.logs, id)
	a.mu.Unlock()
	if l != nil {
		l.close()
	}
}

// ansiStripper removes terminal escape sequences (CSI, OSC, DCS and two-byte
// escapes), carriage returns and other control characters except newline and
// tab. It keeps its state between calls, so a sequence split across two chunks
// of output is still removed.
type ansiStripper struct {
	state byte
}

const (
	stNormal byte = iota
	stEsc
	stCSI
	stString    // OSC, DCS, APC, PM, SOS: until BEL or ESC \
	stStringEsc // ESC seen inside a string
	stCharset   // ESC ( and friends take one more byte
)

func (s *ansiStripper) strip(in []byte) []byte {
	out := make([]byte, 0, len(in))
	for _, c := range in {
		switch s.state {
		case stNormal:
			switch {
			case c == 0x1b:
				s.state = stEsc
			case c == '\n' || c == '\t' || c >= 0x20 && c != 0x7f:
				out = append(out, c)
			}
		case stEsc:
			switch c {
			case '[':
				s.state = stCSI
			case ']', 'P', 'X', '^', '_':
				s.state = stString
			case '(', ')', '*', '+', '-', '.', '/', '#', '%':
				s.state = stCharset
			default:
				s.state = stNormal
			}
		case stCSI:
			if c >= 0x40 && c <= 0x7e {
				s.state = stNormal
			}
		case stString:
			if c == 0x07 {
				s.state = stNormal
			} else if c == 0x1b {
				s.state = stStringEsc
			}
		case stStringEsc:
			if c == '\\' {
				s.state = stNormal
			} else {
				s.state = stString
			}
		case stCharset:
			s.state = stNormal
		}
	}
	return out
}
