//go:build !windows

package main

import (
	"errors"
	"net"
	"os"
)

func dialAgent() (net.Conn, error) {
	sock := os.Getenv("SSH_AUTH_SOCK")
	if sock == "" {
		return nil, errors.New("SSH_AUTH_SOCK is not set; no ssh-agent available")
	}
	return net.Dial("unix", sock)
}

func agentAvailable() bool {
	return os.Getenv("SSH_AUTH_SOCK") != ""
}
