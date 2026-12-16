package main

import (
	"os"
	"path/filepath"
	"reflect"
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
	if !reflect.DeepEqual(s, defaultSettings()) {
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
	want := Settings{Theme: "gopher-dark", CursorStyle: "block", Renderer: "dom", HardwareAcceleration: false, FontFamily: defaultFontFamily, FontSize: 32, Scrollback: 100, CopyOnSelect: true, FileOpen: "download", EditorCommand: "vim", HighlightPresets: []string{}, HighlightRules: []HighlightRule{}, MinContrast: 1}
	if !reflect.DeepEqual(saved, want) {
		t.Errorf("saved %+v, want %+v", saved, want)
	}
	loaded, err := a.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(loaded, want) {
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
	if !reflect.DeepEqual(s, want) {
		t.Errorf("got %+v, want %+v", s, want)
	}
}

func TestSettingsHighlightRulesAreCleaned(t *testing.T) {
	a := newSettingsApp(t)
	saved, err := a.SaveSettings(Settings{MinContrast: 99, HighlightRules: []HighlightRule{
		{Name: " ok ", Pattern: " \\bfoo\\b ", Color: "red"},
		{Pattern: "", Color: "red"},
		{Pattern: "bar", Color: "pink"},
		{Pattern: "baz", Color: "#12abEF", IgnoreCase: true},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if len(saved.HighlightRules) != 2 || saved.HighlightRules[0].Name != "ok" || saved.HighlightRules[0].Pattern != `\bfoo\b` || saved.HighlightRules[1].Color != "#12abEF" {
		t.Errorf("rules = %+v", saved.HighlightRules)
	}
	if saved.MinContrast != 21 {
		t.Errorf("MinContrast = %v, want it limited to 21", saved.MinContrast)
	}
}
