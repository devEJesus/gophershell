package main

import (
	"strings"
	"testing"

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
`))
	if err != nil {
		t.Fatal(err)
	}

	vps := candidateFor(cfg, "vps", "me", false)
	want := Session{Name: "vps", Host: "49.13.235.178", Port: 22, User: "devejesus", AuthType: "key", KeyPath: "~/.ssh/id_ed25519"}
	if vps.Session != want {
		t.Errorf("vps = %+v, want %+v", vps.Session, want)
	}

	plain := candidateFor(cfg, "plain", "me", false)
	if plain.Session.Host != "plain" || plain.Session.Port != 2222 || plain.Session.User != "me" || plain.Session.AuthType != "password" {
		t.Errorf("plain = %+v", plain.Session)
	}
	if plain.Note != "ignored: ProxyJump" {
		t.Errorf("plain note = %q", plain.Note)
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
