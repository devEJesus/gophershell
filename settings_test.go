package main

import (
	"os"
	"path/filepath"
	"testing"
)

func newSettingsApp(t *testing.T) *App {
	t.Helper()
	a := NewApp()
	a.settings = &settingsStore{path: filepath.Join(t.TempDir(), "settings.json")}
	return a
}

func TestSettingsDefaultsWhenMissing(t *testing.T) {
	a := newSettingsApp(t)
	s, err := a.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if s != defaultSettings() {
		t.Errorf("got %+v, want defaults", s)
	}
	if s.Renderer != "dom" {
		t.Errorf("default renderer = %q, want dom", s.Renderer)
	}
}

func TestSettingsSaveNormalizesAndRoundTrips(t *testing.T) {
	a := newSettingsApp(t)
	saved, err := a.SaveSettings(Settings{Renderer: "bogus", FontFamily: "  ", FontSize: 99, Scrollback: 5, CopyOnSelect: true})
	if err != nil {
		t.Fatal(err)
	}
	want := Settings{Theme: "gopher-dark", CursorStyle: "block", Renderer: "dom", FontFamily: defaultFontFamily, FontSize: 32, Scrollback: 100, CopyOnSelect: true, FileOpen: "download", EditorCommand: "vim"}
	if saved != want {
		t.Errorf("saved %+v, want %+v", saved, want)
	}
	loaded, err := a.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if loaded != want {
		t.Errorf("loaded %+v, want %+v", loaded, want)
	}
}

func TestSettingsMissingFieldsKeepDefaults(t *testing.T) {
	a := newSettingsApp(t)
	if err := os.WriteFile(a.settings.path, []byte(`{"renderer":"webgl"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := a.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	want := defaultSettings()
	want.Renderer = "webgl"
	if s != want {
		t.Errorf("got %+v, want %+v", s, want)
	}
}
