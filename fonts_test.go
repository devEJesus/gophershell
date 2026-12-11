package main

import (
	"os/exec"
	goruntime "runtime"
	"strings"
	"testing"
)

func TestListFonts(t *testing.T) {
	if goruntime.GOOS != "windows" {
		if _, err := exec.LookPath("fc-list"); err != nil {
			t.Skip("no fontconfig")
		}
	}
	list := (&App{}).ListFonts()
	if len(list) == 0 {
		t.Skip("no fonts installed")
	}
	seen := map[string]bool{}
	for i, name := range list {
		key := strings.ToLower(name)
		if name == "" || seen[key] {
			t.Errorf("empty or repeated name %q", name)
		}
		seen[key] = true
		if i > 0 && strings.ToLower(list[i-1]) > key {
			t.Errorf("not sorted at %q", name)
		}
	}
}
