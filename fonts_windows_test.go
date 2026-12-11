//go:build windows

package main

import "testing"

func TestCleanWindowsFontName(t *testing.T) {
	for in, want := range map[string]string{
		"Consolas (TrueType)":                 "Consolas",
		"Consolas Bold Italic (TrueType)":     "Consolas",
		"JetBrains Mono ExtraBold (OpenType)": "JetBrains Mono",
		"Courier 10,12,15":                    "Courier 10,12,15",
	} {
		if got := cleanWindowsFontName(in); got != want {
			t.Errorf("%q: got %q, want %q", in, got, want)
		}
	}
}
