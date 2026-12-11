//go:build !windows

package main

import (
	"bytes"
	"encoding/base64"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
)

// startTestAgent serves an in-memory ssh-agent holding testClientKey and
// points SSH_AUTH_SOCK at it.
func startTestAgent(t *testing.T) {
	t.Helper()
	keyring := agent.NewKeyring()
	if err := keyring.Add(agent.AddedKey{PrivateKey: testClientKey, Comment: "test key"}); err != nil {
		t.Fatal(err)
	}
	sock := filepath.Join(t.TempDir(), "agent.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				agent.ServeAgent(keyring, c)
				c.Close()
			}()
		}
	}()
	t.Setenv("SSH_AUTH_SOCK", sock)
}

func TestAgentForwarding(t *testing.T) {
	startTestAgent(t)
	srv := startTestServer(t, false)
	srv.agentKeys = make(chan []*agent.Key, 1)
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())

	s := srv.session()
	s.ForwardAgent = true
	id, err := a.Connect(s, testPassword)
	if err != nil {
		t.Fatal(err)
	}
	if notices := a.TakeNotices(id); len(notices) != 1 || !strings.HasPrefix(notices[0], "Agent forwarding") {
		t.Errorf("notices = %q", notices)
	}
	if err := a.StartShell(id, 80, 24); err != nil {
		t.Fatal(err)
	}
	select {
	case keys := <-srv.agentKeys:
		want, _ := ssh.NewPublicKey(testClientKey.Public())
		if len(keys) != 1 || !bytes.Equal(keys[0].Marshal(), want.Marshal()) || keys[0].Comment != "test key" {
			t.Errorf("server saw keys %v", keys)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("server never reached the forwarded agent")
	}
}

func TestAgentForwardingOffByDefault(t *testing.T) {
	startTestAgent(t)
	srv := startTestServer(t, false)
	srv.agentKeys = make(chan []*agent.Key, 1)
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())

	id, err := a.Connect(srv.session(), testPassword)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.StartShell(id, 80, 24); err != nil {
		t.Fatal(err)
	}
	select {
	case <-srv.agentKeys:
		t.Fatal("agent forwarded without ForwardAgent")
	case <-time.After(300 * time.Millisecond):
	}
}

func TestAgentForwardingRefused(t *testing.T) {
	startTestAgent(t)
	srv := startTestServer(t, false) // no agentKeys: refuses auth-agent-req
	a, events := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())

	s := srv.session()
	s.ForwardAgent = true
	id, err := a.Connect(s, testPassword)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.StartShell(id, 80, 24); err != nil {
		t.Fatal(err)
	}
	waitEvent(t, events, func(e event) bool {
		if e.name != "term:data:"+id {
			return false
		}
		out, _ := base64.StdEncoding.DecodeString(e.data[0].(string))
		return bytes.Contains(out, []byte("refused agent forwarding"))
	})
}

func TestAgentForwardingWithoutAgent(t *testing.T) {
	t.Setenv("SSH_AUTH_SOCK", "")
	srv := startTestServer(t, false)
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())

	s := srv.session()
	s.ForwardAgent = true
	id, err := a.Connect(s, testPassword)
	if err != nil {
		t.Fatal(err)
	}
	if notices := a.TakeNotices(id); len(notices) != 1 || !strings.Contains(notices[0], "no ssh-agent") {
		t.Errorf("notices = %q", notices)
	}
}
