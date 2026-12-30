package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/asn1"
	"io"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/gorilla/websocket"
	"github.com/zalando/go-keyring"
)

// fakeRDP accepts the X.224 request, switches to TLS and echoes.
func fakeRDP(t *testing.T) (host string, port int) {
	t.Helper()
	pub, key, _ := ed25519.GenerateKey(rand.Reader)
	der, err := x509.CreateCertificate(rand.Reader, &x509.Certificate{SerialNumber: big.NewInt(1)}, &x509.Certificate{SerialNumber: big.NewInt(1)}, pub, key)
	if err != nil {
		t.Fatal(err)
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				if _, err := readTPKT(c); err != nil {
					return
				}
				c.Write([]byte{3, 0, 0, 19, 14, 0xd0, 0, 0, 0, 0, 0, 2, 0, 8, 0, 1, 0, 0, 0})
				s := tls.Server(c, &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}})
				io.Copy(s, s)
			}()
		}
	}()
	h, p, _ := net.SplitHostPort(l.Addr().String())
	n, _ := strconv.Atoi(p)
	return h, n
}

func rdpRequest(t *testing.T, ticket RDPTicket, token string) (*websocket.Conn, rdCleanPathPDU) {
	t.Helper()
	ws, _, err := websocket.DefaultDialer.Dial(ticket.ProxyURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ws.Close() })
	req, err := asn1.Marshal(rdCleanPathPDU{Version: rdCleanPathVersion, Destination: "ignored:1", ProxyAuth: token, X224: []byte{3, 0, 0, 4}})
	if err != nil {
		t.Fatal(err)
	}
	if err := ws.WriteMessage(websocket.BinaryMessage, req); err != nil {
		t.Fatal(err)
	}
	_, data, err := ws.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	var res rdCleanPathPDU
	if _, err := asn1.Unmarshal(data, &res); err != nil {
		t.Fatal(err)
	}
	return ws, res
}

func TestRDPProxy(t *testing.T) {
	a, _ := newTestApp(t)
	a.rdp.pins = filepath.Join(t.TempDir(), "rdp_certs.json")
	host, port := fakeRDP(t)
	ticket, err := a.OpenRDP(host, port, "")
	if err != nil {
		t.Fatal(err)
	}

	ws, res := rdpRequest(t, ticket, ticket.Token)
	if res.Error.ErrorCode != 0 || len(res.ServerCerts) != 1 || len(res.X224) != 19 {
		t.Fatalf("response = %+v", res)
	}
	ws.WriteMessage(websocket.BinaryMessage, []byte("hello"))
	if _, data, err := ws.ReadMessage(); err != nil || string(data) != "hello" {
		t.Fatalf("relay: %q %v", data, err)
	}

	// A ticket works once.
	if _, res := rdpRequest(t, ticket, ticket.Token); res.Error.ErrorCode == 0 {
		t.Error("used token accepted")
	}

	// A changed certificate is refused.
	if err := a.rdp.checkPin(ticket.Destination, ticket.Destination, []byte("another certificate")); err == nil {
		t.Error("changed certificate accepted")
	}
}

func TestRDPSession(t *testing.T) {
	keyring.MockInit()
	a, _ := newTestApp(t)

	desktop, err := a.SaveSession(Session{Protocol: "rdp", Host: "win", User: "admin", JumpHost: "bastion", ForwardAgent: true, SavePassword: true})
	if err != nil {
		t.Fatal(err)
	}
	if desktop.Port != 3389 || desktop.JumpHost != "bastion" || desktop.ForwardAgent {
		t.Fatalf("saved %+v", desktop)
	}
	shell, err := a.SaveSession(Session{Host: "web", User: "root", SavePassword: true})
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{desktop.ID, shell.ID} {
		if err := a.RememberSecret(id, "secret"); err != nil {
			t.Fatal(err)
		}
	}

	if got, err := a.SessionSecret(desktop.ID); err != nil || got != "secret" {
		t.Fatalf("desktop secret = %q, %v", got, err)
	}
	// SSH secrets stay in the backend.
	if got, err := a.SessionSecret(shell.ID); err != nil || got != "" {
		t.Fatalf("SSH secret handed out: %q, %v", got, err)
	}
}

// A refused certificate is explained, and can then be trusted. Through a jump
// host the pin is kept under the route.
func TestRDPThroughJumpHostAndNewCertificate(t *testing.T) {
	t.Setenv("HOME", t.TempDir()) // no default keys for automatic login
	t.Setenv("USERPROFILE", os.Getenv("HOME"))
	t.Setenv("SSH_AUTH_SOCK", "")
	jump := startTestServer(t, false)
	a, _ := newTestApp(t)
	trustHost(t, a, jump, jump.signer.PublicKey())
	host, port := fakeRDP(t)
	hop := testUser + "@" + jump.addr

	if _, err := a.OpenRDP(host, port, hop); err == nil || err.Error() != "jump host password required: "+hop {
		t.Fatalf("err = %v", err)
	}
	a.SetJumpSecret(hop, testPassword)
	ticket, err := a.OpenRDP(host, port, hop)
	if err != nil {
		t.Fatal(err)
	}
	pin := ticket.Destination + " via " + hop
	ws, reply := rdpRequest(t, ticket, ticket.Token)
	ws.Close()
	if reply.Error.ErrorCode != 0 {
		t.Fatalf("through the jump host: %+v", a.RDPError(ticket.Token))
	}

	if err := writePins(a.rdpPinsPath(), map[string]string{pin: "old"}); err != nil {
		t.Fatal(err)
	}
	ticket, err = a.OpenRDP(host, port, hop)
	if err != nil {
		t.Fatal(err)
	}
	ws, reply = rdpRequest(t, ticket, ticket.Token)
	ws.Close()
	failure := a.RDPError(ticket.Token)
	if reply.Error.ErrorCode == 0 || failure.Changed != pin || !strings.Contains(failure.Message, "changed") {
		t.Fatalf("changed certificate: %+v %+v", reply.Error, failure)
	}
	if err := a.TrustRDPCertificate(pin); err != nil {
		t.Fatal(err)
	}
	ticket, err = a.OpenRDP(host, port, hop)
	if err != nil {
		t.Fatal(err)
	}
	ws, reply = rdpRequest(t, ticket, ticket.Token)
	ws.Close()
	if reply.Error.ErrorCode != 0 {
		t.Fatalf("after trusting: %+v", a.RDPError(ticket.Token))
	}
}

func TestSetResolution(t *testing.T) {
	a, _ := newTestApp(t)
	s, err := a.SaveSession(Session{Protocol: "rdp", Host: "win", User: "admin"})
	if err != nil {
		t.Fatal(err)
	}
	if err := a.SetResolution(s.ID, "1920x1080"); err != nil {
		t.Fatal(err)
	}
	if list, _ := a.ListSessions(); list[0].Resolution != "1920x1080" {
		t.Fatalf("list = %+v", list)
	}
	if err := a.DeleteSession(s.ID); err != nil {
		t.Fatal(err)
	}
	if err := a.SetResolution(s.ID, "1280x720"); err != nil {
		t.Fatal(err)
	}
	if list, _ := a.ListSessions(); len(list) != 0 {
		t.Fatalf("a deleted session came back: %+v", list)
	}
}
