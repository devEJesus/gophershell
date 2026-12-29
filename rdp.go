package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/asn1"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// Remote desktop (RDP). The RDP client is IronRDP, compiled to WebAssembly and run
// in the window. A web page cannot open TCP connections, so it talks over a
// WebSocket to this small proxy on localhost, using IronRDP's RDCleanPath
// protocol: the proxy opens the TCP connection, does the TLS handshake, hands
// the server's certificates to the client and then passes bytes both ways.
// The password stays in the page; the proxy never sees it in the clear.

const rdCleanPathVersion = 3390

type rdCleanPathErr struct {
	ErrorCode int `asn1:"explicit,tag:0"`
}

type rdCleanPathPDU struct {
	Version       int            `asn1:"explicit,tag:0"`
	Error         rdCleanPathErr `asn1:"explicit,optional,omitempty,tag:1"`
	Destination   string         `asn1:"explicit,optional,omitempty,utf8,tag:2"`
	ProxyAuth     string         `asn1:"explicit,optional,omitempty,utf8,tag:3"`
	ServerAuth    string         `asn1:"explicit,optional,omitempty,utf8,tag:4"`
	PCB           string         `asn1:"explicit,optional,omitempty,utf8,tag:5"`
	X224          []byte         `asn1:"explicit,optional,omitempty,tag:6"`
	ServerCerts   [][]byte       `asn1:"explicit,optional,omitempty,tag:7"`
	ServerAddress string         `asn1:"explicit,optional,omitempty,utf8,tag:9"`
}

// RDPTicket is what the page needs to reach one server through the proxy.
type RDPTicket struct {
	ProxyURL    string `json:"proxyUrl"`
	Token       string `json:"token"`
	Destination string `json:"destination"`
}

type rdpProxy struct {
	mu      sync.Mutex
	url     string
	server  *http.Server
	tickets map[string]string // one-use token -> host:port
	pins    string            // file of certificate fingerprints by host:port
}

// OpenRDP starts the proxy if needed and returns a one-use ticket for the
// server. The destination is fixed here, not taken from what the page sends.
func (a *App) OpenRDP(host string, port int) (RDPTicket, error) {
	host = strings.Trim(strings.TrimSpace(host), "[]")
	if port == 0 {
		port = 3389
	}
	if host == "" || port < 1 || port > 65535 {
		return RDPTicket{}, errors.New("enter a host and a port")
	}
	p := &a.rdp
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.server == nil {
		l, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			return RDPTicket{}, err
		}
		if p.pins == "" {
			p.pins = filepath.Join(filepath.Dir(a.knownHostsPath), "rdp_certs.json")
		}
		p.url = "ws://" + l.Addr().String() + "/rdp"
		p.tickets = map[string]string{}
		p.server = &http.Server{Handler: http.HandlerFunc(p.serve), ReadHeaderTimeout: 10 * time.Second}
		go p.server.Serve(l)
	}
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		return RDPTicket{}, err
	}
	token := hex.EncodeToString(b)
	destination := net.JoinHostPort(host, strconv.Itoa(port))
	p.tickets[token] = destination
	return RDPTicket{ProxyURL: p.url, Token: token, Destination: destination}, nil
}

func (p *rdpProxy) redeem(token string) (string, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	d, ok := p.tickets[token]
	delete(p.tickets, token)
	return d, ok
}

var rdpUpgrader = websocket.Upgrader{
	// The one-use token in the first message is what authorizes a connection.
	CheckOrigin: func(*http.Request) bool { return true },
}

func (p *rdpProxy) serve(w http.ResponseWriter, r *http.Request) {
	ws, err := rdpUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer ws.Close()
	ws.SetReadLimit(1 << 20)

	server, err := p.handshake(r.Context(), ws)
	if err != nil {
		return
	}
	defer server.Close()

	done := make(chan struct{})
	go func() { // server to page
		defer close(done)
		defer ws.Close()
		buf := make([]byte, 32*1024)
		for {
			n, err := server.Read(buf)
			if n > 0 && ws.WriteMessage(websocket.BinaryMessage, buf[:n]) != nil {
				return
			}
			if err != nil {
				return
			}
		}
	}()
	for { // page to server
		_, data, err := ws.ReadMessage()
		if err != nil {
			break
		}
		if _, err := server.Write(data); err != nil {
			break
		}
	}
	server.Close()
	<-done
}

// handshake reads the client's request, connects and answers it. On failure the
// page gets an error reply.
func (p *rdpProxy) handshake(ctx context.Context, ws *websocket.Conn) (conn net.Conn, err error) {
	defer func() {
		if err != nil {
			reply, _ := asn1.Marshal(rdCleanPathPDU{Version: rdCleanPathVersion, Error: rdCleanPathErr{ErrorCode: 1}})
			_ = ws.WriteMessage(websocket.BinaryMessage, reply)
		}
	}()
	ws.SetReadDeadline(time.Now().Add(15 * time.Second))
	_, data, err := ws.ReadMessage()
	if err != nil {
		return nil, err
	}
	ws.SetReadDeadline(time.Time{})
	var req rdCleanPathPDU
	if _, err := asn1.Unmarshal(data, &req); err != nil {
		return nil, fmt.Errorf("read the request: %w", err)
	}
	destination, ok := p.redeem(req.ProxyAuth)
	if !ok || req.Version != rdCleanPathVersion {
		return nil, errors.New("not authorized")
	}

	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	tcp, err := (&net.Dialer{}).DialContext(ctx, "tcp", destination)
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil {
			tcp.Close()
		}
	}()
	tcp.SetDeadline(time.Now().Add(15 * time.Second))
	if _, err := tcp.Write(req.X224); err != nil {
		return nil, err
	}
	confirm, err := readTPKT(tcp)
	if err != nil {
		return nil, err
	}
	// Byte 11 is the negotiation reply type: 2 accepted, 3 refused.
	if len(confirm) < 19 || confirm[11] != 2 || binary.LittleEndian.Uint32(confirm[15:19]) == 0 {
		return nil, errors.New("the server does not offer TLS")
	}

	// RDP servers use self-signed certificates, so trust on first use, as
	// with SSH host keys.
	secure := tls.Client(tcp, &tls.Config{InsecureSkipVerify: true, MinVersion: tls.VersionTLS12})
	if err := secure.HandshakeContext(ctx); err != nil {
		return nil, err
	}
	var chain [][]byte
	for _, c := range secure.ConnectionState().PeerCertificates {
		chain = append(chain, c.Raw)
	}
	if len(chain) == 0 {
		return nil, errors.New("the server sent no certificate")
	}
	if err := p.checkPin(destination, chain[0]); err != nil {
		return nil, err
	}
	tcp.SetDeadline(time.Time{})

	reply, err := asn1.Marshal(rdCleanPathPDU{
		Version: rdCleanPathVersion, X224: confirm, ServerCerts: chain,
		ServerAddress: tcp.RemoteAddr().String(),
	})
	if err != nil {
		return nil, err
	}
	if err := ws.WriteMessage(websocket.BinaryMessage, reply); err != nil {
		return nil, err
	}
	return secure, nil
}

// readTPKT reads one TPKT packet, header included.
func readTPKT(r io.Reader) ([]byte, error) {
	head := make([]byte, 4)
	if _, err := io.ReadFull(r, head); err != nil {
		return nil, err
	}
	n := int(binary.BigEndian.Uint16(head[2:]))
	if head[0] != 3 || n < 4 || n > 4096 {
		return nil, errors.New("this does not answer like an RDP server")
	}
	packet := append(head, make([]byte, n-4)...)
	_, err := io.ReadFull(r, packet[4:])
	return packet, err
}

// checkPin remembers a server's certificate on first use and refuses a changed one.
func (p *rdpProxy) checkPin(destination string, cert []byte) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	pins := map[string]string{}
	data, err := os.ReadFile(p.pins)
	if err == nil {
		if err := json.Unmarshal(data, &pins); err != nil {
			return fmt.Errorf("read %s: %w", p.pins, err)
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	sum := sha256.Sum256(cert)
	got := hex.EncodeToString(sum[:])
	if known, ok := pins[destination]; ok {
		if known != got {
			return fmt.Errorf("the certificate of %s changed", destination)
		}
		return nil
	}
	pins[destination] = got
	data, err = json.MarshalIndent(pins, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(p.pins, data, 0o600)
}

func (p *rdpProxy) close() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.server != nil {
		p.server.Close()
		p.server = nil
	}
}
