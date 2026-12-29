package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v2/pkg/runtime"
	"golang.org/x/crypto/ssh"
)

// App is the Wails-bound backend. Every exported method is callable from JS.
type App struct {
	ctx      context.Context
	store    *sessionStore
	settings *settingsStore
	snippets *snippetStore
	// emit sends an event to the frontend. Tests replace it to capture events.
	emit func(event string, data ...interface{})

	// knownHostsPath is Gophershell's own file; new host keys are written there.
	// extraKnownHosts are read-only files such as ~/.ssh/known_hosts.
	knownHostsPath  string
	extraKnownHosts []string

	mu      sync.Mutex
	conns   map[string]*conn
	locals  map[string]*localShell   // local shell tabs, by frontend-chosen ID
	outputs map[string]*outputBuffer // output flow control of each running shell, by ID

	hostKeyMu       sync.Mutex
	pendingHostKeys map[string]chan bool
	pendingAuth     map[string]chan authAnswer // keyboard-interactive questions, same lock
	changedKeys     map[string]ssh.PublicKey   // last refused key per host, for TrustChangedHostKey

	transfersMu sync.Mutex
	transfers   map[string]*transfer
	rdp         rdpProxy

	logs map[string]*sessionLog // tab output logs, by connection ID; under mu

	// edits are remote files open in a local editor, by edit ID.
	editsMu sync.Mutex
	edits   map[string]*remoteEdit

	// jumpSecrets are passwords typed for jump hosts, by "user@host:port".
	jumpMu      sync.Mutex
	jumpSecrets map[string]string
}

func NewApp() *App {
	return &App{
		emit:            func(string, ...interface{}) {},
		conns:           map[string]*conn{},
		locals:          map[string]*localShell{},
		outputs:         map[string]*outputBuffer{},
		pendingHostKeys: map[string]chan bool{},
		pendingAuth:     map[string]chan authAnswer{},
		transfers:       map[string]*transfer{},
		edits:           map[string]*remoteEdit{},
	}
}

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	a.emit = func(event string, data ...interface{}) {
		runtime.EventsEmit(ctx, event, data...)
	}

	dir, err := configDir()
	if err != nil {
		runtime.LogErrorf(ctx, "config dir: %v", err)
		dir = os.TempDir()
	}
	a.store = &sessionStore{path: filepath.Join(dir, "sessions.json")}
	a.settings = &settingsStore{path: filepath.Join(dir, "settings.json")}
	a.snippets = &snippetStore{path: filepath.Join(dir, "snippets.json")}
	startMemoryDebug(dir)
	removeOldExecutable() // left behind by a Windows self-update
	a.knownHostsPath = filepath.Join(dir, "known_hosts")
	if home, err := os.UserHomeDir(); err == nil {
		a.extraKnownHosts = []string{filepath.Join(home, ".ssh", "known_hosts")}
	}
}

func (a *App) shutdown(ctx context.Context) {
	a.rdp.close()
	a.stopAllEdits()
	a.mu.Lock()
	conns, locals := a.conns, a.locals
	a.conns, a.locals = map[string]*conn{}, map[string]*localShell{}
	a.mu.Unlock()

	for _, c := range conns {
		c.close()
	}
	for _, l := range locals {
		l.close()
	}
}

// Platform is the operating system the app runs on: "linux" or "windows".
func (a *App) Platform() string {
	return goruntime.GOOS
}

// ConfigFolder returns the folder holding sessions.json, settings.json and known_hosts.
func (a *App) ConfigFolder() string {
	return filepath.Dir(a.store.path)
}

// OpenConfigFolder shows the config folder in the system file manager.
func (a *App) OpenConfigFolder() {
	a.openFolder(a.ConfigFolder())
}

// openFolder shows a local folder in the system file manager.
func (a *App) openFolder(dir string) {
	p := filepath.ToSlash(dir)
	if !strings.HasPrefix(p, "/") {
		p = "/" + p // Windows: C:/Users/... -> file:///C:/Users/...
	}
	runtime.BrowserOpenURL(a.ctx, (&url.URL{Scheme: "file", Path: p}).String())
}

// OpenURL opens a web link in the system browser.
func (a *App) OpenURL(link string) {
	if strings.HasPrefix(link, "https://") {
		runtime.BrowserOpenURL(a.ctx, link)
	}
}

// Version returns the build version ("dev" for local builds).
func (a *App) Version() string {
	return version
}

// configDir returns the config folder, creating it. The app was called goterm
// before v0.2.0; on first start its old folder is copied over (and left in place).
func configDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(base, "gophershell")
	if _, err := os.Stat(dir); errors.Is(err, os.ErrNotExist) {
		copyFiles(filepath.Join(base, "goterm"), dir)
	}
	return dir, os.MkdirAll(dir, 0o700)
}

// copyFiles copies the regular files of src into dst. Missing src is not an error.
func copyFiles(src, dst string) {
	entries, err := os.ReadDir(src)
	if err != nil {
		return
	}
	if err := os.MkdirAll(dst, 0o700); err != nil {
		return
	}
	for _, e := range entries {
		if !e.Type().IsRegular() {
			continue
		}
		data, err := os.ReadFile(filepath.Join(src, e.Name()))
		if err != nil {
			continue
		}
		_ = os.WriteFile(filepath.Join(dst, e.Name()), data, 0o600)
	}
}

func newID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// startupSettings reads the saved settings before the app (and its window) starts,
// for options that cannot change later. Failing to read them gives the defaults.
func startupSettings() Settings {
	dir, err := configDir()
	if err != nil {
		return defaultSettings()
	}
	a := &App{settings: &settingsStore{path: filepath.Join(dir, "settings.json")}}
	s, _ := a.GetSettings()
	return s
}
