package main

import (
	"io"
	"net"
	"os"
	goruntime "runtime"
	"strings"
	"testing"
)

func TestExpandProxyCommand(t *testing.T) {
	got := expandProxyCommand("nc %h %p -l %r 100%% %x %", "web.example", 2222, "root")
	if want := "nc web.example 2222 -l root 100% %x %"; got != want {
		t.Errorf("expandProxyCommand = %q, want %q", got, want)
	}
}

// TestProxyBridge is not a test: the proxy command tests start this test binary
// as the proxy command. With GOPHERSHELL_BRIDGE=host:port set, it joins its
// stdin and stdout to that TCP address, like nc does.
func TestProxyBridge(t *testing.T) {
	addr := os.Getenv("GOPHERSHELL_BRIDGE")
	if addr == "" {
		t.Skip("only runs as a proxy command")
	}
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		os.Stderr.WriteString("bridge: " + err.Error())
		os.Exit(1)
	}
	go io.Copy(conn, os.Stdin)
	io.Copy(os.Stdout, conn)
	os.Exit(0)
}

func TestConnectThroughProxyCommand(t *testing.T) {
	if goruntime.GOOS == "windows" {
		t.Skip("the test proxy command is a POSIX shell line")
	}
	srv := startTestServer(t, false)
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())

	s := srv.session()
	s.ProxyCommand = "GOPHERSHELL_BRIDGE=%h:%p '" + os.Args[0] + "' -test.run='^TestProxyBridge$'"
	id, err := a.Connect(s, testPassword)
	if err != nil {
		t.Fatal(err)
	}
	// The connection is usable: a command runs through the proxy.
	res, err := a.RunCommand(id, "uptime")
	if err != nil || res.Stdout != "ran: uptime" {
		t.Fatalf("RunCommand through proxy = %+v, %v", res, err)
	}
	a.Disconnect(id)
}

func TestProxyCommandFailureShowsItsOutput(t *testing.T) {
	if goruntime.GOOS == "windows" {
		t.Skip("POSIX shell line")
	}
	srv := startTestServer(t, false)
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())
	s := srv.session()
	s.ProxyCommand = "echo aws: command not found >&2; exit 127"
	_, err := a.Connect(s, testPassword)
	if err == nil || !strings.Contains(err.Error(), "aws: command not found") {
		t.Fatalf("error = %v, want it to include the command's stderr", err)
	}
}

func TestProxyCommandAndJumpHostExclusive(t *testing.T) {
	a := newFolderApp(t)
	_, err := a.SaveSession(Session{Name: "x", Host: "h", User: "u", JumpHost: "j@b", ProxyCommand: "nc %h %p"})
	if err == nil {
		t.Fatal("both accepted")
	}
	saved, err := a.SaveSession(Session{Name: "x", Host: "h", User: "u", ProxyCommand: "  nc %h %p "})
	if err != nil || saved.ProxyCommand != "nc %h %p" {
		t.Fatalf("SaveSession = %+v, %v", saved, err)
	}
}
