//go:build !windows

package main

// scanPuTTY reports nothing outside Windows: PuTTY's sessions live in the Windows registry.
func scanPuTTY(env importEnv) ([]ImportCandidate, ImportSource, bool) {
	return nil, ImportSource{}, false
}
