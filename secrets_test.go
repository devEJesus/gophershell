package main

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/zalando/go-keyring"
)

// TestMain swaps the OS keyring for an in-memory one, so tests never touch
// the developer's real keyring and work on CI machines without one.
func TestMain(m *testing.M) {
	keyring.MockInit()
	os.Exit(m.Run())
}

func TestConnectWithoutSecretNeedsPassword(t *testing.T) {
	srv := startTestServer(t, false)
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())

	_, err := a.Connect(srv.session(), "")
	if err == nil || !strings.Contains(err.Error(), "password required") {
		t.Fatalf("err = %v, want password required", err)
	}
}

func TestSavedPasswordIsUsedAndForgotten(t *testing.T) {
	srv := startTestServer(t, false)
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())

	s := srv.session()
	s.SavePassword = true
	s, err := a.SaveSession(s)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.RememberSecret(s.ID, testPassword); err != nil {
		t.Fatal(err)
	}

	id, err := a.Connect(s, "")
	if err != nil {
		t.Fatalf("connect with saved password: %v", err)
	}
	a.Disconnect(id)

	// Turning SavePassword off removes the keyring entry.
	s.SavePassword = false
	if _, err := a.SaveSession(s); err != nil {
		t.Fatal(err)
	}
	if _, err := keyring.Get(keyringService, s.ID); err != keyring.ErrNotFound {
		t.Errorf("secret still stored after SavePassword=false: err=%v", err)
	}

	// Deleting a session removes its entry too.
	s.SavePassword = true
	if _, err := a.SaveSession(s); err != nil {
		t.Fatal(err)
	}
	_ = a.RememberSecret(s.ID, testPassword)
	if err := a.DeleteSession(s.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := keyring.Get(keyringService, s.ID); err != keyring.ErrNotFound {
		t.Errorf("secret still stored after delete: err=%v", err)
	}
}

func TestDuplicateSharesConnection(t *testing.T) {
	srv := startTestServer(t, false)
	a, events := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())

	first, err := a.Connect(srv.session(), testPassword)
	if err != nil {
		t.Fatal(err)
	}
	second, err := a.Duplicate(first)
	if err != nil {
		t.Fatal(err)
	}
	c1, _ := a.getConn(first)
	c2, _ := a.getConn(second)
	if c1.client != c2.client {
		t.Fatal("duplicate did not reuse the SSH client")
	}
	for _, id := range []string{first, second} {
		if err := a.StartShell(id, 80, 24); err != nil {
			t.Fatal(err)
		}
	}

	// Closing the first tab must leave the second one working.
	a.Disconnect(first)
	if err := a.Write(second, "still here\r"); err != nil {
		t.Fatal(err)
	}
	waitEvent(t, events, func(e event) bool {
		return e.name == "term:data:"+second
	})

	// Closing the last tab closes the SSH connection.
	a.Disconnect(second)
	closed := make(chan struct{})
	go func() {
		c2.client.Wait()
		close(closed)
	}()
	select {
	case <-closed:
	case <-time.After(5 * time.Second):
		t.Fatal("SSH client still open after its last tab closed")
	}
	if _, err := a.Duplicate(second); err == nil {
		t.Error("duplicate of a closed connection succeeded")
	}
}

func TestLegacySecretIsMigrated(t *testing.T) {
	s := Session{ID: "legacy1", SavePassword: true}
	if err := keyring.Set(legacyKeyringService, s.ID, "old-secret"); err != nil {
		t.Fatal(err)
	}
	if got := savedSecret(s); got != "old-secret" {
		t.Fatalf("savedSecret = %q, want old-secret", got)
	}
	if got, err := keyring.Get(keyringService, s.ID); err != nil || got != "old-secret" {
		t.Errorf("not moved to new service: %q, %v", got, err)
	}
	if _, err := keyring.Get(legacyKeyringService, s.ID); err != keyring.ErrNotFound {
		t.Errorf("legacy entry not removed: %v", err)
	}
}
