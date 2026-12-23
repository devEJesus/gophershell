package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
)

// useTempHome points the home folder at an empty one, so tests never touch ~/.ssh.
func useTempHome(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	return home
}

func TestGenerateKey(t *testing.T) {
	home := useTempHome(t)
	a, _ := newTestApp(t)

	info, err := a.GenerateKey(KeyRequest{Comment: "me@laptop"})
	if err != nil {
		t.Fatal(err)
	}
	if info.Type != "ed25519" || info.Name != "id_ed25519" || info.Path != filepath.Join(home, ".ssh", "id_ed25519") || info.Encrypted {
		t.Errorf("info = %+v", info)
	}
	if !strings.HasPrefix(info.PublicKey, "ssh-ed25519 ") || !strings.HasSuffix(info.PublicKey, " me@laptop") || !strings.HasPrefix(info.Fingerprint, "SHA256:") {
		t.Errorf("public key %q, fingerprint %q", info.PublicKey, info.Fingerprint)
	}
	if runtime.GOOS != "windows" {
		for path, want := range map[string]os.FileMode{info.Path: 0o600, info.Path + ".pub": 0o644, filepath.Dir(info.Path): 0o700} {
			if st, err := os.Stat(path); err != nil || st.Mode().Perm() != want {
				t.Errorf("%s: mode %v, err %v, want %v", path, st.Mode().Perm(), err, want)
			}
		}
	}
	// The private key is usable and matches the public one.
	data, _ := os.ReadFile(info.Path)
	signer, err := parsePrivateKey(data, "")
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(signer.PublicKey()))); !strings.HasPrefix(info.PublicKey, got) {
		t.Errorf("public key does not match the private key: %q vs %q", info.PublicKey, got)
	}

	// Never overwrites, whether the private or only the public file exists.
	if _, err := a.GenerateKey(KeyRequest{}); err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Errorf("overwrite: err = %v", err)
	}
	os.Remove(info.Path)
	if _, err := a.GenerateKey(KeyRequest{}); err == nil {
		t.Error("overwrote a lone .pub file")
	}
}

func TestGenerateKeyPassphraseAndRSA(t *testing.T) {
	useTempHome(t)
	a, _ := newTestApp(t)

	info, err := a.GenerateKey(KeyRequest{Name: "work", Passphrase: "s3cret", Comment: "work key"})
	if err != nil {
		t.Fatal(err)
	}
	if !info.Encrypted {
		t.Error("key with a passphrase is not marked encrypted")
	}
	data, _ := os.ReadFile(info.Path)
	if _, err := parsePrivateKey(data, ""); err != errPassphraseRequired {
		t.Errorf("no passphrase: err = %v", err)
	}
	if _, err := parsePrivateKey(data, "wrong"); err != errWrongPassphrase {
		t.Errorf("wrong passphrase: err = %v", err)
	}
	if _, err := parsePrivateKey(data, "s3cret"); err != nil {
		t.Errorf("right passphrase: %v", err)
	}

	if testing.Short() {
		t.Skip("RSA 4096 takes a moment")
	}
	rsaInfo, err := a.GenerateKey(KeyRequest{Type: "rsa"})
	if err != nil {
		t.Fatal(err)
	}
	if rsaInfo.Type != "rsa" || rsaInfo.Name != "id_rsa" || !strings.HasPrefix(rsaInfo.PublicKey, "ssh-rsa ") {
		t.Errorf("rsa = %+v", rsaInfo)
	}
}

func TestGenerateKeyRejectsBadNames(t *testing.T) {
	home := useTempHome(t)
	a, _ := newTestApp(t)
	for _, name := range []string{"../evil", "a/b", `a\b`, ".hidden", "key.pub", "has space", strings.Repeat("a", 65)} {
		if _, err := a.GenerateKey(KeyRequest{Name: name}); err == nil {
			t.Errorf("accepted the name %q", name)
		}
	}
	if _, err := a.GenerateKey(KeyRequest{Comment: "two\nlines"}); err == nil {
		t.Error("accepted a comment with a newline")
	}
	if entries, _ := os.ReadDir(filepath.Join(home, ".ssh")); len(entries) != 0 {
		t.Errorf("files left behind: %v", entries)
	}
}

func TestListKeys(t *testing.T) {
	home := useTempHome(t)
	a, _ := newTestApp(t)
	if keys, err := a.ListKeys(); err != nil || len(keys) != 0 {
		t.Fatalf("no .ssh folder: %v, %v", keys, err)
	}
	plain, _ := a.GenerateKey(KeyRequest{Name: "plain", Comment: "p"})
	locked, _ := a.GenerateKey(KeyRequest{Name: "locked", Passphrase: "x"})
	// A lone public key, a private key without .pub, and junk are ignored.
	ssh := filepath.Join(home, ".ssh")
	os.WriteFile(filepath.Join(ssh, "orphan.pub"), []byte(plain.PublicKey+"\n"), 0o644)
	os.WriteFile(filepath.Join(ssh, "no_pub"), []byte("x"), 0o600)
	os.WriteFile(filepath.Join(ssh, "bad.pub"), []byte("not a key"), 0o644)
	os.WriteFile(filepath.Join(ssh, "bad"), []byte("x"), 0o600)

	keys, err := a.ListKeys()
	if err != nil {
		t.Fatal(err)
	}
	if len(keys) != 2 || keys[0].Name != "locked" || keys[1].Name != "plain" {
		t.Fatalf("keys = %+v", keys)
	}
	if !keys[0].Encrypted || keys[1].Encrypted || keys[0].Fingerprint != locked.Fingerprint || keys[1].Comment != "p" || keys[1].Type != "ed25519" {
		t.Errorf("keys = %+v", keys)
	}
}

func TestInstallKey(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the test server runs the script with sh")
	}
	useTempHome(t)
	serverHome := t.TempDir()
	srv := startTestServer(t, false)
	srv.shellHome = serverHome
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())
	id, err := a.Connect(srv.session(), testPassword)
	if err != nil {
		t.Fatal(err)
	}
	key, err := a.GenerateKey(KeyRequest{Comment: "it's me"}) // a quote in the comment must survive
	if err != nil {
		t.Fatal(err)
	}
	authorized := filepath.Join(serverHome, ".ssh", "authorized_keys")

	// A server file that does not end in a newline keeps its last line apart from the new key.
	os.MkdirAll(filepath.Dir(authorized), 0o755)
	os.WriteFile(authorized, []byte("ssh-ed25519 AAAAexisting other@host"), 0o644)
	if got, err := a.InstallKey(id, key.Path); err != nil || got != "added" {
		t.Fatalf("first install: %q, %v", got, err)
	}
	data, _ := os.ReadFile(authorized)
	if want := "ssh-ed25519 AAAAexisting other@host\n" + key.PublicKey + "\n"; string(data) != want {
		t.Errorf("authorized_keys = %q, want %q", data, want)
	}
	if st, _ := os.Stat(authorized); st.Mode().Perm() != 0o600 {
		t.Errorf("authorized_keys mode = %v", st.Mode().Perm())
	}

	// Installing again changes nothing.
	if got, err := a.InstallKey(id, key.Path); err != nil || got != "present" {
		t.Fatalf("second install: %q, %v", got, err)
	}
	if again, _ := os.ReadFile(authorized); string(again) != string(data) {
		t.Errorf("a repeated install changed the file: %q", again)
	}

	// A new server account with no .ssh folder gets one.
	srv.shellHome = t.TempDir()
	if got, err := a.InstallKey(id, key.Path); err != nil || got != "added" {
		t.Fatalf("fresh home: %q, %v", got, err)
	}
	if st, err := os.Stat(filepath.Join(srv.shellHome, ".ssh")); err != nil || st.Mode().Perm() != 0o700 {
		t.Errorf(".ssh folder: %v, %v", st, err)
	}
}

func TestInstallKeyRefusals(t *testing.T) {
	home := useTempHome(t)
	srv := startTestServer(t, false)
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())
	id, err := a.Connect(srv.session(), testPassword)
	if err != nil {
		t.Fatal(err)
	}
	key, _ := a.GenerateKey(KeyRequest{})

	// Only keys from ~/.ssh: no reading of other .pub files.
	other := filepath.Join(t.TempDir(), "x")
	os.WriteFile(other+".pub", []byte(key.PublicKey+"\n"), 0o644)
	if _, err := a.InstallKey(id, other); err == nil {
		t.Error("installed a key from outside ~/.ssh")
	}
	if _, err := a.InstallKey(id, filepath.Join(home, ".ssh", "..", ".ssh", "nope")); err == nil {
		t.Error("installed a missing key")
	}
	// A .pub with two lines is not one key.
	two := filepath.Join(home, ".ssh", "two")
	os.WriteFile(two+".pub", []byte(key.PublicKey+"\n"+key.PublicKey+"\n"), 0o644)
	if _, err := a.InstallKey(id, two); err == nil {
		t.Error("installed a .pub with two keys")
	}
	// A server whose shell does not print added or present is an error with the reason.
	if _, err := a.InstallKey(id, key.Path); err == nil || !strings.Contains(err.Error(), "could not install the key") {
		t.Errorf("odd server answer: err = %v", err)
	}
	if _, err := a.InstallKey("nope", key.Path); err == nil {
		t.Error("installed on an unknown connection")
	}
}
