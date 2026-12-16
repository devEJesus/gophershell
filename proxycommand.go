package main

import (
	"errors"
	"io"
	"net"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
)

// proxyHandshakeTimeout is how long a ProxyCommand connection may take to finish
// the SSH handshake before the command is stopped.
const proxyHandshakeTimeout = 30 * time.Second

// expandProxyCommand fills in %h (host), %p (port), %r (user) and %% like
// OpenSSH. Other % sequences stay as they are.
func expandProxyCommand(cmdline, host string, port int, user string) string {
	var b strings.Builder
	for i := 0; i < len(cmdline); i++ {
		if cmdline[i] != '%' || i+1 == len(cmdline) {
			b.WriteByte(cmdline[i])
			continue
		}
		switch cmdline[i+1] {
		case 'h':
			b.WriteString(host)
		case 'p':
			b.WriteString(strconv.Itoa(port))
		case 'r':
			b.WriteString(user)
		case '%':
			b.WriteByte('%')
		default:
			b.WriteByte('%')
			b.WriteByte(cmdline[i+1])
		}
		i++
	}
	return b.String()
}

// tailBuffer keeps the last bytes written to it: the end of a command's stderr.
type tailBuffer struct {
	mu  sync.Mutex
	buf []byte
}

const tailMax = 2048

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.buf = append(t.buf, p...)
	if len(t.buf) > tailMax {
		t.buf = t.buf[len(t.buf)-tailMax:]
	}
	return len(p), nil
}

func (t *tailBuffer) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return strings.TrimSpace(string(t.buf))
}

// commandConn is a net.Conn made of a running command's stdin and stdout, the
// way OpenSSH uses a ProxyCommand. Closing it stops the command.
type commandConn struct {
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	stdout io.ReadCloser
	stderr *tailBuffer
	addr   string

	once sync.Once
}

// dialCommand starts cmdline in the system shell and returns a connection to it.
func dialCommand(cmdline, addr string) (*commandConn, error) {
	cmd := shellCommand(cmdline)
	stderr := &tailBuffer{}
	cmd.Stderr = stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return &commandConn{cmd: cmd, stdin: stdin, stdout: stdout, stderr: stderr, addr: addr}, nil
}

func (c *commandConn) Read(p []byte) (int, error)  { return c.stdout.Read(p) }
func (c *commandConn) Write(p []byte) (int, error) { return c.stdin.Write(p) }

func (c *commandConn) Close() error {
	c.once.Do(func() {
		c.stdin.Close()
		if c.cmd.Process != nil {
			c.cmd.Process.Kill()
		}
		go c.cmd.Wait() // reap it; Wait also closes the pipes
	})
	return nil
}

type proxyAddr string

func (a proxyAddr) Network() string { return "proxycommand" }
func (a proxyAddr) String() string  { return string(a) }

func (c *commandConn) LocalAddr() net.Addr                { return proxyAddr("proxycommand") }
func (c *commandConn) RemoteAddr() net.Addr               { return proxyAddr(c.addr) }
func (c *commandConn) SetDeadline(t time.Time) error      { return nil }
func (c *commandConn) SetReadDeadline(t time.Time) error  { return nil }
func (c *commandConn) SetWriteDeadline(t time.Time) error { return nil }

// withProxyOutput adds the end of the command's stderr to an error, so
// "command not found" reaches the user instead of just "EOF".
func (c *commandConn) withProxyOutput(err error) error {
	if out := c.stderr.String(); out != "" {
		return errors.New(err.Error() + " (proxy command said: " + out + ")")
	}
	return err
}
