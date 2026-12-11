package main

import (
	"archive/tar"
	"archive/zip"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	goruntime "runtime"
	"strconv"
	"strings"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// latestReleaseURL is a variable so tests can point it at a local server.
var latestReleaseURL = "https://api.github.com/repos/devEJesus/gophershell/releases/latest"

// checksumsAsset lists the SHA-256 of every release archive (see release.yml).
const checksumsAsset = "SHA256SUMS"

// maxDownload caps a release archive; the real ones are about 12 MB.
const maxDownload = 200 << 20

// UpdateInfo tells the UI whether a newer release exists on GitHub.
type UpdateInfo struct {
	Available bool   `json:"available"`
	Latest    string `json:"latest"` // tag of the newest release, e.g. "v0.4.0"
	URL       string `json:"url"`    // its release page
	// CanInstall means InstallUpdate can replace this binary in place: the release
	// has an archive and checksums for this platform and the binary's folder is
	// writable. Otherwise the UI only links to the release page.
	CanInstall bool `json:"canInstall"`
}

type release struct {
	TagName string `json:"tag_name"`
	HTMLURL string `json:"html_url"`
	Assets  []struct {
		Name string `json:"name"`
		URL  string `json:"browser_download_url"`
	} `json:"assets"`
}

func (r release) assetURL(name string) string {
	for _, a := range r.Assets {
		if a.Name == name {
			return a.URL
		}
	}
	return ""
}

// archiveName is the release archive for this platform, as release.yml names it.
func archiveName(tag string) string {
	ext := "tar.gz"
	if goruntime.GOOS == "windows" {
		ext = "zip"
	}
	return fmt.Sprintf("gophershell-%s-%s-%s.%s", tag, goruntime.GOOS, goruntime.GOARCH, ext)
}

// binaryName is the executable's name inside the release archive.
func binaryName() string {
	if goruntime.GOOS == "windows" {
		return "gophershell.exe"
	}
	return "gophershell"
}

// CheckUpdate looks up the newest GitHub release. Local "dev" builds never
// report an update. It only reads public release data; nothing is sent.
func (a *App) CheckUpdate() (UpdateInfo, error) {
	if version == "dev" {
		return UpdateInfo{}, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	rel, err := fetchLatestRelease(ctx)
	if err != nil {
		return UpdateInfo{}, err
	}
	info := UpdateInfo{
		Available: newerVersion(rel.TagName, version),
		Latest:    rel.TagName,
		URL:       rel.HTMLURL,
	}
	if info.Available && rel.assetURL(archiveName(rel.TagName)) != "" && rel.assetURL(checksumsAsset) != "" {
		if exe, err := currentExecutable(); err == nil && dirWritable(filepath.Dir(exe)) {
			info.CanInstall = true
		}
	}
	return info, nil
}

// InstallUpdate downloads the newest release, checks it against the release's
// SHA256SUMS and replaces the running binary. The new version runs after
// RestartApp (or the next start). Progress goes out as "update:progress" events
// with the percentage downloaded.
func (a *App) InstallUpdate() (string, error) {
	if version == "dev" {
		return "", errors.New("development builds do not update themselves")
	}
	exe, err := currentExecutable()
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	return a.installUpdate(ctx, exe)
}

func (a *App) installUpdate(ctx context.Context, exe string) (string, error) {
	rel, err := fetchLatestRelease(ctx)
	if err != nil {
		return "", err
	}
	if !newerVersion(rel.TagName, version) {
		return "", fmt.Errorf("%s is already the newest version", version)
	}
	name := archiveName(rel.TagName)
	archiveURL, sumsURL := rel.assetURL(name), rel.assetURL(checksumsAsset)
	if archiveURL == "" || sumsURL == "" {
		return "", fmt.Errorf("release %s has no %s with checksums", rel.TagName, name)
	}

	sums, err := download(ctx, sumsURL, nil)
	if err != nil {
		return "", fmt.Errorf("download checksums: %w", err)
	}
	want, ok := parseChecksums(sums)[name]
	if !ok {
		return "", fmt.Errorf("%s does not list %s", checksumsAsset, name)
	}
	archive, err := download(ctx, archiveURL, func(pct int) { a.emit("update:progress", pct) })
	if err != nil {
		return "", fmt.Errorf("download %s: %w", name, err)
	}
	got := sha256.Sum256(archive)
	if hex.EncodeToString(got[:]) != want {
		return "", fmt.Errorf("%s does not match its checksum; nothing was changed", name)
	}

	var bin []byte
	if strings.HasSuffix(name, ".zip") {
		bin, err = extractFromZip(archive, binaryName())
	} else {
		bin, err = extractFromTarGz(archive, binaryName())
	}
	if err != nil {
		return "", err
	}
	if err := replaceExecutable(exe, bin); err != nil {
		return "", fmt.Errorf("replace %s: %w", exe, err)
	}
	return rel.TagName, nil
}

// RestartApp starts the (updated) binary again and quits this instance. Open
// connections close as on a normal quit.
func (a *App) RestartApp() error {
	exe, err := currentExecutable()
	if err != nil {
		return err
	}
	cmd := exec.Command(exe, os.Args[1:]...)
	if err := cmd.Start(); err != nil {
		return err
	}
	_ = cmd.Process.Release()
	runtime.Quit(a.ctx)
	return nil
}

func fetchLatestRelease(ctx context.Context) (release, error) {
	var rel release
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, latestReleaseURL, nil)
	if err != nil {
		return rel, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "gophershell/"+version)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return rel, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return rel, fmt.Errorf("GitHub answered %s", resp.Status)
	}
	return rel, json.NewDecoder(resp.Body).Decode(&rel)
}

// download fetches url into memory. progress, if set, gets the percentage done
// whenever it changes (only when the server sends a Content-Length).
func download(ctx context.Context, url string, progress func(int)) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "gophershell/"+version)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("server answered %s", resp.Status)
	}
	if resp.ContentLength > maxDownload {
		return nil, fmt.Errorf("file too large (%d bytes)", resp.ContentLength)
	}
	var buf bytes.Buffer
	chunk := make([]byte, 64<<10)
	last := -1
	for {
		n, err := resp.Body.Read(chunk)
		buf.Write(chunk[:n])
		if buf.Len() > maxDownload {
			return nil, errors.New("file too large")
		}
		if progress != nil && resp.ContentLength > 0 {
			if pct := int(int64(buf.Len()) * 100 / resp.ContentLength); pct != last {
				last = pct
				progress(pct)
			}
		}
		if err == io.EOF {
			return buf.Bytes(), nil
		}
		if err != nil {
			return nil, err
		}
	}
}

// parseChecksums reads `sha256sum` output: "<hex>  <name>" per line.
func parseChecksums(data []byte) map[string]string {
	sums := map[string]string{}
	sc := bufio.NewScanner(bytes.NewReader(data))
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) == 2 {
			sums[strings.TrimPrefix(fields[1], "*")] = strings.ToLower(fields[0])
		}
	}
	return sums
}

func extractFromTarGz(archive []byte, name string) ([]byte, error) {
	gz, err := gzip.NewReader(bytes.NewReader(archive))
	if err != nil {
		return nil, err
	}
	tr := tar.NewReader(gz)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return nil, fmt.Errorf("%s not found in the archive", name)
		}
		if err != nil {
			return nil, err
		}
		if h.Typeflag == tar.TypeReg && path.Base(h.Name) == name {
			return io.ReadAll(io.LimitReader(tr, maxDownload))
		}
	}
}

func extractFromZip(archive []byte, name string) ([]byte, error) {
	zr, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
	if err != nil {
		return nil, err
	}
	for _, f := range zr.File {
		if !f.FileInfo().IsDir() && path.Base(f.Name) == name {
			rc, err := f.Open()
			if err != nil {
				return nil, err
			}
			defer rc.Close()
			return io.ReadAll(io.LimitReader(rc, maxDownload))
		}
	}
	return nil, fmt.Errorf("%s not found in the archive", name)
}

// replaceExecutable swaps exe for a new binary. The new file is written next to
// exe first, so a failed write leaves the old binary untouched. Windows cannot
// overwrite a running .exe but can rename it, so the old one moves to exe.old,
// which removeOldExecutable deletes on the next start.
func replaceExecutable(exe string, bin []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(exe), ".gophershell-update-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name()) // no-op once renamed
	if _, err := tmp.Write(bin); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmp.Name(), 0o755); err != nil {
		return err
	}
	if goruntime.GOOS != "windows" {
		return os.Rename(tmp.Name(), exe)
	}
	old := exe + ".old"
	_ = os.Remove(old)
	if err := os.Rename(exe, old); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), exe); err != nil {
		_ = os.Rename(old, exe)
		return err
	}
	return nil
}

// removeOldExecutable deletes the binary a Windows update moved aside.
func removeOldExecutable() {
	if exe, err := currentExecutable(); err == nil {
		_ = os.Remove(exe + ".old")
	}
}

// currentExecutable is the running binary, with symlinks resolved so an
// update replaces the real file, not the link to it.
func currentExecutable() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		return real, nil
	}
	return exe, nil
}

func dirWritable(dir string) bool {
	f, err := os.CreateTemp(dir, ".gophershell-write-test-*")
	if err != nil {
		return false
	}
	f.Close()
	os.Remove(f.Name())
	return true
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
