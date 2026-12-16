package main

import (
	"bytes"
	"context"
	"errors"
	"time"

	"golang.org/x/crypto/ssh"
)

const (
	execTimeout   = 2 * time.Minute
	execOutputMax = 256 << 10 // bytes kept per stream; many servers run at once
)

// ExecResult is what a command printed on a server, collected without a terminal.
type ExecResult struct {
	Stdout    string `json:"stdout"`
	Stderr    string `json:"stderr"`
	Exit      int    `json:"exit"`      // exit status; -1 when the command did not finish
	Error     string `json:"error"`     // why it did not finish, "" when it did
	Truncated bool   `json:"truncated"` // output beyond 256 KB was dropped
	Millis    int64  `json:"millis"`
}

// limitedBuffer keeps the first execOutputMax bytes and counts the rest as dropped.
type limitedBuffer struct {
	bytes.Buffer
	dropped bool
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if room := execOutputMax - b.Len(); room < len(p) {
		b.dropped = true
		b.Buffer.Write(p[:max(room, 0)])
		return len(p), nil // pretend all was written, so the command is not blocked
	}
	return b.Buffer.Write(p)
}

// RunCommand runs a command on a connection's server in a separate SSH session
// (no terminal, nothing typed into the tab) and returns what it printed. It gives
// up after two minutes. A command that ran but failed is a result with a non-zero
// Exit, not an error.
func (a *App) RunCommand(connID, command string) (ExecResult, error) {
	c, err := a.getConn(connID)
	if err != nil {
		return ExecResult{}, err
	}
	if command == "" {
		return ExecResult{}, errors.New("no command given")
	}
	session, err := c.client.NewSession()
	if err != nil {
		return ExecResult{Exit: -1, Error: err.Error()}, nil
	}
	defer session.Close()
	defer trimMemory()
	var stdout, stderr limitedBuffer
	session.Stdout, session.Stderr = &stdout, &stderr

	start := time.Now()
	done := make(chan error, 1)
	go func() { done <- session.Run(command) }()
	ctx, cancel := context.WithTimeout(context.Background(), execTimeout)
	defer cancel()

	res := ExecResult{}
	select {
	case err = <-done:
	case <-ctx.Done():
		session.Close()
		err = ctx.Err()
	}
	res.Stdout, res.Stderr = stdout.String(), stderr.String()
	res.Truncated = stdout.dropped || stderr.dropped
	res.Millis = time.Since(start).Milliseconds()
	var exit *ssh.ExitError
	switch {
	case err == nil:
	case errors.As(err, &exit):
		res.Exit = exit.ExitStatus()
	case errors.Is(err, context.DeadlineExceeded):
		res.Exit, res.Error = -1, "timed out after 2 minutes"
	default:
		res.Exit, res.Error = -1, err.Error()
	}
	return res, nil
}
