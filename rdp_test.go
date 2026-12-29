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
	"path/filepath"
	"strconv"
	"testing"

	"github.com/gorilla/websocket"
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
	ticket, err := a.OpenRDP(host, port)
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
	if err := a.rdp.checkPin(ticket.Destination, []byte("another certificate")); err == nil {
		t.Error("changed certificate accepted")
	}
}
