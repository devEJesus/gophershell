package main

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"testing"
)

func TestNewerVersion(t *testing.T) {
	cases := []struct {
		a, b string
		want bool
	}{
		{"v0.3.2", "v0.3.1", true},
		{"v0.4.0", "v0.3.9", true},
		{"v1.0.0", "v0.10.0", true},
		{"v0.10.0", "v0.9.0", true},
		{"v0.3.1", "v0.3.1", false},
		{"v0.3.0", "v0.3.1", false},
		{"v0.4.0-rc1", "v0.3.1", false},
		{"v0.4.0", "dev", false},
		{"", "v0.3.1", false},
	}
	for _, c := range cases {
		if got := newerVersion(c.a, c.b); got != c.want {
			t.Errorf("newerVersion(%q, %q) = %v, want %v", c.a, c.b, got, c.want)
		}
	}
}

// fakeRelease serves a GitHub-like "latest release" with one archive for this
// platform holding bin, and a SHA256SUMS that matches archive unless badSum.
func fakeRelease(t *testing.T, tag string, bin []byte, badSum bool) {
	t.Helper()
	name := archiveName(tag)
	var archive bytes.Buffer
	if strings.HasSuffix(name, ".zip") {
		zw := zip.NewWriter(&archive)
		w, _ := zw.Create(binaryName())
		w.Write(bin)
		zw.Close()
	} else {
		gz := gzip.NewWriter(&archive)
		tw := tar.NewWriter(gz)
		dir := strings.TrimSuffix(name, ".tar.gz")
		tw.WriteHeader(&tar.Header{Name: dir + "/install.sh", Mode: 0o755, Size: 2, Typeflag: tar.TypeReg})
		tw.Write([]byte("#!"))
		tw.WriteHeader(&tar.Header{Name: dir + "/" + binaryName(), Mode: 0o755, Size: int64(len(bin)), Typeflag: tar.TypeReg})
		tw.Write(bin)
		tw.Close()
		gz.Close()
	}
	sum := sha256.Sum256(archive.Bytes())
	if badSum {
		sum[0] ^= 0xff
	}
	sums := fmt.Sprintf("%s  %s\n%s  other.zip\n", hex.EncodeToString(sum[:]), name, strings.Repeat("0", 64))

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/latest":
			fmt.Fprintf(w, `{"tag_name":%q,"html_url":"https://example.com/r","assets":[
				{"name":%q,"browser_download_url":"%s/archive"},
				{"name":"SHA256SUMS","browser_download_url":"%s/sums"}]}`, tag, name, srv.URL, srv.URL)
		case "/archive":
			w.Write(archive.Bytes())
		case "/sums":
			io.WriteString(w, sums)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	oldURL, oldVersion := latestReleaseURL, version
	latestReleaseURL, version = srv.URL+"/latest", "v0.4.0"
	t.Cleanup(func() { latestReleaseURL, version = oldURL, oldVersion })
}

func TestInstallUpdate(t *testing.T) {
	fakeRelease(t, "v0.5.0", []byte("new binary"), false)
	exe := filepath.Join(t.TempDir(), binaryName())
	if err := os.WriteFile(exe, []byte("old binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	a := NewApp()
	var progress []int
	a.emit = func(event string, data ...interface{}) {
		if event == "update:progress" {
			progress = append(progress, data[0].(int))
		}
	}

	tag, err := a.installUpdate(context.Background(), exe)
	if err != nil || tag != "v0.5.0" {
		t.Fatalf("installUpdate = %q, %v", tag, err)
	}
	if got, _ := os.ReadFile(exe); string(got) != "new binary" {
		t.Errorf("binary = %q", got)
	}
	// Windows has no executable bit.
	if fi, _ := os.Stat(exe); goruntime.GOOS != "windows" && fi.Mode().Perm()&0o100 == 0 {
		t.Errorf("binary not executable: %v", fi.Mode())
	}
	if len(progress) == 0 || progress[len(progress)-1] != 100 {
		t.Errorf("progress = %v", progress)
	}
	// Only the binary (and on Windows the moved-aside old one) may remain.
	entries, _ := os.ReadDir(filepath.Dir(exe))
	for _, e := range entries {
		if e.Name() != binaryName() && e.Name() != binaryName()+".old" {
			t.Errorf("left behind %s", e.Name())
		}
	}
}

func TestInstallUpdateRejectsBadChecksum(t *testing.T) {
	fakeRelease(t, "v0.5.0", []byte("evil binary"), true)
	exe := filepath.Join(t.TempDir(), binaryName())
	os.WriteFile(exe, []byte("old binary"), 0o755)

	_, err := NewApp().installUpdate(context.Background(), exe)
	if err == nil || !strings.Contains(err.Error(), "checksum") {
		t.Fatalf("err = %v", err)
	}
	if got, _ := os.ReadFile(exe); string(got) != "old binary" {
		t.Errorf("binary changed to %q", got)
	}
}

func TestInstallUpdateNotNewer(t *testing.T) {
	fakeRelease(t, "v0.4.0", []byte("same"), false)
	if _, err := NewApp().installUpdate(context.Background(), filepath.Join(t.TempDir(), "x")); err == nil {
		t.Fatal("installed a release that is not newer")
	}
}

func TestCheckUpdateCanInstall(t *testing.T) {
	fakeRelease(t, "v0.5.0", []byte("new"), false)
	info, err := NewApp().CheckUpdate()
	if err != nil || !info.Available || info.Latest != "v0.5.0" {
		t.Fatalf("CheckUpdate = %+v, %v", info, err)
	}
	// The test binary's folder is writable, so the archive and checksums decide.
	if !info.CanInstall {
		t.Error("CanInstall = false")
	}
}
