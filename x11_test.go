package main

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"io"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

// x11SetupPacket builds the first packet of an X connection (little endian,
// protocol 11.0) with the given authorization.
func x11SetupPacket(name string, data []byte) []byte {
	pad := func(n int) int { return (n + 3) &^ 3 }
	p := make([]byte, 12, 12+pad(len(name))+pad(len(data)))
	p[0] = 'l'
	binary.LittleEndian.PutUint16(p[2:], 11)
	binary.LittleEndian.PutUint16(p[6:], uint16(len(name)))
	binary.LittleEndian.PutUint16(p[8:], uint16(len(data)))
	p = append(p, name...)
	p = append(p, make([]byte, pad(len(name))-len(name))...)
	p = append(p, data...)
	return append(p, make([]byte, pad(len(data))-len(data))...)
}

func TestParseDisplay(t *testing.T) {
	for _, c := range []struct {
		in, network, address string
		number               int
		screen               uint32
		bad                  bool
	}{
		{in: ":0", network: "unix", address: "/tmp/.X11-unix/X0"},
		{in: ":1.2", network: "unix", address: "/tmp/.X11-unix/X1", number: 1, screen: 2},
		{in: "unix:3", network: "unix", address: "/tmp/.X11-unix/X3", number: 3},
		{in: "localhost:10.0", network: "tcp", address: "localhost:6010", number: 10},
		{in: "[::1]:2", network: "tcp", address: "[::1]:6002", number: 2},
		{in: "nodisplay", bad: true},
		{in: ":x", bad: true},
		{in: ":0.y", bad: true},
	} {
		network, address, number, screen, err := parseDisplay(c.in)
		if c.bad {
			if err == nil {
				t.Errorf("%q: no error", c.in)
			}
			continue
		}
		if err != nil || network != c.network || address != c.address || number != c.number || screen != c.screen {
			t.Errorf("%q = %s %s %d %d %v", c.in, network, address, number, screen, err)
		}
	}
}

func xauthEntry(family uint16, address, number, name string, cookie []byte) []byte {
	b := binary.BigEndian.AppendUint16(nil, family)
	for _, f := range [][]byte{[]byte(address), []byte(number), []byte(name), cookie} {
		b = binary.BigEndian.AppendUint16(b, uint16(len(f)))
		b = append(b, f...)
	}
	return b
}

func TestReadXauthCookie(t *testing.T) {
	path := filepath.Join(t.TempDir(), "xauth")
	file := bytes.Join([][]byte{
		xauthEntry(xauthFamilyLocal, "other", "0", x11AuthProtocol, []byte("other-host-cookie")),
		xauthEntry(xauthFamilyLocal, "mine", "1", x11AuthProtocol, []byte("wrong-display-xx")),
		xauthEntry(xauthFamilyWild, "", "0", x11AuthProtocol, []byte("wildcard-cookie!")),
		xauthEntry(xauthFamilyLocal, "mine", "0", "XDM-AUTHORIZATION-1", []byte("wrong-protocol-x")),
		xauthEntry(xauthFamilyLocal, "mine", "0", x11AuthProtocol, []byte("exact-cookie-123")),
	}, nil)
	if err := os.WriteFile(path, file, 0o600); err != nil {
		t.Fatal(err)
	}
	if got := readXauthCookie(path, "mine", 0); string(got) != "exact-cookie-123" {
		t.Errorf("own host: %q", got)
	}
	if got := readXauthCookie(path, "renamed", 0); string(got) != "wildcard-cookie!" {
		t.Errorf("wildcard: %q", got)
	}
	if got := readXauthCookie(path, "mine", 7); got != nil {
		t.Errorf("unknown display: %q", got)
	}
	if got := readXauthCookie(filepath.Join(t.TempDir(), "missing"), "mine", 0); got != nil {
		t.Errorf("missing file: %q", got)
	}
	// A file cut short gives what was read before the cut, and no panic.
	if err := os.WriteFile(path, file[:len(file)-30], 0o600); err != nil {
		t.Fatal(err)
	}
	if got := readXauthCookie(path, "mine", 0); string(got) != "wildcard-cookie!" {
		t.Errorf("truncated file: %q", got)
	}
}

func TestRewriteX11Setup(t *testing.T) {
	fake, real := []byte("fake-cookie-1234"), []byte("real-cookie-5678")
	trailer := []byte("rest of the stream")

	var out bytes.Buffer
	in := bytes.NewReader(append(x11SetupPacket(x11AuthProtocol, fake), trailer...))
	if err := rewriteX11Setup(&out, in, fake, real); err != nil {
		t.Fatal(err)
	}
	if want := x11SetupPacket(x11AuthProtocol, real); !bytes.Equal(out.Bytes(), want) {
		t.Errorf("rewritten packet = %q, want %q", out.Bytes(), want)
	}
	if rest, _ := io.ReadAll(in); !bytes.Equal(rest, trailer) {
		t.Errorf("rewrite consumed more than the setup packet: %q left", rest)
	}

	// Without a real cookie the packet passes through unchanged.
	out.Reset()
	packet := x11SetupPacket(x11AuthProtocol, fake)
	if err := rewriteX11Setup(&out, bytes.NewReader(packet), fake, nil); err != nil || !bytes.Equal(out.Bytes(), packet) {
		t.Errorf("no real cookie: %v, %q", err, out.Bytes())
	}

	// A packet with another cookie, another protocol or garbage is refused and nothing is written.
	for name, bad := range map[string][]byte{
		"wrong cookie":   x11SetupPacket(x11AuthProtocol, []byte("not-the-fake-one")),
		"wrong protocol": x11SetupPacket("XDM-AUTHORIZATION-1", fake),
		"no auth":        x11SetupPacket("", nil),
		"not X11":        []byte("GET / HTTP/1.1\r\nHost: example\r\n\r\n"),
		"cut short":      x11SetupPacket(x11AuthProtocol, fake)[:20],
	} {
		out.Reset()
		if err := rewriteX11Setup(&out, bytes.NewReader(bad), fake, real); err == nil || out.Len() != 0 {
			t.Errorf("%s: err = %v, wrote %d bytes", name, err, out.Len())
		}
	}

	// Big-endian clients work too.
	be := x11SetupPacket(x11AuthProtocol, fake)
	be[0] = 'B'
	binary.BigEndian.PutUint16(be[6:], uint16(len(x11AuthProtocol)))
	binary.BigEndian.PutUint16(be[8:], uint16(len(fake)))
	out.Reset()
	if err := rewriteX11Setup(&out, bytes.NewReader(be), fake, real); err != nil || !bytes.Contains(out.Bytes(), real) {
		t.Errorf("big endian: %v, %q", err, out.Bytes())
	}
}

// startFakeXServer listens like an X server on TCP port 6000+n for some free n,
// points DISPLAY at it and makes XAUTHORITY hold realCookie for it. Each
// connection's authorization data goes to the returned channel; the server
// answers "OK".
func startFakeXServer(t *testing.T, realCookie []byte) chan []byte {
	t.Helper()
	if runtime.GOOS != "linux" {
		t.Skip("X11 forwarding is for Linux")
	}
	var ln net.Listener
	n := 0
	for n = 30; n < 90; n++ {
		var err error
		if ln, err = net.Listen("tcp", "127.0.0.1:"+strconv.Itoa(6000+n)); err == nil {
			break
		}
	}
	if ln == nil {
		t.Skip("no free X11 port (6030-6089)")
	}
	t.Cleanup(func() { ln.Close() })
	t.Setenv("DISPLAY", "127.0.0.1:"+strconv.Itoa(n))
	path := filepath.Join(t.TempDir(), "xauth")
	if err := os.WriteFile(path, xauthEntry(xauthFamilyWild, "", strconv.Itoa(n), x11AuthProtocol, realCookie), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("XAUTHORITY", path)

	got := make(chan []byte, 4)
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				packet := make([]byte, 12+20+16) // header, padded protocol name, cookie
				if _, err := io.ReadFull(c, packet); err != nil {
					return
				}
				got <- packet[32:]
				c.Write([]byte("OK"))
			}()
		}
	}()
	return got
}

func TestX11Forwarding(t *testing.T) {
	real := []byte("real-cookie-5678")
	seen := startFakeXServer(t, real)
	srv := startTestServer(t, false)
	srv.x11 = make(chan x11Result, 1)
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())

	s := srv.session()
	s.ForwardX11 = true
	id, err := a.Connect(s, testPassword)
	if err != nil {
		t.Fatal(err)
	}
	if notices := a.TakeNotices(id); len(notices) != 1 || !strings.HasPrefix(notices[0], "X11 forwarding:") {
		t.Errorf("notices = %q", notices)
	}
	if err := a.StartShell(id, 80, 24); err != nil {
		t.Fatal(err)
	}
	select {
	case res := <-srv.x11:
		if res.request.AuthProtocol != x11AuthProtocol || len(res.request.AuthCookie) != 32 {
			t.Errorf("x11-req = %+v", res.request)
		}
		if res.request.AuthCookie == hex.EncodeToString(real) {
			t.Error("the real cookie was sent to the server")
		}
		if res.reply != "OK" {
			t.Errorf("the X server's answer did not come back: %q", res.reply)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the server never got the X11 request")
	}
	select {
	case cookie := <-seen:
		if !bytes.Equal(cookie, real) {
			t.Errorf("the X server got cookie %q, want the real one", cookie)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the X server was never reached")
	}
}

func TestX11ForwardingOffByDefault(t *testing.T) {
	startFakeXServer(t, []byte("real-cookie-5678"))
	srv := startTestServer(t, false)
	srv.x11 = make(chan x11Result, 1)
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
	case <-srv.x11:
		t.Fatal("X11 forwarded without ForwardX11")
	case <-time.After(300 * time.Millisecond):
	}
}

func TestX11ForwardingRefused(t *testing.T) {
	startFakeXServer(t, []byte("real-cookie-5678"))
	srv := startTestServer(t, false) // no x11: refuses x11-req
	a, events := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())

	s := srv.session()
	s.ForwardX11 = true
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
		out, _ := base64Decode(e.data[0].(string))
		return bytes.Contains(out, []byte("refused X11 forwarding"))
	})
}

func TestX11ForwardingWithoutDisplay(t *testing.T) {
	t.Setenv("DISPLAY", "")
	srv := startTestServer(t, false)
	srv.x11 = make(chan x11Result, 1)
	a, _ := newTestApp(t)
	trustHost(t, a, srv, srv.signer.PublicKey())

	s := srv.session()
	s.ForwardX11 = true
	id, err := a.Connect(s, testPassword)
	if err != nil {
		t.Fatal(err)
	}
	if notices := a.TakeNotices(id); len(notices) != 1 || !strings.HasPrefix(notices[0], "! X11 forwarding is off") {
		t.Errorf("notices = %q", notices)
	}
	if err := a.StartShell(id, 80, 24); err != nil {
		t.Fatal(err)
	}
	select {
	case <-srv.x11:
		t.Fatal("asked for X11 forwarding without a display")
	case <-time.After(300 * time.Millisecond):
	}
}

func base64Decode(s string) ([]byte, error) { return base64.StdEncoding.DecodeString(s) }
