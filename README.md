# goterm

A small MobaXterm-style SSH client: saved sessions, tabbed terminals and an SFTP browser.
Built with Go, [Wails v2](https://wails.io) and [xterm.js](https://xtermjs.org).

## Features

- Saved sessions (`~/.config/goterm/sessions.json`) grouped in collapsible folders
- Optional saved passwords/passphrases in the OS keyring (Windows Credential Manager, Secret
  Service on Linux), never in the JSON; a tab remembers its login so reconnect needs no typing
- Duplicate tab (⧉ or Ctrl+Shift+D): a new shell on the same SSH connection, no new login
- Import sessions (offered at startup when new ones exist, or via the ⇣ button) from:
  OpenSSH config (`~/.ssh/config` and the system-wide `ssh_config`), MobaXterm (`MobaXterm.ini`),
  PuTTY (Windows registry), or any file picked with "From file…"
- Auth: password (plus keyboard-interactive), private key (with passphrase prompt), ssh-agent
  (`SSH_AUTH_SOCK` on Linux; the OpenSSH agent pipe `\\.\pipe\openssh-ssh-agent` on Windows)
- Host key verification against `~/.ssh/known_hosts` and `~/.config/goterm/known_hosts`;
  unknown hosts ask for confirmation, changed keys are refused
- Tabbed xterm-256color terminals with resize; press Enter in a closed tab to reconnect
- Keepalive every 30s; a dead connection closes the tab instead of hanging it
- Files panel per tab: lazy directory tree with new folder and delete (folders recursively); resizable
- Background transfers with progress, speed and cancel: upload files or whole folders, download
  files or folders, or drag files from the desktop onto the panel or onto a folder in the tree
  (drag and drop: works through Wails on Windows; on Linux/Wayland with WebKitGTK it does not
  work yet — use the upload buttons)
- "Follow terminal folder": the tree tracks the shell's folder via OSC 7. For bash/zsh that don't
  send OSC 7, goterm types a one-line setup at the first prompt and hides its echo
- Ctrl+Shift+C / Ctrl+Shift+V copy and paste, Ctrl+Shift+F find in scrollback
- Settings (⚙ in the sidebar, `settings.json` next to `sessions.json`): renderer (Standard DOM by default,
  WebGL optional), font, size, scrollback, files panel on connect, copy on select; applied live
- Unicode 11 widths for emoji/CJK, clickable links

## Layout

| File | Purpose |
|------|---------|
| `app.go` | App struct, startup/shutdown, config dir |
| `store.go` | Session CRUD (JSON file) |
| `ssh.go` | Connect, PTY shell, output batching, keepalive, auth, host keys |
| `agent_unix.go`, `agent_windows.go` | ssh-agent connection per OS |
| `import*.go` | Import from OpenSSH config, MobaXterm.ini and PuTTY |
| `sftp.go` | SFTP operations |
| `frontend/src/main.js` | UI: sessions, tabs, terminal, SFTP panel |

Terminal output goes Go → JS as base64 on the `term:data:<id>` event, so UTF-8 sequences split
across reads stay intact. Output is batched (first chunk at once, then every 5ms) so a flood such
as `cat bigfile` does not freeze the UI. Input goes JS → Go through the bound `Write` method.

## Develop

Requires Go, Node and the Wails CLI (`go install github.com/wailsapp/wails/v2/cmd/wails@latest`).
On Linux with WebKitGTK 4.1 (Arch, Ubuntu 24.04+) add the `webkit2_41` tag:

```sh
wails dev -tags webkit2_41     # live reload
wails build -tags webkit2_41   # binary at build/bin/goterm
```

Windows is a supported target. Build on Windows with `wails build`, or cross-compile from Linux:

```sh
wails build -platform windows/amd64 -o goterm.exe   # needs the WebView2 runtime (built into Windows 10/11)
```

## Test

```sh
(cd frontend && npm run build)   # go:embed needs frontend/dist
go test -race ./...
```

The tests run an in-process SSH server (echo shell + in-memory SFTP), so they need no network or
real server. CI (`.github/workflows/ci.yml`) runs vet, tests and a full app build on Linux and Windows.
