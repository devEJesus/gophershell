# Architecture

Gophershell is a [Wails v2](https://wails.io) app. The Go backend does all SSH, SFTP and file
work. The frontend is a single page (plain JavaScript, no framework) that draws the UI
and runs the terminals with xterm.js. The two sides talk in two ways:

- **Bound methods**: every exported method on `App` can be called from JavaScript and
  returns a Promise. Wails generates the wrappers in `frontend/wailsjs/`.
- **Events**: the backend pushes data with `a.emit(name, data)`; the frontend listens
  with `EventsOn(name, ...)`.

```
┌──────────────────────── frontend (webview) ────────────────────────┐
│ sidebar: sessions, search, import       tabs: xterm.js + files panel│
└───────────▲───────────────────────────────────────┬────────────────┘
            │ events (term:data, transfer:update…)  │ bound methods (Connect, Write…)
┌───────────┴───────────────────────────────────────▼────────────────┐
│ App (Go)                                                            │
│  sessions/settings (JSON)   keyring   ssh connections   transfers   │
└─────────────────────────────────────────────────────────────────────┘
```

## Backend files

| File | Responsibility |
|---|---|
| `main.go` | Wails options (window, drag and drop), build `version` |
| `app.go` | `App` struct, startup and shutdown, config folder |
| `store.go` | Saved sessions: `ListSessions`, `SaveSession`, `DeleteSession` |
| `settings.go` | App settings with defaults and value limits |
| `secrets.go` | Passwords and passphrases in the OS keyring (`zalando/go-keyring`) |
| `ssh.go` | Connecting, authentication, host keys, shells, output, keepalive |
| `agent_unix.go`, `agent_windows.go` | Connecting to ssh-agent (Unix socket or Windows named pipe) |
| `quick.go` | Parsing quick-connect input |
| `folders.go` | Session folders (`folders.json`), rename and delete |
| `localshell.go` | Local shell tabs in a pseudo-terminal (`aymanbagabas/go-pty`: Unix pty or Windows ConPTY) |
| `sftp.go` | Listing, creating and deleting remote files |
| `transfers.go` | Background uploads and downloads with progress |
| `import*.go` | Importing sessions from OpenSSH, MobaXterm and PuTTY |
| `proxycommand.go`, `proxycommand_unix.go`, `proxycommand_windows.go` | ProxyCommand: expands `%h %p %r`, runs the command in the system shell and wraps its stdin and stdout as a `net.Conn` |
| `forward.go` | Port forwards (local, remote, SOCKS) as `tunnel`s on a connection, the tunnels window's methods (`ListTunnels`, `AddTunnel`, `StartTunnel`, `StopTunnel`, `RemoveTunnel`), and parsing jump host lists |
| `agentforward.go` | Agent forwarding: joins the server's `auth-agent@openssh.com` channels to the local agent |
| `sshkeys.go` | The keys window: `ListKeys`, `GenerateKey` (OpenSSH format, `O_EXCL` so nothing is overwritten) and `InstallKey` (adds a `.pub` from `~/.ssh` to the server's `authorized_keys` with a short `sh -c` script, over `RunCommand`) |
| `x11.go` | X11 forwarding: `x11-req`, joining `x11` channels to the local X server, and swapping the fake X cookie for the real one |
| `opentabs.go` | `SaveOpenTabs` and `LoadOpenTabs`: the tabs to reopen at the next start (`tabs.json`) |
| `socks.go` | The SOCKS5 server behind dynamic forwards |
| `sessionlog.go` | Session logs: one text file per tab, terminal codes removed |
| `knownhosts.go` | Listing and removing known hosts, trusting a changed host key |
| `keys.go` | Reading private keys: OpenSSH/PEM and PuTTY `.ppk` |
| `backup.go` | Backup export and restore (`ExportBackup`, `OpenBackup`, `RestoreBackup`) |
| `remoteedit.go` | Editing remote files locally: download to a temporary folder, open the editor, upload each save, detect server-side changes |
| `editdiff.go` | `EditDiff`: line diff of the server's and the local copy of an edited file, for the conflict dialog |
| `localfs.go` | The local pane: `LocalHome`, `LocalList`, `LocalMkdir`, and `DownloadInto` (download without a dialog) |
| `exec.go` | `RunCommand`: runs a command in a separate SSH session and returns stdout, stderr and the exit status (snippet results list) |
| `snippets.go` | Saved commands (`snippets.json`): `ListSnippets`, `SaveSnippet`, `DeleteSnippet` |
| `update.go` | Update check against GitHub releases; self-update (download, SHA-256 check, replace binary, restart) |

## Connections and tabs

`Connect(session, secret)` dials the server, authenticates and returns a connection ID.
The frontend then subscribes to that ID's events and calls `StartShell(id, cols, rows)`.

- A `sharedClient` wraps one `*ssh.Client` with a reference count. Each tab holds a `conn`
  (one shell session plus a lazily opened SFTP client) that points at a `sharedClient`.
  `Duplicate(id)` adds a reference, so a second tab reuses the login. The SSH connection
  closes when the last tab using it closes.
- `keepalive` sends `keepalive@openssh.com` every 30 seconds and closes the connection if
  the server does not answer within 15 seconds. That ends the shell, which fires
  `term:closed:<id>`, so a dead network shows up as a closed tab instead of a frozen one.
  The event carries `"exit"` when the shell exited and `"lost"` when the connection broke;
  only `"lost"` makes the frontend reconnect on its own.

### Terminal output

Shell output is collected in an `outputBuffer` and sent as base64 on `term:data:<id>`.
Base64 keeps multi-byte UTF-8 characters intact when a read splits them. The first
chunk is sent immediately, so typing echoes without delay; after that, sends are spaced
5 ms apart, so a flood such as `cat bigfile` becomes a few large events instead of
thousands of small ones. Keystrokes go back through `Write(id, data)`.

### Tunnels

Each port forward is a `tunnel` kept in `sharedClient.tunnels`. Its listener is nil while it is
stopped, and `err` says why the last start failed, so a forward that could not open at connect
time can be started again. `startTunnel` opens the listener and starts serving it only after the
tunnel holds it, so a client that was released in the meantime never leaves a listener behind.
Releasing the last reference closes every listener. `ListTunnels` and `ListConnections` list each
SSH connection once, although tabs from *Duplicate tab* share it; `AddTunnel` takes the ID of any tab
on the connection. Changes are announced with the `tunnels:changed` event.

### X11 forwarding

With `ForwardX11`, `Connect` calls `startX11`. It checks that `DISPLAY` leads to a reachable X
server, makes a random 16-byte *fake* cookie, reads the *real* `MIT-MAGIC-COOKIE-1` from the X
authority file, and registers a handler for `x11` channels. Each shell then sends `x11-req`
with the fake cookie before `shell`. For every `x11` channel the server opens, `serveChannel`
connects to the local X server and `rewriteX11Setup` reads the first packet of the X connection:
it must carry the fake cookie (anything else is refused, so other users of the server cannot use
the forwarding), and the real cookie goes to the X server in its place. With no real cookie the
packet is forwarded as it is, which works when the X server allows local programs (`xhost`).
`DISPLAY` may be a Unix display (`:0`, tried as a socket file and as an abstract socket) or TCP.

### Authentication

An empty secret means "use what is saved". `Connect` then reads the session's keyring
entry, if it has one. If a secret is still needed, it returns `password required` or
`passphrase required`, and the frontend shows a prompt and retries.

| `authType` | Methods |
|---|---|
| `password` | password, keyboard-interactive |
| `key` | the key file, OpenSSH/PEM or PuTTY `.ppk` (passphrase from the secret) |
| `agent` | ssh-agent (`SSH_AUTH_SOCK`, or `\\.\pipe\openssh-ssh-agent` on Windows) |
| `auto` | agent, unencrypted `~/.ssh/id_ed25519`, `id_ecdsa`, `id_rsa`, then password |

### Host keys

`hostKeyCallback` checks `~/.ssh/known_hosts` and Gophershell's own `known_hosts`. An unknown
key is sent to the frontend as a `hostkey:confirm` event. The backend waits for
`ConfirmHostKey` for up to two minutes and saves the key to Gophershell's file if the user
accepts. A key that differs from a known one is always refused.

### Local shell tabs

`StartLocalShell(id, cols, rows)` starts the user's shell in a pseudo-terminal:
PowerShell 7, Windows PowerShell or cmd on Windows, and `$SHELL -l` elsewhere. The
frontend picks the ID and subscribes to its events before starting, so no output is
lost. Output, `Write`, `Resize` and `Disconnect` work exactly as for SSH tabs. With
ConPTY the output pipe only ends when the pseudo-console is closed, so the pty is
closed as soon as the shell exits. All closing goes through one `sync.Once`, because
go-pty's `Close` is not safe to call twice at the same time.

## Files panel

The tree is built in the frontend. It loads each folder's entries with `SftpList` when
the folder is first opened and caches them; *Refresh* reloads the top folder and every
open folder.

### Transfers

`StartUpload`, `StartDownload` and `UploadPaths` start a background goroutine and return
a transfer ID. The transfer first walks the files to find the total size, then copies
them. Progress goes out on `transfer:update` at most every 150 ms, with a final update
when the state becomes `done`, `error` or `cancelled`. `CancelTransfer` cancels the
transfer's context; the copy loop stops and deletes the half-written file.

Uploads use `ReadFromWithConcurrency` with concurrent SFTP writes. Downloads refuse
server-supplied names that would land outside the chosen folder.

### Editing files locally

`EditRemoteFile(connID, path)` downloads the file into a new `os.MkdirTemp` folder (mode
0700), starts the editor and returns a `RemoteEdit`. A goroutine per file polls the local copy
every 700 ms. It uploads a change once the file has stopped changing for one poll, so a file
that is still being written is not sent. Uploads overwrite the remote file in place, which keeps
its owner and permissions.

Before each upload the remote file is checked with `Stat`. If its size or modification time
differs from what Gophershell last read or wrote, the state becomes `conflict` and nothing is
sent until `ResolveEdit(id, overwrite)`. Progress goes to the frontend on `edit:update`. The
watcher stops on `StopEdit`, when its connection closes, or at shutdown, and deletes the
temporary folder.

### Follow terminal folder

Shells can report their folder with the OSC 7 escape sequence. The frontend registers an
OSC 7 handler in xterm.js and moves the tree when a folder arrives. For bash and zsh that
do not send OSC 7, the frontend types a one-line setup (`PROMPT_COMMAND` or `precmd`) once
the login output has been quiet for 500 ms, and cuts the echoed line out of the output.
This only happens at the start of a connection, so the text cannot land in a running
program.

### Drag and drop

Three routes, depending on the webview:

1. **Windows (WebView2):** Wails resolves the dropped files' real paths and calls
   `OnFileDrop`, which calls `UploadPaths`.
2. **A drop with a `text/uri-list`:** the page converts the `file://` URIs to paths and
   calls `UploadPaths`.
3. **Otherwise:** the page reads the files, and folders through `webkitGetAsEntry`, and
   uploads them in 1 MB pieces with `UploadChunk`.

None of these routes works on Linux with WebKitGTK under Wayland yet; see the README.

## Frontend

The frontend is split into ES modules in `frontend/src/`; `main.js` only imports them and
starts the app.

| Module | Responsibility |
|---|---|
| `util.js` | DOM helpers (`$`, `el`), paths, sizes, icons |
| `state.js` | The shared `settings` object and the `tabs` set, mutated in place |
| `dialogs.js`, `menu.js` | The dialog queue and prompts; context menus |
| `sessions.js` | Sidebar, folders, the session dialog, importing |
| `settings.js` | Settings window, themes, font picker, known hosts, backup |
| `tabs.js` | Creating, showing and closing tabs; paste, search, reconnect, font zoom |
| `connect.js` | Logins and their prompts, local shells, host keys, login questions |
| `split.js`, `broadcast.js` | Split view; typing into all tabs |
| `follow.js` | Follow terminal folder (OSC 7) |
| `sftp.js`, `dragdrop.js` | Files panel and transfers; uploads of dropped files |
| `tunnels.js`, `keys.js` | The tunnels window; the SSH keys window |
| `snippets.js`, `update.js` | Snippets palette; the update popup |
| `highlight.js` | Output highlighting: built-in rules, the line matcher and the scanner that adds xterm.js decorations to the visible lines (never changes the text) |
| `palette.js` | Command palette: one fuzzy search over tabs, sessions, actions, settings, snippets |

Modules import each other in cycles (tabs need sessions and the other way round). That
works because top-level code only defines functions and adds event listeners; nothing
calls into another module until `main.js` starts the app. Keep it that way: a module's
top level must not call a function from a module it imports. A few rules hold throughout:

- **Dialogs** open one at a time from a queue (`showDialog`). Each dialog fills its
  fields in `setup` and reads them in `collect`, so a queued dialog cannot overwrite
  another's fields.
- **Untrusted text** (server output, file names) is only ever inserted with
  `textContent` or through xterm.js, never as HTML.
- **Settings** are loaded at startup and applied to open tabs immediately when saved.
- **Themes** live in `frontend/src/themes.js`. Each sets the app's CSS variables and the
  xterm.js colour theme; `system` follows `prefers-color-scheme` and switches live.

## Configuration files

| File | Contents |
|---|---|
| `sessions.json` | Saved sessions; never contains secrets |
| `settings.json` | App settings; missing fields keep their defaults |
| `tabs.json` | Saved sessions and local shells that were open, for *Reopen the tabs*; the frontend saves it half a second after each change, once the last run's tabs are reopened |
| `known_hosts` | Host keys accepted in Gophershell |

They live in `os.UserConfigDir()/gophershell`: `~/.config/gophershell` on Linux and
`%AppData%\gophershell` on Windows.
