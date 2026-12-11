//go:build windows

package main

import (
	"regexp"
	"strings"

	"golang.org/x/sys/windows/registry"
)

// fontSuffix matches what the Fonts registry values add to a family name:
// " (TrueType)", " (OpenType)" and style words such as " Bold Italic".
var fontSuffix = regexp.MustCompile(`(?i)\s*\((TrueType|OpenType|VGA res)\)$|(\s+(Regular|Bold|Italic|Oblique|Light|Medium|Semibold|SemiBold|ExtraBold|ExtraLight|Thin|Black|Heavy|Book|Retina|Condensed))+$`)

// systemFonts reads the fonts installed for all users and for this user.
func systemFonts() []string {
	var names []string
	for _, root := range []registry.Key{registry.LOCAL_MACHINE, registry.CURRENT_USER} {
		k, err := registry.OpenKey(root, `SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts`, registry.QUERY_VALUE)
		if err != nil {
			continue
		}
		values, _ := k.ReadValueNames(-1)
		k.Close()
		for _, v := range values {
			// "Cascadia Code & Cascadia Code PL (TrueType)" lists two families.
			for _, part := range strings.Split(v, " & ") {
				names = append(names, cleanWindowsFontName(part))
			}
		}
	}
	return names
}

func cleanWindowsFontName(name string) string {
	for {
		trimmed := fontSuffix.ReplaceAllString(name, "")
		if trimmed == name {
			return strings.TrimSpace(name)
		}
		name = trimmed
	}
}
