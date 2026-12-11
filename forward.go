package main

import (
	"errors"
	"fmt"
	"io"
	"net"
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

// startForwards opens the session's forwards on a new connection and returns a
// line per forward for the terminal. A forward that fails (port in use, server
// refuses) is reported but does not fail the connection.
func (sc *sharedClient) startForwards(list []Forward) []string {
	var notices []string
	for _, f := range list {
		var (
			ln   net.Listener
			err  error
			dial func() (net.Conn, error)
			text string
		)
		local := net.JoinHostPort("127.0.0.1", strconv.Itoa(f.ListenPort))
		if f.Type == "dynamic" {
			ln, err = net.Listen("tcp", local)
			text = fmt.Sprintf("SOCKS proxy on localhost:%d through the server", f.ListenPort)
			if err != nil {
				notices = append(notices, fmt.Sprintf("! Could not start the %s: %v", text, err))
				continue
			}
			sc.addListener(ln)
			go serveSOCKS(ln, sc.Dial)
			notices = append(notices, "Started a "+text)
			continue
		}
		if f.Type == "remote" {
			ln, err = sc.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(f.ListenPort)))
			dial = func() (net.Conn, error) { return net.Dial("tcp", f.target()) }
			text = fmt.Sprintf("port %d on the server to %s on this computer", f.ListenPort, f.target())
		} else {
			ln, err = net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(f.ListenPort)))
			dial = func() (net.Conn, error) { return sc.Dial("tcp", f.target()) }
			text = fmt.Sprintf("localhost:%d to %s through the server", f.ListenPort, f.target())
		}
		if err != nil {
			notices = append(notices, fmt.Sprintf("! Could not forward %s: %v", text, err))
			continue
		}
		sc.addListener(ln)
		go serveForward(ln, dial)
		notices = append(notices, "Forwarding "+text)
	}
	return notices
}

func (sc *sharedClient) addListener(ln net.Listener) {
	sc.mu.Lock()
	defer sc.mu.Unlock()
	if sc.refs == 0 {
		ln.Close()
		return
	}
	sc.listeners = append(sc.listeners, ln)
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
