package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestANSIStripper(t *testing.T) {
	var s ansiStripper
	in := "\x1b[1;32mdeploy@web\x1b[0m:~$ ls\r\n\x1b]0;title\x07file\x1b(Bone\x1b]7;file://h/p\x1b\\ two\tcols\x07\x08\n"
	// Feed it in two-byte pieces so every sequence is split across calls.
	var out bytes.Buffer
	for i := 0; i < len(in); i += 2 {
		out.Write(s.strip([]byte(in[i:min(i+2, len(in))])))
	}
	want := "deploy@web:~$ ls\nfileone two\tcols\n"
	if out.String() != want {
		t.Errorf("got %q, want %q", out.String(), want)
	}
	if got := string(s.strip([]byte("héllo ✓"))); got != "héllo ✓" {
		t.Errorf("UTF-8 changed: %q", got)
	}
}

func TestSessionLog(t *testing.T) {
	srv := startTestServer(t, false)
	a, events := newTestApp(t)
	a.settings = &settingsStore{path: filepath.Join(t.TempDir(), "settings.json")}
	logDir := filepath.Join(t.TempDir(), "my logs")
	s := defaultSettings()
	s.LogFolder = logDir
	a.SaveSettings(s)
	trustHost(t, a, srv, srv.signer.PublicKey())

	id, err := a.Connect(srv.session(), testPassword)
	if err != nil {
		t.Fatal(err)
	}
	p, err := a.StartLog(id, "web 01/prod")
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(p) != logDir || !strings.HasPrefix(filepath.Base(p), "web_01_prod_") {
		t.Errorf("log path = %s", p)
	}
	if err := a.StartShell(id, 80, 24); err != nil {
		t.Fatal(err)
	}
	a.Write(id, "logged line\r")
	a.Write(id, "exit\r")
	waitEvent(t, events, func(e event) bool { return e.name == "term:closed:"+id })

	data, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	if !strings.Contains(text, "# Gophershell log of web 01/prod") || !strings.Contains(text, "logged line") || !strings.Contains(text, "# log closed") {
		t.Errorf("log:\n%s", text)
	}
}
