package main

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"unicode/utf16"

	"github.com/kevinburke/ssh_config"
)

func TestCandidateFor(t *testing.T) {
	cfg, err := ssh_config.Decode(strings.NewReader(`
Host vps
    HostName 49.13.235.178
    User devejesus
    IdentityFile ~/.ssh/id_ed25519

Host bastion-*.example.com
    User admin

Host plain
    Port 2222
    ProxyJump bastion

Host bastion
    HostName 10.0.0.1
    User jump

Host db
    ProxyJump admin@gw.example.com:2200,bastion
    LocalForward 5432 db.internal:5432
    LocalForward 127.0.0.1:8080 localhost:80
    RemoteForward 9000 localhost:3000
    LocalForward /tmp/sock /run/sock
    DynamicForward 1080
    ForwardAgent yes
    ForwardX11Trusted yes
`))
	if err != nil {
		t.Fatal(err)
	}

	vps := candidateFor(cfg, "vps", "me", false)
	want := Session{Name: "vps", Host: "49.13.235.178", Port: 22, User: "devejesus", AuthType: "key", KeyPath: "~/.ssh/id_ed25519"}
	if !reflect.DeepEqual(vps.Session, want) {
		t.Errorf("vps = %+v, want %+v", vps.Session, want)
	}

	plain := candidateFor(cfg, "plain", "me", false)
	if plain.Session.Host != "plain" || plain.Session.Port != 2222 || plain.Session.User != "me" || plain.Session.AuthType != "password" {
		t.Errorf("plain = %+v", plain.Session)
	}
	if plain.Session.JumpHost != "jump@10.0.0.1:22" || plain.Note != "" {
		t.Errorf("plain jump = %q, note = %q", plain.Session.JumpHost, plain.Note)
	}

	db := candidateFor(cfg, "db", "me", false)
	if db.Session.JumpHost != "admin@gw.example.com:2200,jump@10.0.0.1:22" {
		t.Errorf("db jump = %q", db.Session.JumpHost)
	}
	wantForwards := []Forward{
		{Type: "local", ListenPort: 5432, Host: "db.internal", Port: 5432},
		{Type: "local", ListenPort: 8080, Host: "localhost", Port: 80},
		{Type: "remote", ListenPort: 9000, Host: "localhost", Port: 3000},
		{Type: "dynamic", ListenPort: 1080},
	}
	if !reflect.DeepEqual(db.Session.Forwards, wantForwards) {
		t.Errorf("db forwards = %+v", db.Session.Forwards)
	}
	if !db.Session.ForwardAgent || vps.Session.ForwardAgent {
		t.Errorf("ForwardAgent: db = %v, vps = %v", db.Session.ForwardAgent, vps.Session.ForwardAgent)
	}
	if !db.Session.ForwardX11 || vps.Session.ForwardX11 {
		t.Errorf("ForwardX11: db = %v, vps = %v", db.Session.ForwardX11, vps.Session.ForwardX11)
	}
	if db.Note != "ignored: LocalForward /tmp/sock /run/sock" {
		t.Errorf("db note = %q", db.Note)
	}

	withAgent := candidateFor(cfg, "plain", "me", true)
	if withAgent.Session.AuthType != "agent" {
		t.Errorf("with agent, authType = %q, want agent", withAgent.Session.AuthType)
	}
}

func TestSessionKey(t *testing.T) {
	a := Session{User: "Dev", Host: "Example.com", Port: 22}
	b := Session{User: "dev", Host: "example.com", Port: 22, Name: "other"}
	if sessionKey(a) != sessionKey(b) {
		t.Errorf("keys differ: %q vs %q", sessionKey(a), sessionKey(b))
	}
}

func TestParseMobaXterm(t *testing.T) {
	env := importEnv{home: "/home/me", defaultUser: "me"}
	ini := "[Misc]\r\n" +
		"web=#109#0%ignored.example.com%22%root%\r\n" +
		"[Bookmarks]\r\n" +
		"SubRep=\r\n" +
		"ImgNum=42\r\n" +
		"vps= #109#0%49.13.235.178%22%devejesus%%-1%-1%%%22%%0%0%0%_ProfileDir_/.ssh/id_ed25519%%-1%0%0%0%%1080%%0%0%1#MobaFont%10#0# #-1\r\n" +
		"desktop=#91#4%10.0.0.9%3389%admin%\r\n" +
		"[Bookmarks_1]\r\n" +
		"SubRep=Clients\\Acme\r\n" +
		"ImgNum=41\r\n" +
		"db=#109#0%db.acme.local%2222%%%-1%-1%%%22%%0%0%0%C:\\keys\\acme.ppk%%-1#MobaFont#0\r\n"

	cands, err := parseMobaXterm(strings.NewReader(ini), env)
	if err != nil {
		t.Fatal(err)
	}
	if len(cands) != 3 {
		t.Fatalf("got %d candidates, want 3: %+v", len(cands), cands)
	}
	desktop := Session{Protocol: "rdp", Name: "desktop", Host: "10.0.0.9", Port: 3389, User: "admin", AuthType: "password"}
	if !reflect.DeepEqual(cands[1].Session, desktop) {
		t.Errorf("desktop = %+v", cands[1].Session)
	}
	cands = []ImportCandidate{cands[0], cands[2]}

	want := Session{Name: "vps", Host: "49.13.235.178", Port: 22, User: "devejesus", AuthType: "key", KeyPath: "/home/me/.ssh/id_ed25519"}
	if !reflect.DeepEqual(cands[0].Session, want) || cands[0].Source != "MobaXterm" {
		t.Errorf("vps = %+v", cands[0])
	}

	db := cands[1]
	want = Session{Name: "db", Folder: "Clients / Acme", Host: "db.acme.local", Port: 2222, User: "me", AuthType: "key", KeyPath: `C:\keys\acme.ppk`}
	if !reflect.DeepEqual(db.Session, want) {
		t.Errorf("db = %+v", db.Session)
	}
	if !strings.Contains(db.Note, "no user") {
		t.Errorf("db note = %q", db.Note)
	}
}

func TestPuttyCandidate(t *testing.T) {
	env := importEnv{defaultUser: "me"}

	c, ok := puttyCandidate("My%20Server", puttyValues{HostName: "admin@10.0.0.5", Protocol: "ssh", PortNumber: 2222, PublicKeyFile: `C:\keys\id_ed25519`}, env)
	want := Session{Name: "My Server", Host: "10.0.0.5", Port: 2222, User: "admin", AuthType: "key", KeyPath: `C:\keys\id_ed25519`}
	if !ok || !reflect.DeepEqual(c.Session, want) || c.Source != "PuTTY" {
		t.Errorf("got %+v ok=%v", c, ok)
	}

	c, ok = puttyCandidate("plain", puttyValues{HostName: "host", Protocol: "ssh", PublicKeyFile: `C:\keys\k.ppk`}, env)
	if !ok || c.Session.User != "me" || c.Session.Port != 22 || c.Session.AuthType != "key" || c.Session.KeyPath != `C:\keys\k.ppk` {
		t.Errorf("plain = %+v ok=%v", c, ok)
	}

	for _, tc := range []struct {
		name string
		v    puttyValues
	}{
		{"Default%20Settings", puttyValues{HostName: "h", Protocol: "ssh"}},
		{"telnet", puttyValues{HostName: "h", Protocol: "telnet"}},
		{"nohost", puttyValues{Protocol: "ssh"}},
	} {
		if _, ok := puttyCandidate(tc.name, tc.v, env); ok {
			t.Errorf("%s: want skipped", tc.name)
		}
	}
}

func TestScanFileMarksSavedAndDuplicates(t *testing.T) {
	dir := t.TempDir()
	a := NewApp()
	a.store = &sessionStore{path: filepath.Join(dir, "sessions.json")}
	if _, err := a.SaveSession(Session{Host: "saved.example.com", User: "dev", Port: 22}); err != nil {
		t.Fatal(err)
	}
	cfgPath := filepath.Join(dir, "config")
	cfg := "Host saved\n  HostName saved.example.com\n  User dev\n" +
		"Host a\n  HostName new.example.com\n  User dev\n" +
		"Host b\n  HostName new.example.com\n  User dev\n"
	if err := os.WriteFile(cfgPath, []byte(cfg), 0o600); err != nil {
		t.Fatal(err)
	}

	scan, err := a.scanFiles([]string{cfgPath})
	if err != nil {
		t.Fatal(err)
	}
	got := map[string][2]bool{}
	for _, c := range scan.Candidates {
		got[c.Session.Name] = [2]bool{c.Exists, c.Duplicate}
	}
	want := map[string][2]bool{"saved": {true, false}, "a": {false, false}, "b": {false, true}}
	for name, w := range want {
		if got[name] != w {
			t.Errorf("%s: exists,duplicate = %v, want %v", name, got[name], w)
		}
	}
	if len(scan.Sources) != 1 || !scan.Sources[0].Found || scan.Sources[0].Count != 3 {
		t.Errorf("sources = %+v", scan.Sources)
	}
}

func TestCandidateForProxyCommand(t *testing.T) {
	cfg, err := ssh_config.Decode(strings.NewReader(`
Host bastion
    HostName 10.0.0.1
    User jump

Host old
    ProxyCommand ssh -W %h:%p bastion

Host i-abc
    ProxyCommand aws ssm start-session --target %h --document-name AWS-StartSSHSession --parameters portNumber=%p

Host both
    ProxyJump bastion
    ProxyCommand nc %h %p

Host off
    ProxyCommand none
`))
	if err != nil {
		t.Fatal(err)
	}
	old := candidateFor(cfg, "old", "me", false)
	if old.Session.JumpHost != "jump@10.0.0.1:22" || old.Session.ProxyCommand != "" || old.Note != "" {
		t.Errorf("old = %+v, note %q", old.Session, old.Note)
	}
	ssm := candidateFor(cfg, "i-abc", "me", false)
	if !strings.HasPrefix(ssm.Session.ProxyCommand, "aws ssm start-session") || !strings.Contains(ssm.Note, "runs on connect") {
		t.Errorf("ssm = %+v, note %q", ssm.Session, ssm.Note)
	}
	both := candidateFor(cfg, "both", "me", false)
	if both.Session.ProxyCommand != "" || both.Session.JumpHost == "" {
		t.Errorf("ProxyJump should win: %+v", both.Session)
	}
	off := candidateFor(cfg, "off", "me", false)
	if off.Session.ProxyCommand != "" {
		t.Errorf("none kept: %+v", off.Session)
	}
}

func TestImportRDPFiles(t *testing.T) {
	env := importEnv{defaultUser: "me"}
	dir := t.TempDir()
	// As Remote Desktop Connection writes it: UTF-16 with a byte order mark.
	text := "screen mode id:i:2\r\nfull address:s:win.acme.local:3390\r\nusername:s:ACME\\admin\r\n"
	data := []byte{0xff, 0xfe}
	for _, u := range utf16.Encode([]rune(text)) {
		data = append(data, byte(u), byte(u>>8))
	}
	writeFile(t, filepath.Join(dir, "Office PC.rdp"), data)
	writeFile(t, filepath.Join(dir, "Default.rdp"), []byte("full address:s:10.0.0.5\n"))
	writeFile(t, filepath.Join(dir, "empty.rdp"), []byte("screen mode id:i:2\n"))
	writeFile(t, filepath.Join(dir, "notes.txt"), []byte("full address:s:ignored\n"))

	cands, src := scanRDPFiles(dir, env)
	if !src.Found || len(cands) != 2 {
		t.Fatalf("source %+v, candidates %+v", src, cands)
	}
	want := []Session{
		{Protocol: "rdp", Name: "10.0.0.5", Host: "10.0.0.5", Port: 3389, User: "me", AuthType: "password"},
		{Protocol: "rdp", Name: "Office PC", Host: "win.acme.local", Port: 3390, User: "admin", Domain: "ACME", AuthType: "password"},
	}
	for i, w := range want {
		if !reflect.DeepEqual(cands[i].Session, w) {
			t.Errorf("candidate %d = %+v, want %+v", i, cands[i].Session, w)
		}
	}
}

func TestImportRemmina(t *testing.T) {
	env := importEnv{defaultUser: "me"}
	c, ok := parseRemmina("[remmina]\nname=Lab\ngroup=Work/Lab\nprotocol=RDP\nserver=lab:3391\nusername=bob\ndomain=CORP\n", env)
	want := Session{Protocol: "rdp", Name: "Lab", Folder: "Work / Lab", Host: "lab", Port: 3391, User: "bob", Domain: "CORP", AuthType: "password"}
	if !ok || !reflect.DeepEqual(c.Session, want) {
		t.Errorf("rdp = %+v", c.Session)
	}
	c, ok = parseRemmina("[remmina]\nname=web\nprotocol=SSH\nserver=web\n", env)
	want = Session{Name: "web", Host: "web", Port: 22, User: "me", AuthType: "auto"}
	if !ok || !reflect.DeepEqual(c.Session, want) {
		t.Errorf("ssh = %+v", c.Session)
	}
	if _, ok := parseRemmina("[remmina]\nprotocol=VNC\nserver=x\n", env); ok {
		t.Error("VNC imported")
	}
}
