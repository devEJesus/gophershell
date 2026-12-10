//go:build windows

package main

import (
	"fmt"
	"net"
	"os"
	"strings"
	"time"

	"github.com/Microsoft/go-winio"
)

// openSSHAgentPipe is where the Windows OpenSSH agent service listens.
const openSSHAgentPipe = `\\.\pipe\openssh-ssh-agent`

func dialAgent() (net.Conn, error) {
	path := os.Getenv("SSH_AUTH_SOCK")
	if path == "" {
		path = openSSHAgentPipe
	}
	if strings.HasPrefix(path, `\\.\pipe\`) {
		timeout := 2 * time.Second
		c, err := winio.DialPipe(path, &timeout)
		if err != nil {
			return nil, fmt.Errorf("ssh-agent pipe %s: %w (is the OpenSSH Authentication Agent service running?)", path, err)
		}
		return c, nil
	}
	return net.Dial("unix", path)
}

func agentAvailable() bool {
	c, err := dialAgent()
	if err != nil {
		return false
	}
	c.Close()
	return true
}
