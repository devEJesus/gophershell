package main

import (
	"bytes"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"golang.org/x/crypto/ssh"
)

// X11 forwarding (ssh -X). The server sets DISPLAY for the shell and opens an
// "x11" channel to this computer for each program that draws a window; each
// channel is joined to a connection to the local X server.
//
// The server never sees the real X authority cookie. Gophershell makes up a
// fake cookie, gives it to the server, and swaps it for the real one in the
// first packet of each X connection, as OpenSSH does. A program on the server
// that does not know the fake cookie cannot use the forwarding.

const x11AuthProtocol = "MIT-MAGIC-COOKIE-1"

// x11Forward is the X11 forwarding of one SSH connection.
type x11Forward struct {
	network, address string // where the local X server listens
	screen           uint32
	fake             []byte // cookie the server uses
	real             []byte // cookie the local X server wants; nil when there is none
}

// x11Request is the payload of an "x11-req" session request.
type x11Request struct {
	SingleConnection bool
	AuthProtocol     string
	AuthCookie       string // hex
	ScreenNumber     uint32
}

// parseDisplay turns a DISPLAY value into the address of the X server, the
// display number and the screen number.
func parseDisplay(display string) (network, address string, number int, screen uint32, err error) {
	bad := fmt.Errorf("cannot read the display %q", display)
	i := strings.LastIndex(display, ":")
	if i < 0 {
		return "", "", 0, 0, bad
	}
	host, rest := display[:i], display[i+1:]
	numText, screenText, _ := strings.Cut(rest, ".")
	number, err = strconv.Atoi(numText)
	if err != nil || number < 0 || number > 65535 {
		return "", "", 0, 0, bad
	}
	if screenText != "" {
		n, err := strconv.Atoi(screenText)
		if err != nil || n < 0 {
			return "", "", 0, 0, bad
		}
		screen = uint32(n)
	}
	if host == "" || host == "unix" || strings.HasPrefix(host, "/") {
		return "unix", fmt.Sprintf("/tmp/.X11-unix/X%d", number), number, screen, nil
	}
	return "tcp", net.JoinHostPort(strings.Trim(host, "[]"), strconv.Itoa(6000+number)), number, screen, nil
}

// dial connects to the local X server. A Unix display tries the socket file,
// then the abstract socket some servers (Xwayland) listen on as well.
func (x *x11Forward) dial() (net.Conn, error) {
	c, err := net.Dial(x.network, x.address)
	if err != nil && x.network == "unix" {
		if c2, err2 := net.Dial("unix", "@"+x.address); err2 == nil {
			return c2, nil
		}
	}
	return c, err
}

// xauthPath is the X authority file: $XAUTHORITY, or ~/.Xauthority.
func xauthPath() string {
	if p := os.Getenv("XAUTHORITY"); p != "" {
		return p
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".Xauthority")
}

// Address families in the X authority file.
const (
	xauthFamilyLocal = 256
	xauthFamilyWild  = 65535
)

// readXauthCookie returns the MIT-MAGIC-COOKIE-1 for display number from an
// X authority file, or nil. An entry for this computer's name wins over a
// wildcard, and either wins over an entry made for another host name.
func readXauthCookie(path, hostname string, number int) []byte {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var exact, wild, other []byte
	for len(data) > 0 {
		var fields [4][]byte
		family, rest, ok := readUint16(data)
		if !ok {
			break
		}
		data = rest
		for i := range fields {
			n, rest, ok := readUint16(data)
			if !ok || int(n) > len(rest) {
				return pick(exact, wild, other)
			}
			fields[i], data = rest[:n], rest[n:]
		}
		address, num, name, cookie := fields[0], fields[1], fields[2], fields[3]
		if string(num) != strconv.Itoa(number) || string(name) != x11AuthProtocol {
			continue
		}
		switch {
		case family == xauthFamilyLocal && string(address) == hostname:
			if exact == nil {
				exact = cookie
			}
		case family == xauthFamilyWild:
			if wild == nil {
				wild = cookie
			}
		case family == xauthFamilyLocal:
			if other == nil {
				other = cookie
			}
		}
	}
	return pick(exact, wild, other)
}

func pick(list ...[]byte) []byte {
	for _, c := range list {
		if c != nil {
			return append([]byte(nil), c...)
		}
	}
	return nil
}

func readUint16(b []byte) (uint16, []byte, bool) {
	if len(b) < 2 {
		return 0, nil, false
	}
	return binary.BigEndian.Uint16(b), b[2:], true
}

// newX11Forward prepares X11 forwarding for a connection, or says why it
// cannot work. warning is set when it will work only if the X server does not
// ask for a cookie.
func newX11Forward() (x *x11Forward, warning string, err error) {
	if runtime.GOOS != "linux" {
		return nil, "", errors.New("X11 forwarding works on Linux only")
	}
	display := os.Getenv("DISPLAY")
	if display == "" {
		return nil, "", errors.New("DISPLAY is not set, so there is no X server to use (on Wayland, start XWayland)")
	}
	x = &x11Forward{}
	var number int
	x.network, x.address, number, x.screen, err = parseDisplay(display)
	if err != nil {
		return nil, "", err
	}
	probe, err := x.dial()
	if err != nil {
		return nil, "", fmt.Errorf("cannot reach the X server %s: %w", display, err)
	}
	probe.Close()

	x.fake = make([]byte, 16)
	if _, err := rand.Read(x.fake); err != nil {
		return nil, "", err
	}
	hostname, _ := os.Hostname()
	x.real = readXauthCookie(xauthPath(), hostname, number)
	if x.real == nil {
		warning = "no X authority cookie found, so windows open only if the X server allows local programs (xhost)"
	}
	return x, warning, nil
}

// startX11 turns on X11 forwarding for the connection and returns notices for
// the terminal. Each shell then asks the server for it.
func (sc *sharedClient) startX11() []string {
	x, warning, err := newX11Forward()
	if err != nil {
		return []string{"! X11 forwarding is off: " + err.Error()}
	}
	chans := sc.HandleChannelOpen("x11")
	if chans == nil {
		return nil // already set up for this client
	}
	sc.x11 = x
	go func() {
		for nch := range chans {
			go x.serveChannel(nch)
		}
	}()
	notices := []string{"X11 forwarding: windows of programs you start here open on " + os.Getenv("DISPLAY") + "."}
	if warning != "" {
		notices = append(notices, "! X11: "+warning+".")
	}
	return notices
}

// request asks the server to forward X11 for a shell session.
func (x *x11Forward) request(sess *ssh.Session) error {
	ok, err := sess.SendRequest("x11-req", true, ssh.Marshal(x11Request{
		AuthProtocol: x11AuthProtocol,
		AuthCookie:   hex.EncodeToString(x.fake),
		ScreenNumber: x.screen,
	}))
	if err != nil {
		return err
	}
	if !ok {
		return errors.New("the server refused X11 forwarding (X11Forwarding in sshd_config, and xauth must be installed)")
	}
	return nil
}

// serveChannel joins an x11 channel from the server to a new connection to the
// local X server.
func (x *x11Forward) serveChannel(nch ssh.NewChannel) {
	local, err := x.dial()
	if err != nil {
		nch.Reject(ssh.ConnectionFailed, err.Error())
		return
	}
	ch, reqs, err := nch.Accept()
	if err != nil {
		local.Close()
		return
	}
	go ssh.DiscardRequests(reqs)
	go func() {
		if err := rewriteX11Setup(local, ch, x.fake, x.real); err == nil {
			io.Copy(local, ch)
		}
		local.Close()
		ch.Close()
	}()
	io.Copy(ch, local)
	ch.Close()
	local.Close()
}

// rewriteX11Setup copies the first packet of an X connection from src to dst.
// The packet must carry the fake cookie; the real one replaces it. With no
// real cookie the packet goes through as it is. A wrong cookie is an error and
// nothing is written.
func rewriteX11Setup(dst io.Writer, src io.Reader, fake, real []byte) error {
	// Fixed part: byte order, pad, version (2+2), name length, data length, pad.
	head := make([]byte, 12)
	if _, err := io.ReadFull(src, head); err != nil {
		return err
	}
	var order binary.ByteOrder
	switch head[0] {
	case 'l':
		order = binary.LittleEndian
	case 'B':
		order = binary.BigEndian
	default:
		return errors.New("not an X11 connection")
	}
	nameLen, dataLen := int(order.Uint16(head[6:])), int(order.Uint16(head[8:]))
	pad := func(n int) int { return (n + 3) &^ 3 }
	body := make([]byte, pad(nameLen)+pad(dataLen))
	if _, err := io.ReadFull(src, body); err != nil {
		return err
	}
	name := body[:nameLen]
	data := body[pad(nameLen) : pad(nameLen)+dataLen]
	if string(name) != x11AuthProtocol || !bytes.Equal(data, fake) {
		return errors.New("X11 connection refused: wrong authentication")
	}
	if len(real) == len(fake) {
		copy(data, real)
	}
	_, err := dst.Write(append(head, body...))
	return err
}
