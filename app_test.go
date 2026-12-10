package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestConfigDirMigratesFromGoterm(t *testing.T) {
	base := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", base) // Linux
	t.Setenv("APPDATA", base)         // Windows
	if err := os.MkdirAll(filepath.Join(base, "goterm"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(base, "goterm", "sessions.json"), []byte(`[{"id":"x"}]`), 0o600); err != nil {
		t.Fatal(err)
	}

	dir, err := configDir()
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(dir) != "gophershell" {
		t.Fatalf("dir = %s", dir)
	}
	got, err := os.ReadFile(filepath.Join(dir, "sessions.json"))
	if err != nil || string(got) != `[{"id":"x"}]` {
		t.Fatalf("migrated sessions.json = %q, %v", got, err)
	}

	// A second start must not copy again over newer files.
	if err := os.WriteFile(filepath.Join(dir, "sessions.json"), []byte(`[]`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := configDir(); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(filepath.Join(dir, "sessions.json")); string(got) != `[]` {
		t.Errorf("second start overwrote sessions.json: %q", got)
	}
}
