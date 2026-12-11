package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const latestReleaseURL = "https://api.github.com/repos/devEJesus/gophershell/releases/latest"

// UpdateInfo tells the UI whether a newer release exists on GitHub.
type UpdateInfo struct {
	Available bool   `json:"available"`
	Latest    string `json:"latest"` // tag of the newest release, e.g. "v0.4.0"
	URL       string `json:"url"`    // its release page
}

// CheckUpdate looks up the newest GitHub release. Local "dev" builds never
// report an update. It only reads public release data; nothing is sent.
func (a *App) CheckUpdate() (UpdateInfo, error) {
	if version == "dev" {
		return UpdateInfo{}, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, latestReleaseURL, nil)
	if err != nil {
		return UpdateInfo{}, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "gophershell/"+version)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return UpdateInfo{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return UpdateInfo{}, fmt.Errorf("GitHub answered %s", resp.Status)
	}
	var rel struct {
		TagName string `json:"tag_name"`
		HTMLURL string `json:"html_url"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&rel); err != nil {
		return UpdateInfo{}, err
	}
	return UpdateInfo{
		Available: newerVersion(rel.TagName, version),
		Latest:    rel.TagName,
		URL:       rel.HTMLURL,
	}, nil
}

// newerVersion reports whether tag a ("v1.2.3") is a later release than b.
// Anything that does not parse as vMAJOR.MINOR.PATCH is never newer.
func newerVersion(a, b string) bool {
	va, okA := parseVersion(a)
	vb, okB := parseVersion(b)
	if !okA || !okB {
		return false
	}
	for i := range va {
		if va[i] != vb[i] {
			return va[i] > vb[i]
		}
	}
	return false
}

func parseVersion(s string) ([3]int, bool) {
	var v [3]int
	parts := strings.Split(strings.TrimPrefix(strings.TrimSpace(s), "v"), ".")
	if len(parts) != 3 {
		return v, false
	}
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return v, false
		}
		v[i] = n
	}
	return v, true
}
