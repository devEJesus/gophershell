//go:build !windows

package main

import "os/exec"

// runsWhenOpened are file types the desktop may start instead of opening in
// an editor.
var runsWhenOpened = map[string]bool{".desktop": true, ".appimage": true, ".run": true, ".jar": true}

func systemOpen(file string) error {
	cmd := exec.Command("xdg-open", file)
	if err := cmd.Start(); err != nil {
		return err
	}
	go cmd.Wait()
	return nil
}
