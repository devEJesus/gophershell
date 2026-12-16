//go:build !windows

package main

import "os/exec"

func shellCommand(cmdline string) *exec.Cmd {
	return exec.Command("/bin/sh", "-c", cmdline)
}
