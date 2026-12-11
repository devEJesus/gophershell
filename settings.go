package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
)

// Settings are app-wide preferences, stored in settings.json next to sessions.json.
type Settings struct {
	// Theme is a theme ID from the frontend's theme list, or "system" to follow the
	// OS light/dark preference. Unknown IDs fall back to the default in the frontend.
	Theme       string `json:"theme"`
	CursorStyle string `json:"cursorStyle"` // "block", "bar" or "underline"
	CursorBlink bool   `json:"cursorBlink"`

	Renderer       string `json:"renderer"` // "dom" (default) or "webgl"
	FontFamily     string `json:"fontFamily"`
	FontSize       int    `json:"fontSize"`
	Scrollback     int    `json:"scrollback"`
	FilesOnConnect bool   `json:"filesOnConnect"`
	CopyOnSelect   bool   `json:"copyOnSelect"`
	// FollowTerminal makes the files panel track the shell's folder (OSC 7).
	FollowTerminal bool `json:"followTerminal"`
	// FileOpen is what double-clicking a file in the files panel does:
	// "download", "editor" (run EditorCommand on it in the tab's shell) or
	// "local" (edit it in LocalEditor, uploading each save).
	FileOpen      string `json:"fileOpen"`
	EditorCommand string `json:"editorCommand"`
	// LocalEditor is the command for editing remote files on this computer,
	// such as "code" or "subl"; "" uses the system's default app.
	LocalEditor string `json:"localEditor"`
	// CtrlVPaste makes plain Ctrl+V paste instead of sending ^V to the shell.
	CtrlVPaste bool `json:"ctrlVPaste"`
	// ConfirmMultilinePaste asks before pasting several lines into a shell that
	// would run them (one without bracketed paste mode).
	ConfirmMultilinePaste bool `json:"confirmMultilinePaste"`
	// CheckUpdates looks for a newer GitHub release at startup.
	CheckUpdates bool `json:"checkUpdates"`
	// AutoReconnect reconnects a tab whose connection broke (not one whose shell exited).
	AutoReconnect bool `json:"autoReconnect"`
	// LogSessions writes each tab's output, without terminal escape codes, to a
	// file in LogFolder ("" means the "logs" folder next to settings.json).
	LogSessions bool   `json:"logSessions"`
	LogFolder   string `json:"logFolder"`
}

const defaultFontFamily = `"JetBrainsMono Nerd Font", "JetBrains Mono", "Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace`

func defaultSettings() Settings {
	return Settings{
		Theme:       "gopher-dark",
		CursorStyle: "block",
		CursorBlink: true,
		// WebGL makes typing laggy under WebKitGTK on Linux, so the DOM renderer is the default.
		Renderer:       "dom",
		FontFamily:     defaultFontFamily,
		FontSize:       14,
		Scrollback:     3000,
		FilesOnConnect: true,
		CopyOnSelect:   false,
		FollowTerminal: false,
		FileOpen:       "download",
		EditorCommand:  "vim",
		CtrlVPaste:     false,

		ConfirmMultilinePaste: true,
		CheckUpdates:          true,
		AutoReconnect:         true,
	}
}

// normalize clamps values to sane ranges and fills blanks with defaults.
func (s Settings) normalize() Settings {
	d := defaultSettings()
	if s.Renderer != "webgl" {
		s.Renderer = "dom"
	}
	s.FontFamily = strings.TrimSpace(s.FontFamily)
	if s.FontFamily == "" {
		s.FontFamily = d.FontFamily
	}
	s.Theme = strings.TrimSpace(s.Theme)
	if s.Theme == "" {
		s.Theme = d.Theme
	}
	switch s.CursorStyle {
	case "block", "bar", "underline":
	default:
		s.CursorStyle = d.CursorStyle
	}
	switch s.FileOpen {
	case "editor", "local":
	default:
		s.FileOpen = "download"
	}
	s.LocalEditor = strings.TrimSpace(s.LocalEditor)
	s.EditorCommand = strings.TrimSpace(s.EditorCommand)
	if s.EditorCommand == "" {
		s.EditorCommand = d.EditorCommand
	}
	s.LogFolder = strings.TrimSpace(s.LogFolder)
	s.FontSize = clamp(s.FontSize, 8, 32, d.FontSize)
	s.Scrollback = clamp(s.Scrollback, 100, 100000, d.Scrollback)
	return s
}

// clamp limits v to [lo, hi]; zero means "not set" and becomes def.
func clamp(v, lo, hi, def int) int {
	switch {
	case v == 0:
		return def
	case v < lo:
		return lo
	case v > hi:
		return hi
	}
	return v
}

type settingsStore struct {
	mu   sync.Mutex
	path string
}

func (a *App) GetSettings() (Settings, error) {
	a.settings.mu.Lock()
	defer a.settings.mu.Unlock()

	s := defaultSettings()
	data, err := os.ReadFile(a.settings.path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	// Unmarshal over the defaults so fields added later keep their default values.
	if err := json.Unmarshal(data, &s); err != nil {
		return defaultSettings(), fmt.Errorf("parse %s: %w", a.settings.path, err)
	}
	return s.normalize(), nil
}

func (a *App) SaveSettings(s Settings) (Settings, error) {
	s = s.normalize()
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return s, err
	}

	a.settings.mu.Lock()
	defer a.settings.mu.Unlock()
	tmp := a.settings.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return s, err
	}
	return s, os.Rename(tmp, a.settings.path)
}

// DefaultSettings lets the UI's "Defaults" button show the real default values.
func (a *App) DefaultSettings() Settings {
	return defaultSettings()
}
