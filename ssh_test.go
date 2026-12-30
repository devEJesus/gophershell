package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
	"golang.org/x/crypto/ssh/knownhosts"
)

const (
	testUser     = "tester"
	testPassword = "secret"
)

// testClientKey is a key every test server accepts for testUser, for tests
// that log in without a password (such as jump hosts).
var testClientKey = func() ed25519.PrivateKey {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		panic(err)
	}
	return priv
}()

// testServer is an in-process SSH server: the shell echoes input and exits on
// "exit", and the sftp subsystem serves an in-memory filesystem.
type testServer struct {
	addr   string
	host   string
	port   int
	signer ssh.Signer
	// ignoreKeepalive makes the server never answer global requests, like a dead peer.
	ignoreKeepalive bool
	// agentKeys, when set, makes the server accept agent forwarding and send
	// the keys it then lists through the forwarded agent.
	agentKeys chan []*agent.Key
	// x11, when set, makes the server accept X11 forwarding: it opens an x11
	// channel, sends an X connection setup with the cookie it was given, and
	// reports the request and the first byte the client answers.
	x11 chan x11Result
	// shellHome, when set, makes "sh -c ..." commands really run, with HOME set
	// to this folder, as a server's shell would.
	shellHome string
}

func startTestServer(t *testing.T, ignoreKeepalive bool) *testServer {
	t.Helper()
	return startTestServerWith(t, ignoreKeepalive, nil)
}

// startTestServerWith lets configure change the server's login settings.
func startTestServerWith(t *testing.T, ignoreKeepalive bool, configure func(*ssh.ServerConfig)) *testServer {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	cfg := &ssh.ServerConfig{
		PasswordCallback: func(c ssh.ConnMetadata, pass []byte) (*ssh.Permissions, error) {
			if c.User() == testUser && string(pass) == testPassword {
				return nil, nil
			}
			return nil, errors.New("access denied")
		},
		PublicKeyCallback: func(c ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			want, _ := ssh.NewPublicKey(testClientKey.Public())
			if c.User() == testUser && bytes.Equal(key.Marshal(), want.Marshal()) {
				return nil, nil
			}
			return nil, errors.New("unknown key")
		},
	}
	cfg.AddHostKey(signer)
	if configure != nil {
		configure(cfg)
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })

	srv := &testServer{addr: ln.Addr().String(), signer: signer, ignoreKeepalive: ignoreKeepalive}
	host, port, _ := net.SplitHostPort(srv.addr)
	srv.host = host
	srv.port, _ = strconv.Atoi(port)

	go func() {
		for {
			nc, err := ln.Accept()
			if err != nil {
				return
			}
			go srv.serveConn(nc, cfg)
		}
	}()
	return srv
}

func (srv *testServer) serveConn(nc net.Conn, cfg *ssh.ServerConfig) {
	sc, chans, reqs, err := ssh.NewServerConn(nc, cfg)
	if err != nil {
		nc.Close()
		return
	}
	defer sc.Close()
	go func() {
		for req := range reqs {
			if srv.ignoreKeepalive {
				continue
			}
			if req.Type == "tcpip-forward" {
				srv.remoteForward(sc, req)
				continue
			}
			req.Reply(false, nil)
		}
	}()
	for nch := range chans {
		if nch.ChannelType() == "direct-tcpip" {
			go directTCPIP(nch)
			continue
		}
		if nch.ChannelType() != "session" {
			nch.Reject(ssh.UnknownChannelType, "only sessions")
			continue
		}
		ch, chReqs, err := nch.Accept()
		if err != nil {
			return
		}
		go srv.handleSession(sc, ch, chReqs)
	}
}

// directTCPIP serves ssh -L and jump host connections: dial the requested
// address and join it to the channel.
func directTCPIP(nch ssh.NewChannel) {
	var req struct {
		Host     string
		Port     uint32
		OrigHost string
		OrigPort uint32
	}
	if err := ssh.Unmarshal(nch.ExtraData(), &req); err != nil {
		nch.Reject(ssh.ConnectionFailed, "bad request")
		return
	}
	out, err := net.Dial("tcp", net.JoinHostPort(req.Host, strconv.Itoa(int(req.Port))))
	if err != nil {
		nch.Reject(ssh.ConnectionFailed, err.Error())
		return
	}
	ch, chReqs, err := nch.Accept()
	if err != nil {
		out.Close()
		return
	}
	go ssh.DiscardRequests(chReqs)
	go func() {
		io.Copy(ch, out)
		ch.CloseWrite()
	}()
	io.Copy(out, ch)
	out.Close()
}

// remoteForward serves ssh -R: listen on the requested port and open a
// forwarded-tcpip channel back to the client for each connection.
func (srv *testServer) remoteForward(sc *ssh.ServerConn, req *ssh.Request) {
	var fwd struct {
		Addr string
		Port uint32
	}
	if err := ssh.Unmarshal(req.Payload, &fwd); err != nil {
		req.Reply(false, nil)
		return
	}
	ln, err := net.Listen("tcp", net.JoinHostPort(fwd.Addr, strconv.Itoa(int(fwd.Port))))
	if err != nil {
		req.Reply(false, nil)
		return
	}
	port := uint32(ln.Addr().(*net.TCPAddr).Port)
	req.Reply(true, ssh.Marshal(struct{ Port uint32 }{port}))
	go func() {
		sc.Wait()
		ln.Close()
	}()
	go func() {
		for {
			in, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				payload := ssh.Marshal(struct {
					Addr     string
					Port     uint32
					OrigAddr string
					OrigPort uint32
				}{fwd.Addr, port, "127.0.0.1", 1})
				ch, reqs, err := sc.OpenChannel("forwarded-tcpip", payload)
				if err != nil {
					in.Close()
					return
				}
				go ssh.DiscardRequests(reqs)
				go func() {
					io.Copy(ch, in)
					ch.CloseWrite()
				}()
				io.Copy(in, ch)
				in.Close()
			}()
		}
	}()
}

func (srv *testServer) handleSession(sc *ssh.ServerConn, ch ssh.Channel, reqs <-chan *ssh.Request) {
	for req := range reqs {
		switch req.Type {
		case "auth-agent-req@openssh.com":
			req.Reply(srv.agentKeys != nil, nil)
			if srv.agentKeys != nil {
				go srv.listForwardedAgent(sc)
			}
		case "x11-req":
			req.Reply(srv.x11 != nil, nil)
			if srv.x11 != nil {
				var r x11Request
				ssh.Unmarshal(req.Payload, &r)
				go srv.useX11(sc, r)
			}
		case "pty-req", "window-change", "env":
			req.Reply(true, nil)
		case "shell":
			req.Reply(true, nil)
			go echoShell(ch)
		case "exec":
			req.Reply(true, nil)
			var cmd struct{ Command string }
			ssh.Unmarshal(req.Payload, &cmd)
			go func() {
				defer ch.Close()
				status := uint32(0)
				if srv.shellHome != "" && strings.HasPrefix(cmd.Command, "sh -c ") {
					c := exec.Command("sh", "-c", cmd.Command)
					c.Env = append(os.Environ(), "HOME="+srv.shellHome)
					out, err := c.Output()
					ch.Write(out)
					if err != nil {
						status = 1
					}
				} else if cmd.Command == "fail" {
					ch.Stderr().Write([]byte("boom"))
					status = 3
				} else {
					ch.Write([]byte("ran: " + cmd.Command))
				}
				ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{status}))
			}()
		case "subsystem":
			if len(req.Payload) > 4 && string(req.Payload[4:]) == "sftp" {
				req.Reply(true, nil)
				go func() {
					server := sftp.NewRequestServer(ch, sftp.InMemHandler())
					_ = server.Serve()
					server.Close()
					ch.Close()
				}()
			} else {
				req.Reply(false, nil)
			}
		default:
			req.Reply(false, nil)
		}
	}
}

// listForwardedAgent asks the client's agent for its keys, as a program on
// the server would after ssh -A.
func (srv *testServer) listForwardedAgent(sc *ssh.ServerConn) {
	ch, reqs, err := sc.OpenChannel("auth-agent@openssh.com", nil)
	if err != nil {
		srv.agentKeys <- nil
		return
	}
	go ssh.DiscardRequests(reqs)
	defer ch.Close()
	keys, _ := agent.NewClient(ch).List()
	srv.agentKeys <- keys
}

func echoShell(ch ssh.Channel) {
	defer ch.Close()
	var seen []byte
	buf := make([]byte, 1024)
	for {
		n, err := ch.Read(buf)
		if n > 0 {
			ch.Write(buf[:n])
			seen = append(seen, buf[:n]...)
			if bytes.Contains(seen, []byte("exit\r")) {
				ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{0}))
				return
			}
		}
		if err != nil {
			return
		}
	}
}

type event struct {
	name string
	data []interface{}
}

// newTestApp returns an App with temp config paths and a channel of emitted events.
func newTestApp(t *testing.T) (*App, chan event) {
	t.Helper()
	dir := t.TempDir()
	a := NewApp()
	a.store = &sessionStore{path: filepath.Join(dir, "sessions.json")}
	a.knownHostsPath = filepath.Join(dir, "known_hosts")
	events := make(chan event, 1000)
	a.emit = func(name string, data ...interface{}) { events <- event{name, data} }
	t.Cleanup(func() { a.shutdown(nil) })
	return a, events
}

func waitEvent(t *testing.T, events <-chan event, match func(event) bool) event {
	t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case e := <-events:
			if match(e) {
				return e
			}
		case <-deadline:
			t.Fatal("timed out waiting for event")
		}
	}
}

func (srv *testServer) session() Session {
	return Session{Host: srv.host, Port: srv.port, User: testUser, AuthType: "password"}
}

// trustHost writes the server's key to the app's known_hosts so Connect does not prompt.
func trustHost(t *testing.T, a *App, srv *testServer, key ssh.PublicKey) {
	t.Helper()
	line := knownhosts.Line([]string{knownhosts.Normalize(srv.addr)}, key)
	if err := os.WriteFile(a.knownHostsPath, []byte(line+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestConnectWrongPassword(t *testing.T) {
	srv := startTestServer(t, false)
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())

	_, err := a.Connect(srv.session(), "wrong")
	if err == nil || !strings.Contains(err.Error(), "unable to authenticate") {
		t.Fatalf("err = %v, want authentication failure", err)
	}
}

func TestUnknownHostKeyPrompt(t *testing.T) {
	for _, accept := range []bool{true, false} {
		t.Run(strconv.FormatBool(accept), func(t *testing.T) {
			srv := startTestServer(t, false)
			a, events := newTestApp(t)

			type result struct {
				id  string
				err error
			}
			done := make(chan result, 1)
			go func() {
				id, err := a.Connect(srv.session(), testPassword)
				done <- result{id, err}
			}()

			e := waitEvent(t, events, func(e event) bool { return e.name == "hostkey:confirm" })
			prompt := e.data[0].(HostKeyPrompt)
			if prompt.Fingerprint != ssh.FingerprintSHA256(srv.signer.PublicKey()) {
				t.Errorf("fingerprint = %s", prompt.Fingerprint)
			}
			a.ConfirmHostKey(prompt.ID, accept)

			r := <-done
			if accept {
				if r.err != nil {
					t.Fatalf("connect: %v", r.err)
				}
				// The key is now saved, so a second connect must not prompt.
				id, err := a.Connect(srv.session(), testPassword)
				if err != nil {
					t.Fatalf("second connect: %v", err)
				}
				a.Disconnect(id)
				a.Disconnect(r.id)
			} else if r.err == nil || !strings.Contains(r.err.Error(), "host key rejected") {
				t.Fatalf("err = %v, want host key rejected", r.err)
			}
		})
	}
}

func TestChangedHostKeyRefused(t *testing.T) {
	srv := startTestServer(t, false)
	a, events := newTestApp(t)
	other, _, _ := ed25519.GenerateKey(rand.Reader)
	otherKey, _ := ssh.NewPublicKey(other)
	trustHost(t, a, srv, otherKey)

	_, err := a.Connect(srv.session(), testPassword)
	if err == nil || !strings.Contains(err.Error(), "HOST KEY CHANGED") {
		t.Fatalf("err = %v, want HOST KEY CHANGED", err)
	}
	select {
	case e := <-events:
		t.Fatalf("unexpected event %s", e.name)
	default:
	}
}

func TestShellRoundTrip(t *testing.T) {
	srv := startTestServer(t, false)
	a, events := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())

	id, err := a.Connect(srv.session(), testPassword)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.StartShell(id, 80, 24); err != nil {
		t.Fatal(err)
	}
	if err := a.Resize(id, 120, 40); err != nil {
		t.Fatal(err)
	}
	if err := a.Write(id, "héllo\r"); err != nil {
		t.Fatal(err)
	}

	var output []byte
	waitEvent(t, events, func(e event) bool {
		if e.name != "term:data:"+id {
			return false
		}
		chunk, err := base64.StdEncoding.DecodeString(e.data[0].(string))
		if err != nil {
			t.Fatal(err)
		}
		output = append(output, chunk...)
		return bytes.Contains(output, []byte("héllo"))
	})

	if err := a.Write(id, "exit\r"); err != nil {
		t.Fatal(err)
	}
	closed := waitEvent(t, events, func(e event) bool { return e.name == "term:closed:"+id })
	if len(closed.data) != 1 || closed.data[0] != "exit" {
		t.Errorf("close reason = %v, want exit", closed.data)
	}
	if _, err := a.getConn(id); err == nil {
		t.Error("connection still registered after shell exit")
	}
}

func TestKeepaliveClosesDeadConnection(t *testing.T) {
	srv := startTestServer(t, true)
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())

	id, err := a.Connect(srv.session(), testPassword)
	if err != nil {
		t.Fatal(err)
	}
	c, err := a.getConn(id)
	if err != nil {
		t.Fatal(err)
	}
	go keepalive(c.client, 20*time.Millisecond, 50*time.Millisecond)

	closed := make(chan struct{})
	go func() {
		c.client.Wait()
		close(closed)
	}()
	select {
	case <-closed:
	case <-time.After(5 * time.Second):
		t.Fatal("keepalive did not close an unresponsive connection")
	}
}

func TestAutoAuthFallsBackToPassword(t *testing.T) {
	t.Setenv("HOME", t.TempDir()) // no default keys
	t.Setenv("USERPROFILE", os.Getenv("HOME"))
	t.Setenv("SSH_AUTH_SOCK", "")
	srv := startTestServer(t, false)
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())
	s := srv.session()
	s.AuthType = "auto"

	if _, err := a.Connect(s, ""); err == nil || !strings.Contains(err.Error(), "password required") {
		t.Fatalf("no keys, no password: err = %v, want password required", err)
	}
	id, err := a.Connect(s, testPassword)
	if err != nil {
		t.Fatalf("auto with password: %v", err)
	}
	a.Disconnect(id)
}

// An encrypted default key asks for its passphrase once the server accepts it.
func TestAutoAuthAsksForKeyPassphrase(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("SSH_AUTH_SOCK", "")
	block, err := ssh.MarshalPrivateKeyWithPassphrase(testClientKey, "", []byte("open sesame"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(home, ".ssh"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, ".ssh", "id_ed25519"), pem.EncodeToMemory(block), 0o600); err != nil {
		t.Fatal(err)
	}
	srv := startTestServer(t, false)
	a, events := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())
	s := srv.session()
	s.AuthType = "auto"

	go func() {
		for e := range events {
			if e.name == "auth:prompt" {
				a.AnswerAuthPrompt(e.data[0].(AuthPrompt).ID, []string{"open sesame"}, true)
				return
			}
		}
	}()
	id, err := a.Connect(s, "")
	if err != nil {
		t.Fatal(err)
	}
	a.Disconnect(id)
}

// twoFactorServer logs in with keyboard-interactive only: the password, then a
// one-time code in a second round, like PAM with Google Authenticator.
func twoFactorServer(t *testing.T) *testServer {
	return startTestServerWith(t, false, func(cfg *ssh.ServerConfig) {
		cfg.PasswordCallback = nil
		cfg.PublicKeyCallback = nil
		cfg.KeyboardInteractiveCallback = func(c ssh.ConnMetadata, challenge ssh.KeyboardInteractiveChallenge) (*ssh.Permissions, error) {
			ans, err := challenge("", "", []string{"Password: "}, []bool{false})
			if err != nil || len(ans) != 1 || ans[0] != testPassword {
				return nil, errors.New("wrong password")
			}
			ans, err = challenge("", "Enter the code from your app.", []string{"Verification code: "}, []bool{false})
			if err != nil || len(ans) != 1 || ans[0] != "123456" {
				return nil, errors.New("wrong code")
			}
			return nil, nil
		}
	})
}

func TestKeyboardInteractiveSecondFactor(t *testing.T) {
	for _, cancel := range []bool{false, true} {
		t.Run(strconv.FormatBool(cancel), func(t *testing.T) {
			srv := twoFactorServer(t)
			a, events := newTestApp(t)
			trustHost(t, a, srv, srv.signer.PublicKey())

			type result struct {
				id  string
				err error
			}
			done := make(chan result, 1)
			go func() {
				id, err := a.Connect(srv.session(), testPassword)
				done <- result{id, err}
			}()

			// The password question is answered from the secret; only the code is asked.
			e := waitEvent(t, events, func(e event) bool { return e.name == "auth:prompt" })
			p := e.data[0].(AuthPrompt)
			if len(p.Questions) != 1 || p.Questions[0] != "Verification code: " || p.Instruction != "Enter the code from your app." || p.Host != srv.session().User+"@"+srv.addr {
				t.Fatalf("prompt = %+v", p)
			}
			a.AnswerAuthPrompt(p.ID, []string{"123456"}, !cancel)

			r := <-done
			if cancel {
				if r.err == nil || !strings.Contains(r.err.Error(), "login cancelled") {
					t.Fatalf("cancelled: err = %v", r.err)
				}
				return
			}
			if r.err != nil {
				t.Fatalf("connect: %v", r.err)
			}
			a.Disconnect(r.id)
		})
	}
}

func TestBrokenConnectionReportsLost(t *testing.T) {
	srv := startTestServer(t, false)
	a, events := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())
	id, err := a.Connect(srv.session(), testPassword)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.StartShell(id, 80, 24); err != nil {
		t.Fatal(err)
	}
	c, _ := a.getConn(id)
	c.client.Client.Close() // what keepalive does when the server stops answering
	closed := waitEvent(t, events, func(e event) bool { return e.name == "term:closed:"+id })
	if len(closed.data) != 1 || closed.data[0] != "lost" {
		t.Errorf("close reason = %v, want lost", closed.data)
	}
}

func TestOutputBufferFlowControl(t *testing.T) {
	o := newOutputBuffer()
	// A writer above the pending limit waits until output is taken.
	o.Write(make([]byte, outputMaxPending))
	wrote := make(chan struct{})
	go func() {
		o.Write([]byte("more"))
		close(wrote)
	}()
	select {
	case <-wrote:
		t.Fatal("Write did not wait for room")
	case <-time.After(50 * time.Millisecond):
	}
	if b := o.take(outputChunk); len(b) != outputChunk {
		t.Fatalf("take = %d bytes, want %d", len(b), outputChunk)
	}
	select {
	case <-wrote:
	case <-time.After(time.Second):
		t.Fatal("Write still waiting after take")
	}

	// The window: waitWindow blocks until the page acknowledges.
	o.sent(outputWindow)
	released := make(chan struct{})
	go func() {
		o.waitWindow()
		close(released)
	}()
	select {
	case <-released:
		t.Fatal("waitWindow returned with a full window")
	case <-time.After(50 * time.Millisecond):
	}
	o.ack(outputChunk)
	select {
	case <-released:
	case <-time.After(time.Second):
		t.Fatal("waitWindow still blocked after an ack")
	}
}

func TestOutputBufferCloseReleasesWriters(t *testing.T) {
	o := newOutputBuffer()
	o.Write(make([]byte, outputMaxPending))
	done := make(chan struct{})
	go func() {
		o.Write([]byte("x"))
		close(done)
	}()
	time.Sleep(30 * time.Millisecond)
	o.close()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("close did not release the writer")
	}
}

// A flood of output reaches the page complete and in order, never more than the
// window ahead of what the page has acknowledged.
func TestForwardOutputFlood(t *testing.T) {
	a := NewApp()
	out := newOutputBuffer()
	readersDone := make(chan struct{})
	var mu sync.Mutex
	received, maxAhead := 0, 0
	a.emit = func(name string, data ...interface{}) {
		if name != "term:data:flood" {
			return
		}
		raw, err := base64.StdEncoding.DecodeString(data[0].(string))
		if err != nil {
			t.Error(err)
			return
		}
		mu.Lock()
		received += len(raw)
		out.mu.Lock()
		if out.inflight > maxAhead {
			maxAhead = out.inflight
		}
		out.mu.Unlock()
		mu.Unlock()
		go func() { // the page parses a little later, then acknowledges
			time.Sleep(time.Millisecond)
			a.AckOutput("flood", len(raw))
		}()
	}
	const total = 6 << 20
	go func() {
		chunk := make([]byte, 32<<10)
		for sent := 0; sent < total; sent += len(chunk) {
			out.Write(chunk)
		}
		close(readersDone)
	}()
	done := make(chan struct{})
	go func() {
		a.forwardOutput("flood", func() string { return "exit" }, out, readersDone)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(20 * time.Second):
		t.Fatal("flood did not finish")
	}
	mu.Lock()
	defer mu.Unlock()
	if received != total {
		t.Errorf("received %d bytes, want %d", received, total)
	}
	if maxAhead > outputWindow+outputChunk {
		t.Errorf("up to %d bytes were unacknowledged, window is %d", maxAhead, outputWindow)
	}
}

type x11Result struct {
	request x11Request
	reply   string // what came back through the channel
}

// useX11 does what an X program on the server does: it opens an x11 channel
// and starts an X connection with the fake cookie from the request.
func (srv *testServer) useX11(sc *ssh.ServerConn, r x11Request) {
	res := x11Result{request: r}
	defer func() { srv.x11 <- res }()
	cookie, _ := hex.DecodeString(r.AuthCookie)
	ch, reqs, err := sc.OpenChannel("x11", ssh.Marshal(struct {
		Addr string
		Port uint32
	}{"127.0.0.1", 1234}))
	if err != nil {
		res.reply = "open: " + err.Error()
		return
	}
	go ssh.DiscardRequests(reqs)
	defer ch.Close()
	ch.Write(x11SetupPacket(x11AuthProtocol, cookie))
	buf := make([]byte, 2)
	n, _ := io.ReadFull(ch, buf)
	res.reply = string(buf[:n])
}
