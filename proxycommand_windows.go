//go:build windows

package main

import (
	"os"
	"os/exec"
	"syscall"
)

// shellCommand runs cmdline with cmd.exe, passed as it is (Go's argument
// quoting would break quotes inside it) and without a console window.
func shellCommand(cmdline string) *exec.Cmd {
	cmd := exec.Command(os.Getenv("COMSPEC"))
	if cmd.Path == "" || cmd.Path == "." {
		cmd = exec.Command("cmd.exe")
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CmdLine:       `"` + cmd.Path + `" /C "` + cmdline + `"`,
		HideWindow:    true,
		CreationFlags: 0x08000000, // CREATE_NO_WINDOW
	}
	return cmd
}
