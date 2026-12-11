package main

import (
	"os"
	"path/filepath"
	"testing"
)

func newBackupTestApp(t *testing.T) *App {
	t.Helper()
	dir := t.TempDir()
	a := NewApp()
	a.store = &sessionStore{path: filepath.Join(dir, "sessions.json")}
	a.settings = &settingsStore{path: filepath.Join(dir, "settings.json")}
	a.snippets = &snippetStore{path: filepath.Join(dir, "snippets.json")}
	return a
}

func TestBackupRoundTrip(t *testing.T) {
	src := newBackupTestApp(t)
	src.SaveSession(Session{Name: "web", Host: "web.example.com", User: "deploy", AuthType: "agent", Folder: "Acme / Prod",
		JumpHost: "admin@bastion:22", Forwards: []Forward{{Type: "local", ListenPort: 5432, Host: "db", Port: 5432}}})
	src.SaveSession(Session{Name: "shared", Host: "shared.example.com", User: "me", AuthType: "password", SavePassword: true})
	src.CreateFolder("Empty")
	src.SaveSnippet(Snippet{Name: "Disk", Command: "df -h", Run: true})
	settings := defaultSettings()
	settings.Theme = "nord"
	src.SaveSettings(settings)

	p := filepath.Join(t.TempDir(), "backup.json")
	if err := src.writeBackup(p); err != nil {
		t.Fatal(err)
	}
	b, err := readBackup(p)
	if err != nil {
		t.Fatal(err)
	}
	if len(b.Sessions) != 2 || len(b.Snippets) != 1 || b.Settings.Theme != "nord" {
		t.Fatalf("backup = %+v", b)
	}
	for _, s := range b.Sessions {
		if s.SavePassword {
			t.Errorf("%s keeps savePassword in the backup", s.Name)
		}
	}

	// The target already has "shared" and the snippet. Of the folders only
	// "Empty" is new: "Acme / Prod" comes with its session.
	dst := newBackupTestApp(t)
	dst.SaveSession(Session{Name: "mine", Host: "shared.example.com", User: "me", AuthType: "password"})
	dst.SaveSnippet(Snippet{Name: "disk", Command: "df -h"})

	res, err := dst.RestoreBackup(b, false)
	if err != nil {
		t.Fatal(err)
	}
	if res != (RestoreResult{Sessions: 1, Skipped: 1, Snippets: 0, Folders: 1}) {
		t.Errorf("result = %+v", res)
	}
	sessions, _ := dst.ListSessions()
	var web Session
	for _, s := range sessions {
		if s.Name == "web" {
			web = s
		}
	}
	if web.JumpHost != "admin@bastion:22" || len(web.Forwards) != 1 || web.Folder != "Acme / Prod" {
		t.Errorf("restored web = %+v", web)
	}
	if got, _ := dst.GetSettings(); got.Theme == "nord" {
		t.Error("settings restored without withSettings")
	}
	if _, err := dst.RestoreBackup(b, true); err != nil {
		t.Fatal(err)
	}
	if got, _ := dst.GetSettings(); got.Theme != "nord" {
		t.Errorf("theme = %q after restoring settings", got.Theme)
	}
	// Restoring twice adds nothing new.
	if res, _ := dst.RestoreBackup(b, false); res.Sessions != 0 || res.Snippets != 0 || res.Folders != 0 {
		t.Errorf("second restore = %+v", res)
	}
}

func TestReadBackupRejectsOtherFiles(t *testing.T) {
	p := filepath.Join(t.TempDir(), "x.json")
	os.WriteFile(p, []byte(`[{"id":"1"}]`), 0o600)
	if _, err := readBackup(p); err == nil {
		t.Error("read a sessions.json as a backup")
	}
	os.WriteFile(p, []byte(`{"format":"gophershell-backup","version":9,"app":"v9.0.0"}`), 0o600)
	if _, err := readBackup(p); err == nil {
		t.Error("read a backup from a newer version")
	}
}
