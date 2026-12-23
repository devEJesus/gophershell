package main

import (
	"errors"
	"fmt"
	"io"
	"net"
	"sort"
	"strconv"
	"strings"
	"sync"
)

// Forward is one port forward of a session, like ssh -L or -R. Listening is
// always on the loopback interface, so other machines cannot use the tunnel.
type Forward struct {
	// Type is "local" (-L: a port on this computer reaches Host:Port through
	// the server), "remote" (-R: a port on the server reaches Host:Port here) or
	// "dynamic" (-D: a SOCKS proxy on this computer; Host and Port are unused).
	Type       string `json:"type"`
	ListenPort int    `json:"listenPort"`
	Host       string `json:"host"`
	Port       int    `json:"port"`
}

func (f Forward) target() string {
	return net.JoinHostPort(f.Host, strconv.Itoa(f.Port))
}

// cleanForwards trims and checks a session's forwards.
func cleanForwards(list []Forward) ([]Forward, error) {
	out := []Forward{}
	for _, f := range list {
		f.Host = strings.TrimSpace(f.Host)
		if f.Host == "" {
			f.Host = "localhost"
		}
		switch f.Type {
		case "remote", "dynamic":
		default:
			f.Type = "local"
		}
		if f.Type == "dynamic" {
			f.Host, f.Port = "", 0
			if f.ListenPort < 1 || f.ListenPort > 65535 {
				return nil, fmt.Errorf("SOCKS proxy port %d: must be between 1 and 65535", f.ListenPort)
			}
			out = append(out, f)
			continue
		}
		if f.ListenPort < 1 || f.ListenPort > 65535 || f.Port < 1 || f.Port > 65535 {
			return nil, fmt.Errorf("port forward %d to %s:%d: ports must be between 1 and 65535", f.ListenPort, f.Host, f.Port)
		}
		out = append(out, f)
	}
	return out, nil
}

// tunnel is one port forward on a live connection. It outlives its listener:
// a stopped tunnel stays in the list so it can be started again.
type tunnel struct {
	id string
	f  Forward
	// ln and err are protected by the sharedClient's mutex. ln is nil while
	// the tunnel is stopped; err is the reason the last start failed.
	ln  net.Listener
	err string
}

// text describes the forward for notices.
func (f Forward) text() string {
	switch f.Type {
	case "dynamic":
		return fmt.Sprintf("SOCKS proxy on localhost:%d through the server", f.ListenPort)
	case "remote":
		return fmt.Sprintf("port %d on the server to %s on this computer", f.ListenPort, f.target())
	}
	return fmt.Sprintf("localhost:%d to %s through the server", f.ListenPort, f.target())
}

// startForwards opens the session's forwards on a new connection and returns a
// line per forward for the terminal. A forward that fails (port in use, server
// refuses) is reported but does not fail the connection; it stays in the
// tunnel list, stopped, so it can be started again.
func (sc *sharedClient) startForwards(list []Forward) []string {
	var notices []string
	for _, f := range list {
		t := sc.addTunnel(f)
		text := f.text()
		if err := sc.startTunnel(t); err != nil {
			if f.Type == "dynamic" {
				notices = append(notices, fmt.Sprintf("! Could not start the %s: %v", text, err))
			} else {
				notices = append(notices, fmt.Sprintf("! Could not forward %s: %v", text, err))
			}
			continue
		}
		if f.Type == "dynamic" {
			notices = append(notices, "Started a "+text)
		} else {
			notices = append(notices, "Forwarding "+text)
		}
	}
	return notices
}

// addTunnel records a forward, stopped.
func (sc *sharedClient) addTunnel(f Forward) *tunnel {
	t := &tunnel{id: newID(), f: f}
	sc.mu.Lock()
	sc.tunnels = append(sc.tunnels, t)
	sc.mu.Unlock()
	return t
}

// listen opens the listener of a forward and returns it with the function that
// serves it.
func (sc *sharedClient) listen(f Forward) (net.Listener, func(net.Listener), error) {
	local := net.JoinHostPort("127.0.0.1", strconv.Itoa(f.ListenPort))
	switch f.Type {
	case "dynamic":
		ln, err := net.Listen("tcp", local)
		return ln, func(ln net.Listener) { serveSOCKS(ln, sc.Dial) }, err
	case "remote":
		ln, err := sc.Listen("tcp", local)
		return ln, func(ln net.Listener) {
			serveForward(ln, func() (net.Conn, error) { return net.Dial("tcp", f.target()) })
		}, err
	}
	ln, err := net.Listen("tcp", local)
	return ln, func(ln net.Listener) {
		serveForward(ln, func() (net.Conn, error) { return sc.Dial("tcp", f.target()) })
	}, err
}

// startTunnel opens a stopped tunnel's listener. Starting a running tunnel does nothing.
func (sc *sharedClient) startTunnel(t *tunnel) error {
	sc.mu.Lock()
	running := t.ln != nil
	sc.mu.Unlock()
	if running {
		return nil
	}
	ln, serve, err := sc.listen(t.f)
	sc.mu.Lock()
	defer sc.mu.Unlock()
	if err == nil && (sc.refs == 0 || t.ln != nil) {
		ln.Close()
		if t.ln != nil {
			return nil
		}
		err = errors.New("the connection is closed")
	}
	if err != nil {
		t.err = err.Error()
		return err
	}
	t.ln, t.err = ln, ""
	go serve(ln)
	return nil
}

// stopTunnel closes a tunnel's listener. Connections already through it carry on.
func (sc *sharedClient) stopTunnel(t *tunnel) {
	sc.mu.Lock()
	defer sc.mu.Unlock()
	if t.ln != nil {
		t.ln.Close()
		t.ln = nil
	}
	t.err = ""
}

// removeTunnel stops a tunnel and drops it from the list.
func (sc *sharedClient) removeTunnel(t *tunnel) {
	sc.stopTunnel(t)
	sc.mu.Lock()
	defer sc.mu.Unlock()
	for i, o := range sc.tunnels {
		if o == t {
			sc.tunnels = append(sc.tunnels[:i], sc.tunnels[i+1:]...)
			return
		}
	}
}

// TunnelInfo is a tunnel as the tunnels window shows it.
type TunnelInfo struct {
	ID         string `json:"id"`
	Connection string `json:"connection"` // name of the connection it belongs to
	Type       string `json:"type"`
	ListenPort int    `json:"listenPort"`
	Host       string `json:"host"`
	Port       int    `json:"port"`
	Running    bool   `json:"running"`
	Error      string `json:"error"`
}

// ConnInfo is a live SSH connection a tunnel can be added to.
type ConnInfo struct {
	ID   string `json:"id"` // any tab on the connection
	Name string `json:"name"`
}

// liveClients returns each SSH connection once (tabs from "Duplicate tab" share
// one), with the ID of a tab on it, sorted by name.
func (a *App) liveClients() []liveClient {
	a.mu.Lock()
	seen := map[*sharedClient]bool{}
	var out []liveClient
	for id, c := range a.conns {
		if seen[c.client] {
			continue
		}
		seen[c.client] = true
		out = append(out, liveClient{id, c.client})
	}
	a.mu.Unlock()
	sort.Slice(out, func(i, j int) bool {
		if out[i].client.name != out[j].client.name {
			return out[i].client.name < out[j].client.name
		}
		return out[i].id < out[j].id
	})
	return out
}

type liveClient struct {
	id     string
	client *sharedClient
}

// ListConnections lists the open SSH connections, one per login.
func (a *App) ListConnections() []ConnInfo {
	out := []ConnInfo{}
	for _, lc := range a.liveClients() {
		out = append(out, ConnInfo{ID: lc.id, Name: lc.client.name})
	}
	return out
}

// ListTunnels lists the port forwards of every open connection: those from the
// session and those added later.
func (a *App) ListTunnels() []TunnelInfo {
	out := []TunnelInfo{}
	for _, lc := range a.liveClients() {
		sc := lc.client
		sc.mu.Lock()
		for _, t := range sc.tunnels {
			out = append(out, TunnelInfo{
				ID: t.id, Connection: sc.name, Type: t.f.Type, ListenPort: t.f.ListenPort,
				Host: t.f.Host, Port: t.f.Port, Running: t.ln != nil, Error: t.err,
			})
		}
		sc.mu.Unlock()
	}
	return out
}

func (a *App) findTunnel(id string) (*sharedClient, *tunnel, error) {
	for _, lc := range a.liveClients() {
		lc.client.mu.Lock()
		for _, t := range lc.client.tunnels {
			if t.id == id {
				lc.client.mu.Unlock()
				return lc.client, t, nil
			}
		}
		lc.client.mu.Unlock()
	}
	return nil, nil, errors.New("tunnel not found")
}

// AddTunnel opens a new port forward on a live connection, without changing
// the saved session. It fails when the port cannot be opened.
func (a *App) AddTunnel(connID string, f Forward) (TunnelInfo, error) {
	c, err := a.getConn(connID)
	if err != nil {
		return TunnelInfo{}, err
	}
	list, err := cleanForwards([]Forward{f})
	if err != nil {
		return TunnelInfo{}, err
	}
	f = list[0]
	t := c.client.addTunnel(f)
	if err := c.client.startTunnel(t); err != nil {
		c.client.removeTunnel(t)
		return TunnelInfo{}, fmt.Errorf("could not forward %s: %w", f.text(), err)
	}
	a.emit("tunnels:changed")
	return TunnelInfo{ID: t.id, Connection: c.client.name, Type: f.Type, ListenPort: f.ListenPort, Host: f.Host, Port: f.Port, Running: true}, nil
}

// StartTunnel opens a stopped tunnel again.
func (a *App) StartTunnel(id string) error {
	sc, t, err := a.findTunnel(id)
	if err != nil {
		return err
	}
	err = sc.startTunnel(t)
	a.emit("tunnels:changed")
	return err
}

// StopTunnel closes a tunnel's port. It stays in the list.
func (a *App) StopTunnel(id string) error {
	sc, t, err := a.findTunnel(id)
	if err != nil {
		return err
	}
	sc.stopTunnel(t)
	a.emit("tunnels:changed")
	return nil
}

// RemoveTunnel stops a tunnel and removes it from the list. The saved session
// keeps its forwards.
func (a *App) RemoveTunnel(id string) error {
	sc, t, err := a.findTunnel(id)
	if err != nil {
		return err
	}
	sc.removeTunnel(t)
	a.emit("tunnels:changed")
	return nil
}

// serveForward accepts until the listener closes and joins each connection to
// a new one made by dial.
func serveForward(ln net.Listener, dial func() (net.Conn, error)) {
	for {
		in, err := ln.Accept()
		if err != nil {
			return
		}
		go func() {
			out, err := dial()
			if err != nil {
				in.Close()
				return
			}
			pipe(in, out)
		}()
	}
}

// pipe copies both ways until either side ends, then closes both.
func pipe(a, b net.Conn) {
	var once sync.Once
	closeBoth := func() {
		a.Close()
		b.Close()
	}
	var wg sync.WaitGroup
	wg.Add(2)
	for _, p := range [][2]net.Conn{{a, b}, {b, a}} {
		go func(dst, src net.Conn) {
			defer wg.Done()
			_, err := io.Copy(dst, src)
			// A clean EOF on one side ends only that direction when possible,
			// so request/response protocols can finish.
			if cw, ok := dst.(interface{ CloseWrite() error }); ok && err == nil {
				if cw.CloseWrite() == nil {
					return
				}
			}
			once.Do(closeBoth)
		}(p[0], p[1])
	}
	wg.Wait()
	once.Do(closeBoth)
}

// parseJumpHosts splits a ProxyJump list into sessions for each hop. A hop
// without a user takes defaultUser; without a port, 22.
func parseJumpHosts(spec, defaultUser string) ([]Session, error) {
	spec = strings.TrimSpace(spec)
	if spec == "" || strings.EqualFold(spec, "none") {
		return nil, nil
	}
	var hops []Session
	for _, part := range strings.Split(spec, ",") {
		part = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(part), "ssh://"))
		if part == "" {
			return nil, errors.New("jump host list has an empty entry")
		}
		hop := Session{User: defaultUser, Port: 22}
		if i := strings.LastIndex(part, "@"); i >= 0 {
			hop.User, part = part[:i], part[i+1:]
		}
		hop.Host = part
		if h, p, err := net.SplitHostPort(part); err == nil {
			port, err := strconv.Atoi(p)
			if err != nil || port < 1 || port > 65535 {
				return nil, fmt.Errorf("jump host %q: bad port", part)
			}
			hop.Host, hop.Port = h, port
		}
		hop.Host = strings.Trim(hop.Host, "[]")
		if hop.Host == "" || hop.User == "" || strings.ContainsAny(hop.Host, " /") {
			return nil, fmt.Errorf("jump host %q: use user@host or user@host:port", part)
		}
		hops = append(hops, hop)
	}
	return hops, nil
}
