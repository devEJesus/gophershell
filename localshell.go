package main

import (
	"errors"
	"io"
	"os"
	"os/exec"
	goruntime "runtime"
	"sync"

	gopty "github.com/aymanbagabas/go-pty"
)

// localShell is a shell on this computer, attached to a pseudo-terminal
// (a Unix pty on Linux, ConPTY on Windows). It uses the same term:data /
// term:closed events and Write / Resize / Disconnect methods as SSH tabs.
type localShell struct {
	pty       gopty.Pty
	cmd       *gopty.Cmd
	closeOnce sync.Once
}

func (l *localShell) close() {
	l.closeOnce.Do(func() {
		if l.cmd.Process != nil {
			_ = l.cmd.Process.Kill()
		}
		_ = l.pty.Close()
	})
}

func (a *App) getLocal(id string) *localShell {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.locals[id]
}

// StartLocalShell starts the user's shell in a local tab. The frontend picks the
// ID and subscribes to its events first, so no output is missed.
func (a *App) StartLocalShell(id string, cols, rows int) error {
	if id == "" || a.getLocal(id) != nil {
		return errors.New("invalid or duplicate local shell ID")
	}
	p, err := gopty.New()
	if err != nil {
		return err
	}
	if err := p.Resize(cols, rows); err != nil {
		p.Close()
		return err
	}
	name, args := localShellCommand()
	cmd := p.Command(name, args...)
	cmd.Env = append(os.Environ(), "TERM=xterm-256color")
	if home, err := os.UserHomeDir(); err == nil {
		cmd.Dir = home
	}
	if err := cmd.Start(); err != nil {
		p.Close()
		return err
	}

	l := &localShell{pty: p, cmd: cmd}
	a.mu.Lock()
	a.locals[id] = l
	a.mu.Unlock()

	out := &outputBuffer{notify: make(chan struct{}, 1)}
	readersDone := make(chan struct{})
	go func() {
		_, _ = io.Copy(out, p)
		close(readersDone)
	}()
	// With ConPTY the output pipe only ends once the pseudo-console is closed,
	// so close it as soon as the shell exits. All closing goes through l.close:
	// go-pty's Close is not safe to call twice concurrently.
	go func() {
		_ = cmd.Wait()
		l.close() // the only place besides Disconnect that closes the pty
	}()
	go a.forwardOutput(id, func() string { return "exit" }, out, readersDone)
	return nil
}

// localShellCommand picks the shell: PowerShell 7, then Windows PowerShell, then
// cmd on Windows; $SHELL as a login shell elsewhere.
func localShellCommand() (string, []string) {
	if goruntime.GOOS == "windows" {
		for _, name := range []string{"pwsh.exe", "powershell.exe"} {
			if p, err := exec.LookPath(name); err == nil {
				return p, []string{"-NoLogo"}
			}
		}
		return "cmd.exe", nil
	}
	if sh := os.Getenv("SHELL"); sh != "" {
		return sh, []string{"-l"}
	}
	return "/bin/sh", nil
}
