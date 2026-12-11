package main

import (
	"sort"
	"strings"
)

// ListFonts returns the font families installed on this computer, sorted and
// without duplicates. It does not know which are monospace; the settings page
// measures that in the webview, where the fonts are actually drawn.
func (a *App) ListFonts() []string {
	seen := map[string]bool{}
	var out []string
	for _, name := range systemFonts() {
		name = strings.TrimSpace(name)
		key := strings.ToLower(name)
		if name == "" || seen[key] || strings.HasPrefix(name, ".") {
			continue
		}
		seen[key] = true
		out = append(out, name)
	}
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i]) < strings.ToLower(out[j]) })
	return out
}
