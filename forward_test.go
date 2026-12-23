package main

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/pem"
	"io"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

func TestParseJumpHosts(t *testing.T) {
	hops, err := parseJumpHosts("admin@gw:2200, bastion,[::1]:2222", "me")
	if err != nil {
		t.Fatal(err)
	}
	want := []Session{
		{User: "admin", Host: "gw", Port: 2200},
		{User: "me", Host: "bastion", Port: 22},
		{User: "me", Host: "::1", Port: 2222},
	}
	if !reflect.DeepEqual(hops, want) {
		t.Errorf("hops = %+v", hops)
	}
	for _, bad := range []string{"a,,b", "gw:99999", "user@", "two words"} {
		if _, err := parseJumpHosts(bad, "me"); err == nil {
			t.Errorf("%q: no error", bad)
		}
	}
	if hops, err := parseJumpHosts("  ", "me"); err != nil || hops != nil {
		t.Errorf("empty: %v, %v", hops, err)
	}
}

func TestCleanForwards(t *testing.T) {
	got, err := cleanForwards([]Forward{{Type: "x", ListenPort: 8080, Port: 80}})
	if err != nil || !reflect.DeepEqual(got, []Forward{{Type: "local", ListenPort: 8080, Host: "localhost", Port: 80}}) {
		t.Errorf("got %+v, %v", got, err)
	}
	if _, err := cleanForwards([]Forward{{ListenPort: 0, Port: 80}}); err == nil {
		t.Error("port 0 accepted")
	}
}

// startEchoServer answers each line with "echo: <line>".
func startEchoServer(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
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
				defer c.Close()
				sc := bufio.NewScanner(c)
				for sc.Scan() {
					c.Write([]byte("echo: " + sc.Text() + "\n"))
				}
			}()
		}
	}()
	return ln.Addr().(*net.TCPAddr).Port
}

// freePort returns a port that was free a moment ago.
func freePort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port
}

func roundTrip(t *testing.T, port int, line string) string {
	t.Helper()
	var c net.Conn
	var err error
	for i := 0; i < 50; i++ { // a remote forward's listener may need a moment
		if c, err = net.Dial("tcp", "127.0.0.1:"+strconv.Itoa(port)); err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(5 * time.Second))
	c.Write([]byte(line + "\n"))
	reply, err := bufio.NewReader(c).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(reply)
}

func TestPortForwards(t *testing.T) {
	srv := startTestServer(t, false)
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())
	echo := startEchoServer(t)
	localPort, remotePort := freePort(t), freePort(t)

	busy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer busy.Close()
	busyPort := busy.Addr().(*net.TCPAddr).Port

	s := srv.session()
	s.Forwards = []Forward{
		{Type: "local", ListenPort: localPort, Host: "127.0.0.1", Port: echo},
		{Type: "remote", ListenPort: remotePort, Host: "127.0.0.1", Port: echo},
		{Type: "local", ListenPort: busyPort, Host: "127.0.0.1", Port: echo},
	}
	id, err := a.Connect(s, testPassword)
	if err != nil {
		t.Fatal(err)
	}
	notices := a.TakeNotices(id)
	if len(notices) != 3 || !strings.HasPrefix(notices[0], "Forwarding") || !strings.HasPrefix(notices[1], "Forwarding") || !strings.HasPrefix(notices[2], "! Could not forward") {
		t.Fatalf("notices = %q", notices)
	}
	if a.TakeNotices(id) != nil {
		t.Error("notices returned twice")
	}

	if got := roundTrip(t, localPort, "local"); got != "echo: local" {
		t.Errorf("local forward: %q", got)
	}
	if got := roundTrip(t, remotePort, "remote"); got != "echo: remote" {
		t.Errorf("remote forward: %q", got)
	}

	// Closing the last tab on the connection closes its forwards.
	a.Disconnect(id)
	time.Sleep(50 * time.Millisecond)
	if c, err := net.Dial("tcp", "127.0.0.1:"+strconv.Itoa(localPort)); err == nil {
		c.Close()
		t.Error("local forward still listening after disconnect")
	}
}

func TestJumpHost(t *testing.T) {
	t.Setenv("HOME", t.TempDir()) // no default keys for automatic login
	t.Setenv("USERPROFILE", os.Getenv("HOME"))
	t.Setenv("SSH_AUTH_SOCK", "")
	jump := startTestServer(t, false)
	target := startTestServer(t, false)
	a, events := newTestApp(t)
	lines := knownhosts.Line([]string{knownhosts.Normalize(jump.addr)}, jump.signer.PublicKey()) + "\n" +
		knownhosts.Line([]string{knownhosts.Normalize(target.addr)}, target.signer.PublicKey()) + "\n"
	if err := os.WriteFile(a.knownHostsPath, []byte(lines), 0o600); err != nil {
		t.Fatal(err)
	}
	s := target.session()
	s.JumpHost = testUser + "@" + jump.addr

	// An unsaved hop uses automatic login, which has nothing to offer here, so
	// the frontend is asked for the jump host's password, by name.
	hopName := testUser + "@" + jump.addr
	_, err := a.Connect(s, testPassword)
	if err == nil || err.Error() != "jump host password required: "+hopName {
		t.Fatalf("jump without login details: err = %v", err)
	}
	a.SetJumpSecret(hopName, "wrong")
	if _, err := a.Connect(s, testPassword); err == nil || err.Error() != "jump host password wrong: "+hopName {
		t.Fatalf("wrong jump password: err = %v", err)
	}
	if _, typed := a.jumpSecret(hopName); typed {
		t.Error("a wrong jump password was kept")
	}
	a.SetJumpSecret(hopName, testPassword)
	id, err := a.Connect(s, testPassword)
	if err != nil {
		t.Fatalf("connect with a typed jump password: %v", err)
	}
	a.Disconnect(id)
	a.forgetJumpSecret(hopName)

	// A saved session with the hop's address lends its login: here a key file.
	block, err := ssh.MarshalPrivateKey(testClientKey, "")
	if err != nil {
		t.Fatal(err)
	}
	keyPath := filepath.Join(t.TempDir(), "id_ed25519")
	if err := os.WriteFile(keyPath, pem.EncodeToMemory(block), 0o600); err != nil {
		t.Fatal(err)
	}
	hop := jump.session()
	hop.AuthType, hop.KeyPath = "key", keyPath
	if _, err := a.SaveSession(hop); err != nil {
		t.Fatal(err)
	}

	id, err = a.Connect(s, testPassword)
	if err != nil {
		t.Fatalf("connect through jump host: %v", err)
	}
	if err := a.StartShell(id, 80, 24); err != nil {
		t.Fatal(err)
	}
	a.Write(id, "through the jump\r")
	var output []byte
	waitEvent(t, events, func(e event) bool {
		if e.name != "term:data:"+id {
			return false
		}
		chunk, _ := base64.StdEncoding.DecodeString(e.data[0].(string))
		output = append(output, chunk...)
		return bytes.Contains(output, []byte("through the jump"))
	})
	a.Disconnect(id)
}

// socksConnect does a SOCKS5 CONNECT to host:port by domain name and returns
// the reply code (0 = success) with the open connection.
func socksConnect(t *testing.T, proxyPort int, host string, port int) (byte, net.Conn) {
	t.Helper()
	var c net.Conn
	var err error
	for i := 0; i < 50; i++ {
		if c, err = net.Dial("tcp", "127.0.0.1:"+strconv.Itoa(proxyPort)); err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err != nil {
		t.Fatal(err)
	}
	c.SetDeadline(time.Now().Add(5 * time.Second))
	c.Write([]byte{5, 1, 0})
	reply := make([]byte, 2)
	if _, err := io.ReadFull(c, reply); err != nil || reply[1] != 0 {
		t.Fatalf("greeting reply %v, %v", reply, err)
	}
	req := append([]byte{5, 1, 0, 3, byte(len(host))}, host...)
	req = append(req, byte(port>>8), byte(port))
	c.Write(req)
	resp := make([]byte, 10)
	if _, err := io.ReadFull(c, resp); err != nil {
		t.Fatal(err)
	}
	return resp[1], c
}

func TestSOCKSForward(t *testing.T) {
	srv := startTestServer(t, false)
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())
	echo := startEchoServer(t)
	proxy := freePort(t)

	s := srv.session()
	s.Forwards = []Forward{{Type: "dynamic", ListenPort: proxy}}
	id, err := a.Connect(s, testPassword)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Disconnect(id)
	if n := a.TakeNotices(id); len(n) != 1 || !strings.HasPrefix(n[0], "Started a SOCKS proxy") {
		t.Fatalf("notices = %q", n)
	}

	code, c := socksConnect(t, proxy, "localhost", echo)
	if code != 0 {
		t.Fatalf("CONNECT reply = %d", code)
	}
	c.Write([]byte("socks\n"))
	line, err := bufio.NewReader(c).ReadString('\n')
	c.Close()
	if err != nil || strings.TrimSpace(line) != "echo: socks" {
		t.Fatalf("through SOCKS: %q, %v", line, err)
	}

	// A closed port on the far side is reported as refused.
	code, c = socksConnect(t, proxy, "127.0.0.1", freePort(t))
	c.Close()
	if code != 5 {
		t.Errorf("CONNECT to a closed port: reply = %d, want 5", code)
	}
}

func TestTunnelsManage(t *testing.T) {
	srv := startTestServer(t, false)
	a, events := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())
	echo := startEchoServer(t)
	first := freePort(t)

	s := srv.session()
	s.Name = "web"
	s.Forwards = []Forward{{Type: "local", ListenPort: first, Host: "127.0.0.1", Port: echo}}
	id, err := a.Connect(s, testPassword)
	if err != nil {
		t.Fatal(err)
	}
	dup, err := a.Duplicate(id) // a second tab shares the connection and its tunnels
	if err != nil {
		t.Fatal(err)
	}

	if conns := a.ListConnections(); len(conns) != 1 || conns[0].Name != "web" {
		t.Fatalf("connections = %+v", conns)
	}
	list := a.ListTunnels()
	if len(list) != 1 || !list[0].Running || list[0].Connection != "web" || list[0].ListenPort != first {
		t.Fatalf("tunnels = %+v", list)
	}

	// Add a forward to the live connection, through the other tab.
	second := freePort(t)
	added, err := a.AddTunnel(dup, Forward{Type: "local", ListenPort: second, Host: "127.0.0.1", Port: echo})
	if err != nil {
		t.Fatal(err)
	}
	if got := roundTrip(t, second, "added"); got != "echo: added" {
		t.Errorf("added tunnel: %q", got)
	}
	waitEvent(t, events, func(e event) bool { return e.name == "tunnels:changed" })
	if n := len(a.ListTunnels()); n != 2 {
		t.Fatalf("tunnels after add = %d", n)
	}

	// A port that is taken is reported and leaves no tunnel behind.
	if _, err := a.AddTunnel(id, Forward{Type: "local", ListenPort: first, Host: "127.0.0.1", Port: echo}); err == nil {
		t.Error("added a tunnel on a port in use")
	}
	if _, err := a.AddTunnel(id, Forward{Type: "local", ListenPort: 0, Host: "127.0.0.1", Port: echo}); err == nil {
		t.Error("added a tunnel on port 0")
	}
	if n := len(a.ListTunnels()); n != 2 {
		t.Errorf("tunnels after failed adds = %d", n)
	}

	// Stop closes the port and keeps the entry; start opens it again.
	if err := a.StopTunnel(added.ID); err != nil {
		t.Fatal(err)
	}
	if c, err := net.Dial("tcp", "127.0.0.1:"+strconv.Itoa(second)); err == nil {
		c.Close()
		t.Error("stopped tunnel still listening")
	}
	for _, ti := range a.ListTunnels() {
		if ti.ID == added.ID && ti.Running {
			t.Error("stopped tunnel listed as running")
		}
	}
	if err := a.StartTunnel(added.ID); err != nil {
		t.Fatal(err)
	}
	if got := roundTrip(t, second, "again"); got != "echo: again" {
		t.Errorf("restarted tunnel: %q", got)
	}

	// A stopped tunnel whose port was taken meanwhile says why it cannot start.
	if err := a.StopTunnel(added.ID); err != nil {
		t.Fatal(err)
	}
	busy, err := net.Listen("tcp", "127.0.0.1:"+strconv.Itoa(second))
	if err != nil {
		t.Fatal(err)
	}
	if err := a.StartTunnel(added.ID); err == nil {
		t.Error("started a tunnel on a port in use")
	}
	for _, ti := range a.ListTunnels() {
		if ti.ID == added.ID && (ti.Running || ti.Error == "") {
			t.Errorf("tunnel after failed start = %+v", ti)
		}
	}
	busy.Close()

	if err := a.RemoveTunnel(added.ID); err != nil {
		t.Fatal(err)
	}
	if n := len(a.ListTunnels()); n != 1 {
		t.Errorf("tunnels after remove = %d", n)
	}
	if err := a.StopTunnel("nope"); err == nil {
		t.Error("stopped an unknown tunnel")
	}

	// Closing the connection takes its tunnels away.
	a.Disconnect(id)
	a.Disconnect(dup)
	if n := len(a.ListTunnels()) + len(a.ListConnections()); n != 0 {
		t.Errorf("tunnels or connections left after disconnect: %d", n)
	}
}

func TestTunnelFromFailedSessionForward(t *testing.T) {
	srv := startTestServer(t, false)
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())
	echo := startEchoServer(t)
	busy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := busy.Addr().(*net.TCPAddr).Port

	s := srv.session()
	s.Forwards = []Forward{{Type: "local", ListenPort: port, Host: "127.0.0.1", Port: echo}}
	if _, err := a.Connect(s, testPassword); err != nil {
		t.Fatal(err)
	}
	list := a.ListTunnels()
	if len(list) != 1 || list[0].Running || list[0].Error == "" {
		t.Fatalf("tunnels = %+v", list)
	}
	busy.Close()
	if err := a.StartTunnel(list[0].ID); err != nil {
		t.Fatal(err)
	}
	if got := roundTrip(t, port, "late"); got != "echo: late" {
		t.Errorf("late start: %q", got)
	}
}
