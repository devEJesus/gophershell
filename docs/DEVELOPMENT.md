# Development

## Requirements

- Go (see `go.mod`)
- Node.js 22 or newer
- Wails CLI: `go install github.com/wailsapp/wails/v2/cmd/wails@v2.17.2`
- **Linux:** GTK 3 and WebKitGTK 4.1 development packages
  (`gtk3 webkit2gtk-4.1` on Arch, `libgtk-3-dev libwebkit2gtk-4.1-dev` on Debian/Ubuntu)
- **Windows:** nothing extra; WebView2 comes with Windows 10 and 11

Run `wails doctor` to check your setup.

## Run and build

```sh
wails dev -tags webkit2_41      # Linux: live reload
wails dev                       # Windows
wails build -tags webkit2_41    # Linux binary in build/bin/gophershell
wails build                     # Windows binary in build/bin/gophershell.exe
```

The `webkit2_41` tag selects WebKitGTK 4.1, which current Linux distributions ship.

Cross-compile the Windows build from Linux:

```sh
wails build -platform windows/amd64 -o gophershell.exe
```

`wails dev` also serves the app at http://localhost:34115, where it runs in a normal
browser with working Go bindings. That is handy for the browser developer tools.

## Tests

```sh
(cd frontend && npm install && npm run build)   # go:embed needs frontend/dist
go test -race ./...
GOOS=windows go vet ./...                       # check the Windows-only code compiles
```

The tests need no network and no real server:

- `ssh_test.go` starts an in-process SSH server with an echo shell and an in-memory SFTP
  server.
- The OS keyring is swapped for an in-memory one in `TestMain`, so tests never touch your
  real keyring.
- The app's event emitter (`a.emit`) is replaced in tests to capture events.

| Test file | Covers |
|---|---|
| `ssh_test.go` | Login, host key prompt, accepted, rejected and changed keys, shell round trip, keepalive, automatic login |
| `secrets_test.go` | Saved passwords, removing them, duplicate tabs sharing a connection |
| `transfers_test.go` | Folder upload and download, cancel cleanup, safe download paths, chunked upload |
| `import_test.go` | OpenSSH, MobaXterm and PuTTY parsing, already-saved and duplicate detection |
| `settings_test.go`, `quick_test.go` | Settings defaults and limits, quick-connect parsing |
| `forward_test.go` | Jump hosts (with typed passwords), local, remote and SOCKS forwards, the tunnels list (add, stop, start, remove) |
| `keys_test.go` | OpenSSH and PuTTY `.ppk` keys, passphrases |
| `knownhosts_test.go` | Trusting a changed host key, listing and removing known hosts |
| `sessionlog_test.go` | Session logs and removing terminal codes from them |
| `x11_test.go` | `DISPLAY` parsing, reading `~/.Xauthority`, the cookie swap, and X11 forwarding through the test server to a fake X server |
| `sshkeys_test.go` | Creating keys (modes, passphrases, no overwrite, bad names), listing them, and installing a key on the test server, whose `sh -c` commands really run against a temporary home |
| `opentabs_test.go` | Saving and loading the tabs to reopen |
| `update_test.go`, `backup_test.go`, `snippets_test.go` | Self-update against a fake release, backups, snippets |

### UI tests

`frontend/tests/` runs the built frontend in headless Chrome or Chromium against a fake
backend (`mock.js`) with sample servers. It covers connecting, split view, snippets, the paste
check, the session dialog, jump host and second-factor prompts, a changed host key, known
hosts, the update popup, font zoom, typing in all tabs, reconnecting, session logs, the tunnels
window, the SSH keys window and reopening tabs.

```sh
cd frontend
npm run build
npm run test:ui        # set CHROME_PATH if Chrome or Chromium is not in a usual place
npm run screenshots    # regenerates docs/screenshots from the same fake backend
```

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request, on Ubuntu 24.04 and
Windows. It builds the frontend, then runs `go vet`, the tests (with `-race` on Linux)
and a full `wails build`, and uploads the binaries as workflow artifacts.

## Releasing

1. Make sure CI is green on `main`, and move the *Unreleased* section of `CHANGELOG.md`
   under the new version number.
2. Tag and push:
   ```sh
   git tag v0.1.0
   git push origin v0.1.0
   ```
3. `.github/workflows/release.yml` builds both platforms with the tag as the version
   (shown in Settings), packs `gophershell-v0.1.0-linux-amd64.tar.gz` and
   `gophershell-v0.1.0-windows-amd64.zip`, and publishes them as a GitHub release with
   generated notes. The Linux tarball also holds `build/linux/` (launcher entry,
   256px icon, `install.sh`) and `build/appicon.svg`.
4. Running apps find the new release through the update check (`update.go`). The release
   job also uploads `SHA256SUMS`; self-update refuses any archive not listed there, so
   do not remove that step.

## Conventions

- Every feature must work on Linux and Windows. Put OS-specific code in
  `_windows.go` / `_unix.go` (or `_other.go`) files with build tags.
- Never store secrets in JSON files; use `secrets.go`.
- Insert server-provided text into the page with `textContent`, never `innerHTML`.
- New backend behaviour gets a test, using the in-process test server where it touches SSH.

## Measuring memory

Memory use on Windows is mostly the web view (`msedgewebview2.exe` processes), so measure the whole
tree, not just `gophershell.exe`: in Process Explorer, add the *Private Bytes* of
`gophershell.exe` and all its `msedgewebview2.exe` children.

- `GOPHERSHELL_DEBUG=1 gophershell` starts pprof on `127.0.0.1:6060` (for example
  `go tool pprof http://127.0.0.1:6060/debug/pprof/heap`) and appends `HeapAlloc`, `HeapInuse`,
  `HeapSys` and more to `memstats.csv` in the config folder every 10 seconds.
- To look at the page's heap, start with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`
  and open `edge://inspect`.
- Scenarios worth comparing, three runs each: idle with no tabs; one tab; five tabs; five tabs after
  `cat` of a 100 MB file; a folder with 100,000 files (`seq 1 100000 | xargs touch`); ten
  transfers at once; the window minimised for ten minutes; and *Use the graphics card* on and off.
