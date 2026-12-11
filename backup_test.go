package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

func newBackupTestApp(t *testing.T) *App {
	t.Helper()
	dir := t.TempDir()
	a := NewApp()
	a.store = &sessionStore{path: filepath.Join(dir, "sessions.json")}
	a.settings = &settingsStore{path: filepath.Join(dir, "settings.json")}
	a.snippets = &snippetStore{path: filepath.Join(dir, "snippets.json")}
	a.knownHostsPath = filepath.Join(dir, "known_hosts")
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
	_, priv, _ := ed25519.GenerateKey(rand.Reader)
	hostKey, _ := ssh.NewPublicKey(priv.Public())
	hostLine := knownhosts.Line([]string{"web.example.com"}, hostKey)
	os.WriteFile(src.knownHostsPath, []byte("# comment\n"+hostLine+"\n"), 0o600)

	p := filepath.Join(t.TempDir(), "backup.json")
	if err := src.writeBackup(p); err != nil {
		t.Fatal(err)
	}
	b, err := readBackup(p)
	if err != nil {
		t.Fatal(err)
	}
	if len(b.Sessions) != 2 || len(b.Snippets) != 1 || b.Settings.Theme != "nord" || len(b.KnownHosts) != 1 {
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
	if res != (RestoreResult{Sessions: 1, Skipped: 1, Snippets: 0, Folders: 1, Hosts: 1}) {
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
	if res, _ := dst.RestoreBackup(b, false); res.Sessions != 0 || res.Snippets != 0 || res.Folders != 0 || res.Hosts != 0 {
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

func TestRestoredHostIsTrusted(t *testing.T) {
	a := newBackupTestApp(t)
	srv := startTestServer(t, false)
	a.emit = func(string, ...interface{}) {}
	line := knownhosts.Line([]string{knownhosts.Normalize(srv.addr)}, srv.signer.PublicKey())
	res, err := a.RestoreBackup(Backup{Format: backupFormat, Version: 1, KnownHosts: []string{line, "not a known_hosts line"}}, false)
	if err != nil || res.Hosts != 1 {
		t.Fatalf("restore = %+v, %v", res, err)
	}
	id, err := a.Connect(srv.session(), testPassword)
	if err != nil {
		t.Fatalf("restored key not trusted: %v", err)
	}
	a.Disconnect(id)
}
