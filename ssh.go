package main

import (
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
	"golang.org/x/crypto/ssh/knownhosts"
)

// errPassphraseRequired tells the frontend to prompt for the key passphrase and retry.
var errPassphraseRequired = errors.New("passphrase required")

// errPasswordRequired tells the frontend to prompt for the password.
var errPasswordRequired = errors.New("password required")

const (
	keepaliveInterval = 30 * time.Second
	keepaliveTimeout  = 15 * time.Second
	// flushInterval lets output accumulate while a command floods the terminal,
	// so the UI gets a few large events instead of thousands of small ones.
	flushInterval = 5 * time.Millisecond
)

// sharedClient is one SSH connection. Several tabs can use it ("Duplicate tab");
// it is closed when the last tab using it closes.
type sharedClient struct {
	*ssh.Client
	done chan struct{} // closed when the last reference is released

	// forwardAgent is set when the server may use the local ssh-agent; each
	// shell then asks for agent forwarding.
	forwardAgent bool

	// name labels the connection in the tunnels window.
	name string
	// x11 is set when the server may open X11 channels to this computer; each
	// shell then asks for X11 forwarding.
	x11 *x11Forward

	mu      sync.Mutex
	refs    int
	tunnels []*tunnel // port forwards; their listeners close with the client
}

func newSharedClient(client *ssh.Client) *sharedClient {
	return &sharedClient{Client: client, done: make(chan struct{}), refs: 1}
}

// acquire adds a reference; it fails once the client has been released for good.
func (sc *sharedClient) acquire() bool {
	sc.mu.Lock()
	defer sc.mu.Unlock()
	if sc.refs == 0 {
		return false
	}
	sc.refs++
	return true
}

func (sc *sharedClient) release() {
	sc.mu.Lock()
	defer sc.mu.Unlock()
	sc.refs--
	if sc.refs == 0 {
		close(sc.done)
		for _, t := range sc.tunnels {
			if t.ln != nil {
				t.ln.Close()
				t.ln = nil
			}
		}
		sc.Client.Close()
	}
}

// conn is one terminal tab: a shell session (and lazily an SFTP client) on a sharedClient.
type conn struct {
	client *sharedClient
	// notices are lines for the terminal about the connection (port forwards),
	// collected once with TakeNotices.
	notices []string

	mu      sync.Mutex
	session *ssh.Session
	stdin   io.WriteCloser
	sftp    *sftp.Client

	// mon is the last reading of the performance page.
	mon monitorState

	closeOnce sync.Once
}

func newConn(client *sharedClient) *conn {
	return &conn{client: client}
}

func (c *conn) close() {
	c.closeOnce.Do(func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.sftp != nil {
			c.sftp.Close()
		}
		if c.session != nil {
			c.session.Close()
		}
		c.client.release()
	})
}

func (a *App) getConn(id string) (*conn, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	c, ok := a.conns[id]
	if !ok {
		return nil, errors.New("connection not found")
	}
	return c, nil
}

func (a *App) closeConn(id string) {
	a.closeLog(id)
	a.mu.Lock()
	if l, ok := a.locals[id]; ok {
		delete(a.locals, id)
		a.mu.Unlock()
		l.close()
		return
	}
	c, ok := a.conns[id]
	delete(a.conns, id)
	a.mu.Unlock()
	if ok {
		c.close()
		a.emit("tunnels:changed")
	}
}

// Connect dials and authenticates. It returns a connection ID; call StartShell next.
// An empty secret means "use the saved one": the keyring entry when the session
// has SavePassword, otherwise errPasswordRequired / errPassphraseRequired.
func (a *App) Connect(s Session, secret string) (string, error) {
	if secret == "" {
		secret = savedSecret(s)
	}
	if s.AuthType == "password" && secret == "" {
		return "", errPasswordRequired
	}
	auth, cleanup, err := authMethods(s, secret, a.askUser(fmt.Sprintf("%s@%s:%d", s.User, s.Host, s.Port)))
	if err != nil {
		return "", err
	}
	defer cleanup()

	hostKeyCallback, err := a.hostKeyCallback()
	if err != nil {
		return "", err
	}

	via, err := a.dialJumpHosts(s, hostKeyCallback)
	if err != nil {
		return "", err
	}
	client, err := dialVia(via, s, auth, hostKeyCallback)
	if err != nil {
		if via != nil {
			via.Close()
		}
		return "", err
	}

	shared := newSharedClient(client)
	shared.name = s.Name
	if shared.name == "" {
		shared.name = fmt.Sprintf("%s@%s", s.User, s.Host)
	}
	go keepalive(shared, keepaliveInterval, keepaliveTimeout)
	c := newConn(shared)
	c.notices = shared.startForwards(s.Forwards)
	if s.ForwardAgent {
		c.notices = append(c.notices, shared.startAgentForwarding()...)
	}
	if s.ForwardX11 {
		c.notices = append(c.notices, shared.startX11()...)
	}
	return a.addConn(c), nil
}

// TakeNotices returns the connection's messages for the terminal (once).
func (a *App) TakeNotices(id string) []string {
	c, err := a.getConn(id)
	if err != nil {
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	n := c.notices
	c.notices = nil
	return n
}

// dialVia opens an SSH connection to s, directly or tunnelled through via.
// A tunnelled client closes via when it ends, so a chain of jump hosts
// closes from the far end back.
func dialVia(via *ssh.Client, s Session, auth []ssh.AuthMethod, hostKeyCallback ssh.HostKeyCallback) (*ssh.Client, error) {
	port := s.Port
	if port == 0 {
		port = 22
	}
	addr := net.JoinHostPort(s.Host, strconv.Itoa(port))
	cfg := &ssh.ClientConfig{
		User:            s.User,
		Auth:            auth,
		HostKeyCallback: hostKeyCallback,
		Timeout:         15 * time.Second,
	}
	if via == nil && s.ProxyCommand != "" {
		return dialProxyCommand(s, addr, cfg)
	}
	if via == nil {
		return ssh.Dial("tcp", addr, cfg)
	}
	nc, err := via.Dial("tcp", addr)
	if err != nil {
		return nil, fmt.Errorf("reach %s through the jump host: %w", addr, err)
	}
	cc, chans, reqs, err := ssh.NewClientConn(nc, addr, cfg)
	if err != nil {
		nc.Close()
		return nil, err
	}
	client := ssh.NewClient(cc, chans, reqs)
	go func() {
		_ = client.Wait()
		via.Close()
	}()
	return client, nil
}

// dialJumpHosts connects through s.JumpHost hop by hop and returns the last
// hop's client, or nil for a direct connection. A hop that matches a saved
// session (same user, host and port) logs in like that session, including its
// saved password; any other hop uses automatic login (agent, default keys).
// A hop that needs a password or passphrase fails with a jumpSecretError; the
// frontend asks for it, hands it over with SetJumpSecret and connects again.
func (a *App) dialJumpHosts(s Session, hostKeyCallback ssh.HostKeyCallback) (*ssh.Client, error) {
	hops, err := parseJumpHosts(s.JumpHost, s.User)
	if err != nil || len(hops) == 0 {
		return nil, err
	}
	saved, _ := a.ListSessions()
	var via *ssh.Client
	for _, hop := range hops {
		hop.AuthType = "auto"
		for _, known := range saved {
			if known.Protocol == "" && sessionKey(known) == sessionKey(hop) {
				hop.ID, hop.AuthType, hop.KeyPath, hop.SavePassword = known.ID, known.AuthType, known.KeyPath, known.SavePassword
				break
			}
		}
		name := fmt.Sprintf("%s@%s:%d", hop.User, hop.Host, hop.Port)
		secret, typed := a.jumpSecret(name)
		if !typed {
			secret = savedSecret(hop)
		}
		auth, cleanup, err := authMethods(hop, secret, a.askUser(name))
		var client *ssh.Client
		if err == nil {
			client, err = dialVia(via, hop, auth, hostKeyCallback)
			cleanup()
		}
		if err != nil {
			if via != nil {
				via.Close()
			}
			return nil, a.jumpHostError(hop, name, secret, err)
		}
		via = client
	}
	return via, nil
}

// jumpSecretError reads "jump host password required: user@host:22" (or
// passphrase, or wrong instead of required). The frontend matches this text,
// so it never mistakes a jump host's prompt for the target's.
func jumpSecretError(kind, state, name string) error {
	return fmt.Errorf("jump host %s %s: %s", kind, state, name)
}

func (a *App) jumpHostError(hop Session, name, secret string, err error) error {
	kind := "password"
	if hop.AuthType == "key" {
		kind = "passphrase"
	}
	state := "required"
	if secret != "" {
		state = "wrong"
	}
	switch {
	case errors.Is(err, errPasswordRequired), errors.Is(err, errPassphraseRequired):
		return jumpSecretError(kind, "required", name)
	case errors.Is(err, errWrongPassphrase):
		a.forgetJumpSecret(name)
		return jumpSecretError(kind, "wrong", name)
	case hop.AuthType != "key" && hop.AuthType != "agent" && strings.Contains(err.Error(), "unable to authenticate"):
		a.forgetJumpSecret(name)
		return jumpSecretError("password", state, name)
	}
	return fmt.Errorf("jump host %s: %w", name, err)
}

// SetJumpSecret keeps a password or passphrase typed for a jump host
// ("user@host:port") in memory until Gophershell quits, so reconnecting and
// other sessions through the same host do not ask again.
func (a *App) SetJumpSecret(name, secret string) {
	a.jumpMu.Lock()
	defer a.jumpMu.Unlock()
	if a.jumpSecrets == nil {
		a.jumpSecrets = map[string]string{}
	}
	a.jumpSecrets[name] = secret
}

func (a *App) jumpSecret(name string) (string, bool) {
	a.jumpMu.Lock()
	defer a.jumpMu.Unlock()
	s, ok := a.jumpSecrets[name]
	return s, ok
}

func (a *App) forgetJumpSecret(name string) {
	a.jumpMu.Lock()
	defer a.jumpMu.Unlock()
	delete(a.jumpSecrets, name)
}

func (a *App) addConn(c *conn) string {
	id := newID()
	a.mu.Lock()
	a.conns[id] = c
	a.mu.Unlock()
	return id
}

// Duplicate opens another tab on an existing connection, so no new login is needed.
// Call StartShell with the returned ID.
func (a *App) Duplicate(id string) (string, error) {
	c, err := a.getConn(id)
	if err != nil {
		return "", err
	}
	if !c.client.acquire() {
		return "", errors.New("connection is closed")
	}
	return a.addConn(newConn(c.client)), nil
}

// keepalive closes the client when the server stops answering, so a dead
// network ends the shell (and fires "term:closed") instead of hanging the tab.
func keepalive(sc *sharedClient, interval, timeout time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-sc.done:
			return
		case <-ticker.C:
		}
		reply := make(chan error, 1)
		go func() {
			_, _, err := sc.SendRequest("keepalive@openssh.com", true, nil)
			reply <- err
		}()
		select {
		case err := <-reply:
			if err != nil {
				sc.Close()
				return
			}
		case <-time.After(timeout):
			sc.Close()
			return
		case <-sc.done:
			return
		}
	}
}

// StartShell opens an interactive PTY shell. Output arrives as base64 chunks on
// the "term:data:<id>" event; "term:closed:<id>" fires when the shell ends.
func (a *App) StartShell(id string, cols, rows int) error {
	c, err := a.getConn(id)
	if err != nil {
		return err
	}

	sess, err := c.client.NewSession()
	if err != nil {
		return err
	}
	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
	}
	if err := sess.RequestPty("xterm-256color", rows, cols, modes); err != nil {
		sess.Close()
		return fmt.Errorf("request pty: %w", err)
	}
	stdin, err := sess.StdinPipe()
	if err != nil {
		sess.Close()
		return err
	}
	stdout, err := sess.StdoutPipe()
	if err != nil {
		sess.Close()
		return err
	}
	stderr, err := sess.StderrPipe()
	if err != nil {
		sess.Close()
		return err
	}
	// A server that does not allow agent forwarding still gets a shell.
	var warning string
	if c.client.forwardAgent && agent.RequestAgentForwarding(sess) != nil {
		warning = "\x1b[33mThe server refused agent forwarding (AllowAgentForwarding).\x1b[0m\r\n"
	}
	if x := c.client.x11; x != nil {
		if err := x.request(sess); err != nil {
			warning += "\x1b[33mX11 forwarding: " + err.Error() + ".\x1b[0m\r\n"
		}
	}
	if err := sess.Shell(); err != nil {
		sess.Close()
		return fmt.Errorf("start shell: %w", err)
	}

	c.mu.Lock()
	c.session = sess
	c.stdin = stdin
	c.mu.Unlock()

	out := newOutputBuffer()
	if warning != "" {
		out.Write([]byte(warning))
	}
	var wg sync.WaitGroup
	wg.Add(2)
	for _, r := range []io.Reader{stdout, stderr} {
		go func(r io.Reader) {
			defer wg.Done()
			_, _ = io.Copy(out, r)
		}(r)
	}
	readersDone := make(chan struct{})
	go func() {
		wg.Wait()
		close(readersDone)
	}()
	go a.forwardOutput(id, func() string { return closeReason(sess.Wait()) }, out, readersDone)
	return nil
}

// closeReason tells a shell that exited (no error, or an exit status) from a
// connection that broke (keepalive gave up, the network or server went away).
func closeReason(err error) string {
	var exit *ssh.ExitError
	if err == nil || errors.As(err, &exit) {
		return "exit"
	}
	return "lost"
}

// Flow control between a shell and the terminal in the page. Without it a flood
// (cat of a big file) piles up in Go, in the events and in xterm.js, several copies
// deep. Output is sent in chunks; the page acknowledges each one once xterm.js has
// parsed it (AckOutput); no more than outputWindow bytes are on their way; and the
// shell's readers wait when outputMaxPending bytes are not yet sent, which makes the
// SSH channel stop the remote program.
const (
	outputChunk      = 64 << 10
	outputWindow     = 512 << 10
	outputMaxPending = 1 << 20
	// outputAckWait is how long to wait for an acknowledgement before sending anyway,
	// so a page that never answers cannot stall a connection for good.
	outputAckWait = 2 * time.Second
)

// outputBuffer collects shell output until forwardOutput sends it to the UI.
type outputBuffer struct {
	mu       sync.Mutex
	cond     *sync.Cond
	buf      []byte
	notify   chan struct{}
	inflight int // bytes sent to the page and not acknowledged yet
	closed   bool
}

func newOutputBuffer() *outputBuffer {
	o := &outputBuffer{notify: make(chan struct{}, 1)}
	o.cond = sync.NewCond(&o.mu)
	return o
}

func (o *outputBuffer) Write(p []byte) (int, error) {
	o.mu.Lock()
	for len(o.buf) >= outputMaxPending && !o.closed {
		o.cond.Wait()
	}
	o.buf = append(o.buf, p...)
	o.mu.Unlock()
	select {
	case o.notify <- struct{}{}:
	default:
	}
	return len(p), nil
}

// take returns up to max bytes of the waiting output.
func (o *outputBuffer) take(max int) []byte {
	o.mu.Lock()
	defer o.mu.Unlock()
	n := min(len(o.buf), max)
	b := make([]byte, n)
	copy(b, o.buf[:n])
	if n == len(o.buf) {
		o.buf = nil // let a big buffer go
	} else {
		o.buf = o.buf[n:]
	}
	o.cond.Broadcast()
	return b
}

func (o *outputBuffer) pending() int {
	o.mu.Lock()
	defer o.mu.Unlock()
	return len(o.buf)
}

// sent notes bytes on their way to the page; ack notes bytes the page has parsed.
func (o *outputBuffer) sent(n int) {
	o.mu.Lock()
	o.inflight += n
	o.mu.Unlock()
}

func (o *outputBuffer) ack(n int) {
	o.mu.Lock()
	o.inflight = max(o.inflight-n, 0)
	o.mu.Unlock()
	o.cond.Broadcast()
}

// waitWindow blocks while the page is too far behind.
func (o *outputBuffer) waitWindow() {
	o.mu.Lock()
	defer o.mu.Unlock()
	expired := false
	timer := time.AfterFunc(outputAckWait, func() {
		o.mu.Lock()
		expired = true
		o.mu.Unlock()
		o.cond.Broadcast()
	})
	defer timer.Stop()
	for o.inflight >= outputWindow && !o.closed && !expired {
		o.cond.Wait()
	}
	if expired {
		o.inflight = 0 // the page is not answering: forget the missing credit
	}
}

// close lets blocked writers go.
func (o *outputBuffer) close() {
	o.mu.Lock()
	o.closed = true
	o.mu.Unlock()
	o.cond.Broadcast()
}

// AckOutput tells the backend the page has parsed n bytes of a tab's output.
func (a *App) AckOutput(id string, n int) {
	a.mu.Lock()
	out := a.outputs[id]
	a.mu.Unlock()
	if out != nil {
		out.ack(n)
	}
}

// forwardOutput sends output as base64 on "term:data:<id>", so multi-byte UTF-8
// split across reads survives. The first chunk goes out at once (fast echo),
// then sends are spaced by flushInterval. Output also goes to the tab's log, if
// it has one. When the shell ends it fires "term:closed:<id>" with the reason:
// "exit" when the shell exited, "lost" when the connection broke. wait runs
// after the output has ended and returns why (for SSH: the session's Wait).
func (a *App) forwardOutput(id string, wait func() string, out *outputBuffer, readersDone <-chan struct{}) {
	event := "term:data:" + id
	a.mu.Lock()
	a.outputs[id] = out
	a.mu.Unlock()
	defer func() {
		out.close()
		a.mu.Lock()
		delete(a.outputs, id)
		a.mu.Unlock()
	}()
	flush := func() {
		for out.pending() > 0 {
			b := out.take(outputChunk)
			out.waitWindow()
			out.sent(len(b))
			a.emit(event, base64.StdEncoding.EncodeToString(b))
			if l := a.getLog(id); l != nil {
				l.write(b)
			}
		}
	}
	for {
		select {
		case <-out.notify:
			flush()
			time.Sleep(flushInterval)
		case <-readersDone:
			flush()
			reason := wait()
			a.closeConn(id)
			a.emit("term:closed:"+id, reason)
			return
		}
	}
}

func (a *App) Write(id string, data string) error {
	if l := a.getLocal(id); l != nil {
		_, err := l.pty.Write([]byte(data))
		return err
	}
	c, err := a.getConn(id)
	if err != nil {
		return err
	}
	c.mu.Lock()
	stdin := c.stdin
	c.mu.Unlock()
	if stdin == nil {
		return errors.New("shell not started")
	}
	_, err = stdin.Write([]byte(data))
	return err
}

func (a *App) Resize(id string, cols, rows int) error {
	if l := a.getLocal(id); l != nil {
		return l.pty.Resize(cols, rows)
	}
	c, err := a.getConn(id)
	if err != nil {
		return err
	}
	c.mu.Lock()
	sess := c.session
	c.mu.Unlock()
	if sess == nil {
		return nil
	}
	return sess.WindowChange(rows, cols)
}

func (a *App) Disconnect(id string) {
	a.closeConn(id)
}

// kiPrompter asks the user a server's keyboard-interactive questions (one-time
// codes, second factors) and returns the answers in order.
type kiPrompter func(user, instruction string, questions []string, echos []bool) ([]string, error)

// errLoginCancelled is returned when the user cancels a login question.
var errLoginCancelled = errors.New("login cancelled")

// authMethods lists the login methods for s. Every type also offers
// keyboard-interactive, so a server that asks for a second factor after a key
// or password (TOTP, Duo) reaches the user through ask. ask may be nil
// (tests): then every question is answered with the secret.
func authMethods(s Session, secret string, ask kiPrompter) ([]ssh.AuthMethod, func(), error) {
	noop := func() {}
	interactive := keyboardInteractive(secret, ask)
	switch s.AuthType {
	case "key":
		path := expandHome(s.KeyPath)
		pemBytes, err := os.ReadFile(path)
		if err != nil {
			return nil, noop, fmt.Errorf("read key: %w", err)
		}
		signer, err := parsePrivateKey(pemBytes, secret)
		if errors.Is(err, errPassphraseRequired) || errors.Is(err, errWrongPassphrase) {
			return nil, noop, err
		}
		if err != nil {
			return nil, noop, fmt.Errorf("load key %s: %w", path, err)
		}
		return []ssh.AuthMethod{ssh.PublicKeys(signer), interactive}, noop, nil

	case "auto":
		return autoAuthMethods(secret, ask, interactive)

	case "agent":
		agentConn, err := dialAgent()
		if err != nil {
			return nil, noop, fmt.Errorf("connect to ssh-agent: %w", err)
		}
		signers := agent.NewClient(agentConn).Signers
		return []ssh.AuthMethod{ssh.PublicKeysCallback(signers), interactive}, func() { agentConn.Close() }, nil

	default:
		return []ssh.AuthMethod{ssh.Password(secret), interactive}, noop, nil
	}
}

// autoAuthMethods tries what plain `ssh` would: the agent, the default keys
// (~/.ssh/id_ed25519, id_ecdsa, id_rsa), then the password if one is given. An
// encrypted key asks for its passphrase only when the server accepts it.
func autoAuthMethods(secret string, ask kiPrompter, interactive ssh.AuthMethod) ([]ssh.AuthMethod, func(), error) {
	var methods []ssh.AuthMethod
	cleanup := func() {}
	var agentSigners func() ([]ssh.Signer, error)
	if agentConn, err := dialAgent(); err == nil {
		agentSigners = agent.NewClient(agentConn).Signers
		cleanup = func() { agentConn.Close() }
	}
	var signers []ssh.Signer
	for _, name := range []string{"id_ed25519", "id_ecdsa", "id_rsa"} {
		file := expandHome("~/.ssh/" + name)
		pemBytes, err := os.ReadFile(file)
		if err != nil {
			continue
		}
		signer, err := ssh.ParsePrivateKey(pemBytes)
		var locked *ssh.PassphraseMissingError
		if errors.As(err, &locked) && ask != nil {
			if pub := publicKeyOf(file, locked); pub != nil {
				signer, err = &lockedSigner{file: file, pem: pemBytes, pub: pub, secret: secret, ask: ask}, nil
			}
		}
		if err == nil {
			signers = append(signers, signer)
		}
	}
	// The SSH library tries only one method of each kind, so the agent's keys
	// and the files have to be offered by the same one.
	if agentSigners != nil || len(signers) > 0 {
		methods = append(methods, ssh.PublicKeysCallback(func() ([]ssh.Signer, error) {
			var all []ssh.Signer
			if agentSigners != nil {
				all, _ = agentSigners()
			}
			return append(all, signers...), nil
		}))
	}
	if secret != "" {
		methods = append(methods, ssh.Password(secret))
	}
	// Nothing to try without asking: let the frontend ask for a password first.
	if len(methods) == 0 {
		return nil, cleanup, errPasswordRequired
	}
	return append(methods, interactive), cleanup, nil
}

func publicKeyOf(file string, locked *ssh.PassphraseMissingError) ssh.PublicKey {
	if locked.PublicKey != nil {
		return locked.PublicKey
	}
	data, err := os.ReadFile(file + ".pub")
	if err != nil {
		return nil
	}
	pub, _, _, _, err := ssh.ParseAuthorizedKey(data)
	if err != nil {
		return nil
	}
	return pub
}

// lockedSigner is an encrypted key that is opened when it first has to sign.
type lockedSigner struct {
	file   string
	pem    []byte
	pub    ssh.PublicKey
	secret string
	ask    kiPrompter
	opened ssh.Signer
}

func (l *lockedSigner) PublicKey() ssh.PublicKey { return l.pub }

func (l *lockedSigner) open() (ssh.Signer, error) {
	if l.opened != nil {
		return l.opened, nil
	}
	if l.secret != "" {
		if s, err := ssh.ParsePrivateKeyWithPassphrase(l.pem, []byte(l.secret)); err == nil {
			l.opened = s
			return s, nil
		}
	}
	answers, err := l.ask("", "Passphrase for "+l.file, []string{"Passphrase"}, []bool{false})
	if err != nil {
		return nil, err
	}
	s, err := ssh.ParsePrivateKeyWithPassphrase(l.pem, []byte(answers[0]))
	if err != nil {
		return nil, errWrongPassphrase
	}
	l.opened = s
	return s, nil
}

func (l *lockedSigner) Sign(rand io.Reader, data []byte) (*ssh.Signature, error) {
	s, err := l.open()
	if err != nil {
		return nil, err
	}
	return s.Sign(rand, data)
}

func (l *lockedSigner) SignWithAlgorithm(rand io.Reader, data []byte, algorithm string) (*ssh.Signature, error) {
	s, err := l.open()
	if err != nil {
		return nil, err
	}
	as, ok := s.(ssh.AlgorithmSigner)
	if !ok {
		return nil, errors.New("this key cannot sign with " + algorithm)
	}
	return as.SignWithAlgorithm(rand, data, algorithm)
}

// keyboardInteractive answers a lone hidden password question with the secret
// (once, so a rejected password is not resent forever) and passes everything
// else to ask. Rounds without questions only carry a message and need no answer.
func keyboardInteractive(secret string, ask kiPrompter) ssh.AuthMethod {
	usedSecret := false
	return ssh.KeyboardInteractive(func(user, instruction string, questions []string, echos []bool) ([]string, error) {
		if len(questions) == 0 {
			return nil, nil
		}
		if secret != "" && !usedSecret && len(questions) == 1 && !echos[0] && strings.Contains(strings.ToLower(questions[0]), "password") {
			usedSecret = true
			return []string{secret}, nil
		}
		if ask == nil {
			answers := make([]string, len(questions))
			for i := range answers {
				answers[i] = secret
			}
			return answers, nil
		}
		return ask(user, instruction, questions, echos)
	})
}

// AuthPrompt is a server's keyboard-interactive round, shown to the user.
type AuthPrompt struct {
	ID          string   `json:"id"`
	Host        string   `json:"host"`
	User        string   `json:"user"`
	Instruction string   `json:"instruction"`
	Questions   []string `json:"questions"`
	Echos       []bool   `json:"echos"` // false: hide the answer (like a password)
}

type authAnswer struct {
	answers []string
	ok      bool
}

// askUser returns a kiPrompter that asks through the "auth:prompt" event and
// waits for AnswerAuthPrompt, like host key confirmation.
func (a *App) askUser(host string) kiPrompter {
	return func(user, instruction string, questions []string, echos []bool) ([]string, error) {
		id := newID()
		ch := make(chan authAnswer, 1)
		a.hostKeyMu.Lock()
		a.pendingAuth[id] = ch
		a.hostKeyMu.Unlock()
		defer func() {
			a.hostKeyMu.Lock()
			delete(a.pendingAuth, id)
			a.hostKeyMu.Unlock()
		}()
		a.emit("auth:prompt", AuthPrompt{ID: id, Host: host, User: user, Instruction: instruction, Questions: questions, Echos: echos})
		select {
		case ans := <-ch:
			if !ans.ok || len(ans.answers) != len(questions) {
				return nil, errLoginCancelled
			}
			return ans.answers, nil
		case <-time.After(3 * time.Minute):
			return nil, errLoginCancelled
		}
	}
}

// AnswerAuthPrompt delivers the user's answers to a pending AuthPrompt; ok is
// false when the user cancelled.
func (a *App) AnswerAuthPrompt(id string, answers []string, ok bool) {
	a.hostKeyMu.Lock()
	ch := a.pendingAuth[id]
	a.hostKeyMu.Unlock()
	if ch != nil {
		select {
		case ch <- authAnswer{answers, ok}:
		default:
		}
	}
}

func expandHome(p string) string {
	if p == "~" || strings.HasPrefix(p, "~/") || strings.HasPrefix(p, `~\`) {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, p[1:])
		}
	}
	return p
}

// hostKeyCallback checks ~/.ssh/known_hosts and Gophershell's own known_hosts.
// Unknown hosts are confirmed by the user and then saved to Gophershell's file.
// Changed keys are always rejected.
func (a *App) hostKeyCallback() (ssh.HostKeyCallback, error) {
	var files []string
	for _, p := range a.extraKnownHosts {
		if _, err := os.Stat(p); err == nil {
			files = append(files, p)
		}
	}
	f, err := os.OpenFile(a.knownHostsPath, os.O_CREATE|os.O_RDONLY, 0o600)
	if err != nil {
		return nil, err
	}
	f.Close()
	files = append(files, a.knownHostsPath)

	check, err := knownhosts.New(files...)
	if err != nil {
		return nil, fmt.Errorf("load known_hosts: %w", err)
	}

	return func(hostname string, remote net.Addr, key ssh.PublicKey) error {
		err := check(hostname, remote, key)
		var keyErr *knownhosts.KeyError
		if !errors.As(err, &keyErr) {
			return err
		}
		if len(keyErr.Want) > 0 {
			a.rememberChangedKey(hostname, key)
			return fmt.Errorf("HOST KEY CHANGED for %s (was %s, now %s). Possible man-in-the-middle attack; connection refused",
				hostname, ssh.FingerprintSHA256(keyErr.Want[0].Key), ssh.FingerprintSHA256(key))
		}
		if !a.confirmHostKey(hostname, key) {
			return errors.New("host key rejected")
		}
		line := knownhosts.Line([]string{knownhosts.Normalize(hostname)}, key)
		kh, err := os.OpenFile(a.knownHostsPath, os.O_APPEND|os.O_WRONLY, 0o600)
		if err != nil {
			return err
		}
		defer kh.Close()
		_, err = kh.WriteString(line + "\n")
		return err
	}, nil
}

type HostKeyPrompt struct {
	ID          string `json:"id"`
	Host        string `json:"host"`
	KeyType     string `json:"keyType"`
	Fingerprint string `json:"fingerprint"`
}

// confirmHostKey asks the frontend via the "hostkey:confirm" event and waits for ConfirmHostKey.
func (a *App) confirmHostKey(host string, key ssh.PublicKey) bool {
	id := newID()
	ch := make(chan bool, 1)
	a.hostKeyMu.Lock()
	a.pendingHostKeys[id] = ch
	a.hostKeyMu.Unlock()
	defer func() {
		a.hostKeyMu.Lock()
		delete(a.pendingHostKeys, id)
		a.hostKeyMu.Unlock()
	}()

	a.emit("hostkey:confirm", HostKeyPrompt{
		ID:          id,
		Host:        host,
		KeyType:     key.Type(),
		Fingerprint: ssh.FingerprintSHA256(key),
	})
	select {
	case ok := <-ch:
		return ok
	case <-time.After(2 * time.Minute):
		return false
	}
}

func (a *App) ConfirmHostKey(id string, accept bool) {
	a.hostKeyMu.Lock()
	ch := a.pendingHostKeys[id]
	a.hostKeyMu.Unlock()
	if ch != nil {
		select {
		case ch <- accept:
		default:
		}
	}
}

// dialProxyCommand opens an SSH connection whose transport is the session's
// ProxyCommand (see commandConn).
func dialProxyCommand(s Session, addr string, cfg *ssh.ClientConfig) (*ssh.Client, error) {
	port := s.Port
	if port == 0 {
		port = 22
	}
	nc, err := dialCommand(expandProxyCommand(s.ProxyCommand, s.Host, port, s.User), addr)
	if err != nil {
		return nil, fmt.Errorf("start the proxy command: %w", err)
	}
	// A command that hangs would block the handshake for good: stop it after a while.
	stop := time.AfterFunc(proxyHandshakeTimeout, func() { nc.Close() })
	cc, chans, reqs, err := ssh.NewClientConn(nc, addr, cfg)
	if !stop.Stop() && err == nil {
		nc.Close()
		return nil, errors.New("the proxy command took too long")
	}
	if err != nil {
		nc.Close()
		return nil, nc.withProxyOutput(err)
	}
	return ssh.NewClient(cc, chans, reqs), nil
}
