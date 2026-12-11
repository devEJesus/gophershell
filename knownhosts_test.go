package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

func TestTrustChangedHostKey(t *testing.T) {
	srv := startTestServer(t, false)
	a, _ := newTestApp(t)
	_, other, _ := ed25519.GenerateKey(rand.Reader)
	otherKey, _ := ssh.NewPublicKey(other.Public())
	// The old key, plus an unrelated host that must survive the replacement.
	_, third, _ := ed25519.GenerateKey(rand.Reader)
	thirdKey, _ := ssh.NewPublicKey(third.Public())
	lines := knownhosts.Line([]string{knownhosts.Normalize(srv.addr)}, otherKey) + "\n" +
		"# a comment\n" + knownhosts.Line([]string{"example.com"}, thirdKey) + "\n"
	os.WriteFile(a.knownHostsPath, []byte(lines), 0o600)

	if err := a.TrustChangedHostKey(srv.addr); err == nil {
		t.Error("trusted a key that was never refused")
	}
	_, err := a.Connect(srv.session(), testPassword)
	if err == nil || !strings.Contains(err.Error(), "HOST KEY CHANGED for "+srv.addr) ||
		!strings.Contains(err.Error(), ssh.FingerprintSHA256(otherKey)) || !strings.Contains(err.Error(), ssh.FingerprintSHA256(srv.signer.PublicKey())) {
		t.Fatalf("err = %v", err)
	}
	if err := a.TrustChangedHostKey(srv.addr); err != nil {
		t.Fatal(err)
	}
	id, err := a.Connect(srv.session(), testPassword)
	if err != nil {
		t.Fatalf("connect after trusting the new key: %v", err)
	}
	a.Disconnect(id)

	data, _ := os.ReadFile(a.knownHostsPath)
	text := string(data)
	if strings.Contains(text, string(ssh.MarshalAuthorizedKey(otherKey))[:40]) {
		t.Error("old key still in known_hosts")
	}
	if !strings.Contains(text, "# a comment") || !strings.Contains(text, "example.com") {
		t.Errorf("other lines lost:\n%s", text)
	}
}

func TestListAndRemoveKnownHosts(t *testing.T) {
	a, _ := newTestApp(t)
	dir := t.TempDir()
	_, k1, _ := ed25519.GenerateKey(rand.Reader)
	key1, _ := ssh.NewPublicKey(k1.Public())
	_, k2, _ := ed25519.GenerateKey(rand.Reader)
	key2, _ := ssh.NewPublicKey(k2.Public())

	user := filepath.Join(dir, "user_known_hosts")
	os.WriteFile(user, []byte("|1|c2FsdA==|aGFzaA== "+strings.TrimSpace(string(ssh.MarshalAuthorizedKey(key1)))+"\n"), 0o600)
	a.extraKnownHosts = []string{user, filepath.Join(dir, "missing")}
	os.WriteFile(a.knownHostsPath, []byte(knownhosts.Line([]string{"a.example"}, key1)+"\n"+knownhosts.Line([]string{"[b.example]:2222"}, key2)+"\n"), 0o600)

	list, err := a.ListKnownHosts()
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 3 || list[0].Hosts != "(hashed)" || list[0].Removable || list[1].Hosts != "a.example" || !list[2].Removable || list[2].Line != 2 {
		t.Fatalf("list = %+v", list)
	}
	if err := a.RemoveKnownHost(2, ssh.FingerprintSHA256(key1)); err == nil {
		t.Error("removed a line whose fingerprint does not match")
	}
	if err := a.RemoveKnownHost(2, ssh.FingerprintSHA256(key2)); err != nil {
		t.Fatal(err)
	}
	list, _ = a.ListKnownHosts()
	if len(list) != 2 || list[1].Hosts != "a.example" {
		t.Errorf("after remove = %+v", list)
	}
}
