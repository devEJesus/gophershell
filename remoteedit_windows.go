//go:build windows

package main

import "os/exec"

// runsWhenOpened are file types Windows runs instead of opening in an editor
// when they are opened with their default app.
var runsWhenOpened = map[string]bool{
	".bat": true, ".cmd": true, ".com": true, ".exe": true, ".scr": true, ".pif": true, ".cpl": true,
	".vbs": true, ".vbe": true, ".js": true, ".jse": true, ".wsf": true, ".wsh": true, ".hta": true,
	".msi": true, ".msc": true, ".lnk": true, ".url": true, ".reg": true, ".jar": true, ".ps1": true,
	".application": true, ".appref-ms": true, ".settingcontent-ms": true,
}

func systemOpen(file string) error {
	cmd := exec.Command("rundll32", "url.dll,FileProtocolHandler", file)
	if err := cmd.Start(); err != nil {
		return err
	}
	go cmd.Wait()
	return nil
}
