//go:build windows

package main

import (
	"errors"

	"golang.org/x/sys/windows/registry"
)

const mstscServersKey = `Software\Microsoft\Terminal Server Client\Servers`

// scanMSTSC reads the computers Remote Desktop Connection has been used with.
// Windows keeps one key per server, with the user name in it.
func scanMSTSC(env importEnv) ([]ImportCandidate, ImportSource, bool) {
	src := ImportSource{Name: "Remote Desktop history", Path: `HKCU\` + mstscServersKey}
	root, err := registry.OpenKey(registry.CURRENT_USER, mstscServersKey, registry.ENUMERATE_SUB_KEYS)
	if errors.Is(err, registry.ErrNotExist) {
		return nil, src, true
	}
	src.Found = true
	if err != nil {
		src.Error = err.Error()
		return nil, src, true
	}
	defer root.Close()

	names, err := root.ReadSubKeyNames(-1)
	if err != nil {
		src.Error = err.Error()
		return nil, src, true
	}
	var cands []ImportCandidate
	for _, name := range names {
		k, err := registry.OpenKey(root, name, registry.QUERY_VALUE)
		if err != nil {
			continue
		}
		account, _, _ := k.GetStringValue("UsernameHint")
		k.Close()
		if c, ok := rdpCandidate("Remote Desktop", "", "", name, account, "", 3389, env); ok {
			cands = append(cands, c)
		}
	}
	return cands, src, true
}
