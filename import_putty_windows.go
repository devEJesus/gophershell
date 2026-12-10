//go:build windows

package main

import (
	"errors"

	"golang.org/x/sys/windows/registry"
)

const puttySessionsKey = `Software\SimonTatham\PuTTY\Sessions`

// scanPuTTY reads PuTTY's saved sessions from HKEY_CURRENT_USER.
func scanPuTTY(env importEnv) ([]ImportCandidate, ImportSource, bool) {
	src := ImportSource{Name: "PuTTY", Path: `HKCU\` + puttySessionsKey}
	root, err := registry.OpenKey(registry.CURRENT_USER, puttySessionsKey, registry.ENUMERATE_SUB_KEYS)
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
		var v puttyValues
		v.HostName, _, _ = k.GetStringValue("HostName")
		v.UserName, _, _ = k.GetStringValue("UserName")
		v.Protocol, _, _ = k.GetStringValue("Protocol")
		v.PublicKeyFile, _, _ = k.GetStringValue("PublicKeyFile")
		if port, _, err := k.GetIntegerValue("PortNumber"); err == nil {
			v.PortNumber = int(port)
		}
		k.Close()
		if c, ok := puttyCandidate(name, v, env); ok {
			cands = append(cands, c)
		}
	}
	return cands, src, true
}
