//go:build !windows

package main

import (
	"os/exec"
	"strings"
)

// systemFonts asks fontconfig for each font's main family name.
func systemFonts() []string {
	out, err := exec.Command("fc-list", "--format", "%{family[0]}\n").Output()
	if err != nil {
		return nil
	}
	return strings.Split(string(out), "\n")
}
