//go:build !windows

package main

// scanMSTSC reports nothing outside Windows: the history lives in the registry.
func scanMSTSC(env importEnv) ([]ImportCandidate, ImportSource, bool) {
	return nil, ImportSource{}, false
}
