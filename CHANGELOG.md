# Changelog

All notable changes to Gophershell. Versions follow [semantic versioning](https://semver.org);
downloads are on the [Releases page](https://github.com/devEJesus/gophershell/releases).

## Unreleased

## 0.17.0 — 2026-12-30

### Added

- Remote desktop sessions can be saved in the session list, with folders, colours, tags and favorites. Choose *Remote desktop*
  as the type of a new session, or press ☆ on an open remote desktop tab.
- Remote desktop: the size follows the window, or choose a fixed resolution in the bar above the desktop.
- Remote desktop: copy and paste text between this computer and the remote one with Ctrl+C and Ctrl+V.
- Remote desktop: connections through a jump host, *Reconnect* after a lost connection, and saved desktops reopen with the other tabs.
- Import remote desktop sessions from MobaXterm, `.rdp` files, Windows' Remote Desktop history and Remmina (Remmina's SSH
  sessions too).
- Tabs: a menu on every tab, Ctrl+Tab and Ctrl+Shift+Tab to move between them, Ctrl+Shift+W to close, and dragging to reorder.
- The session list and the tabs work from the keyboard.
- A start command per session, and *Permissions…* in the files panel.

### Changed

- The performance, split and duplicate buttons moved into the tab's menu.
- *Send files…* in a remote desktop is now *Copy files…*.
- Uploads ask before replacing a file that is already there.

### Fixed

- A cancelled or failed upload or download no longer deletes or truncates the file it was replacing.
- Automatic login offers the default keys even when the SSH agent is running with other keys, and asks for the passphrase of an
  encrypted one.
- A changed remote desktop certificate is explained and can be trusted, instead of failing with a general error.

## 0.16.0 — 2026-12-29

### Added

- Remote desktop (experimental): Ctrl+Shift+P, then *Remote desktop…*, opens an RDP server in a tab. *Send files…* offers files
  to paste on the remote desktop. RDP sessions cannot be saved yet.

## 0.15.1 — 2026-12-29

Use this instead of 0.15.0, which was withdrawn: it was built from an unfinished branch by mistake.

### Added

- Copy to server: right-click a file or folder in the files panel to copy it to another connected server.

### Changed
- Settings, About: a line asking for a GitHub star if the app saves you time.

## 0.14.0 — 2026-12-23

### Added
- SSH keys window (🔑 above the session list, or *SSH keys…* in the command palette): lists the key
  pairs in `~/.ssh`, creates Ed25519 or RSA 4096 keys with an optional passphrase (never overwriting
  a file), copies a public key, and installs it on an open connection like `ssh-copy-id`.

## 0.13.0 — 2026-12-23

### Added
- Tunnels window (sidebar, or *Tunnels…* in the command palette): the port forwards of every open
  connection with start, stop and remove, a message when a port could not open, and a form to add
  a local, remote or SOCKS forward to a connection that is already open. A forward that failed
  at connect time can be started later.
- X11 forwarding (`ssh -X`) per session, Linux only. The server gets a fake access cookie and
  Gophershell swaps in the real one from `~/.Xauthority` (or `$XAUTHORITY`) on this side. `ForwardX11`
  and `ForwardX11Trusted` are imported from `~/.ssh/config`.
- Settings, Connections: *Reopen the tabs from last time when Gophershell starts* (off by default).
  The open saved sessions and local shells are kept in `tabs.json`, with tab names and the front tab.

## 0.12.0 — 2026-12-21

### Added
- Performance page: the ▤ button on a server tab (or "Toggle performance page" in the command
  palette) shows CPU, load, memory, swap, network speed, disks and the busiest processes of the
  server, with short graphs. It reads `/proc` over a separate SSH session while the page is open,
  so nothing is installed on the server. Linux servers only.
- Optional CPU and memory readout in the tab of the server you are looking at (Settings, Connections,
  "Show CPU and memory of the server in its tab"); off by default.

## 0.11.0 — 2026-12-16

### Changed
- Less memory: terminal output is sent in chunks the page acknowledges, so a flood such as
  `cat bigfile` no longer piles up; the files list and the local pane build only the rows on
  screen, so folders with 100,000 files stay light; closed folders and the highlighter on hidden
  tabs give their memory back; WebGL is only held by the visible tab; the scrollback limit is
  20,000 lines (about 2 KB per line per tab); command output collected from servers is cut at
  256 KB each, four servers at a time; the Go side collects garbage sooner and returns free
  memory after bursts of work.
- Settings, Terminal: *Use the graphics card*. Turn it off to run the web view without its GPU
  process, which should save memory on Windows (needs a restart).
- `GOPHERSHELL_DEBUG=1` serves pprof on 127.0.0.1:6060 and logs memory use to `memstats.csv` in
  the config folder every 10 seconds, to measure what Gophershell uses.

### Added
- Highlighting: errors, warnings, success words, log levels and dates in terminal output get
  colours (more built-in rules for IP addresses, web addresses and paths, plus your own regular
  expressions), without changing the text. Settings, Highlighting also has a minimum-contrast
  option for text a theme makes hard to read.
- Proxy command (OpenSSH's `ProxyCommand`) per session, for hosts reached through AWS SSM,
  Cloudflare Access, an HTTP proxy and the like. `ProxyCommand` in `~/.ssh/config` is imported;
  the old `ssh -W %h:%p bastion` form becomes a jump host.
- Favorites, tags and recent sessions: mark a session as a favorite, give it tags, and find both
  at the top of the sidebar. Search tags with `#tag`. The five most recently used sessions
  appear under *Recent*.
- Conflict diff for locally edited files: when the server's copy changed, the dialog shows the
  differing lines before you choose to overwrite or keep the server's version.
- Local pane in the files panel: show this computer's folders under the server's and drag
  files in either direction to upload or download, or use the ↑ button and the right-click menu.
- Collect results: tick *Collect the output in a results list* in the snippets palette to run a
  snippet on one or all server tabs in the background and see each server's output, exit
  status and time in one list, without typing into the terminals.

## 0.10.0 — 2026-12-11

### Added
- Edit remote files locally: *Edit locally* in a file's right-click menu (or as the
  double-click action) opens the file in your editor and uploads every save. If the file
  changed on the server meanwhile, Gophershell asks before overwriting it. The editor is
  the system default or a command set under Settings, Files.
- Snippet variables: `{{host}}`, `{{user}}`, `{{port}}` and `{{name}}` from each tab's session,
  and `{{?question}}` / `{{?question:default}}` asked once before sending, with a preview.

## 0.9.0 — 2026-12-11

### Added
- Command palette (Ctrl+Shift+P, or **⌕ Commands** in the tab bar): connect to a session, switch
  to an open tab, run an action, open a settings page or send a snippet by typing a few letters.
- Agent forwarding (`ssh -A`) per session, with a warning to use it only on trusted servers.
  `ForwardAgent yes` in `~/.ssh/config` is imported. Works with ssh-agent and with the Windows
  OpenSSH agent.
- A colour per session: its tabs get a coloured stripe, its terminal a line along the top and
  its sidebar entry a mark.
- "Check for updates" in the command palette answers also when there is no update.

### Changed
- The frontend is split into modules instead of one 2,800-line `main.js`.

## 0.8.0 — 2026-12-11

### Changed
- Settings are reorganised into Appearance, Terminal, Connections, Files, Known hosts,
  Shortcuts, Backup, Your data and About, in a window that keeps one size.
- The font is chosen from a dropdown of the monospace fonts installed on the computer, each
  shown in its own face, with a live preview. A custom font list can still be typed.
- Backup has its own page explaining what export and restore include. Backups now also carry
  Gophershell's trusted host keys.

### Added
- Two-factor logins: questions the server asks during login (one-time codes, Duo, a second
  password) appear in a dialog, also after a key or for a jump host. Before, every question
  was answered with the saved password, so these logins failed.
- A changed host key can be trusted after a warning that shows the old and new fingerprints;
  Cancel has the focus. Before, the only fix was editing `known_hosts` by hand.
- Settings, Known hosts lists the trusted keys from `~/.ssh/known_hosts` (read only) and
  Gophershell's own file, where entries can be removed.
- Font zoom with Ctrl+= / Ctrl+- / Ctrl+0 and Ctrl + mouse wheel, saved in the settings.
- Typing in all tabs at once (Ctrl+Shift+B or the tab bar button), with an orange frame
  around every terminal while it is on.
- Automatic reconnect when a connection breaks, after 2, 5, 10, 20 and 30 seconds; Esc stops
  it. A shell that exits normally is not reconnected.
- Session logs: each tab's output, without terminal codes, saved to a text file.
- Settings: a search box, a Shortcuts section listing every shortcut, an "Unsaved changes"
  note, and short explanations under the less obvious options.
- UI tests: the frontend runs in headless Chrome against a mock backend in CI, and
  `npm run screenshots` regenerates the README screenshots.

## 0.7.0 — 2026-12-11

### Added
- Jump hosts that need a password or key passphrase now ask for it, and remember it until
  Gophershell quits. Before, such a jump host made the connection fail.
- SOCKS proxy forwards (`ssh -D`): a session can start a SOCKS5 proxy on localhost that sends
  a browser's or any app's connections through the server. `DynamicForward` in
  `~/.ssh/config` is imported.
- PuTTY `.ppk` keys (format 2 and 3, encrypted or not) work as key files. Imports from PuTTY
  and MobaXterm keep `.ppk` keys instead of falling back to password login.
- A wrong key passphrase asks again instead of failing the connection.
- This changelog.

### Changed
- CI and release workflows use the current major versions of their GitHub Actions
  (Node 24 based).

## 0.6.1 — 2026-12-11

First release with everything from 0.5.0 and 0.6.0, whose release builds failed.

### Added
- Split view: Ctrl+Shift+E opens a second shell on the same connection side by side, with a
  draggable divider.
- Snippets: saved commands, sent to the active tab or to every open tab (Ctrl+Shift+S).
- Self-update: the update popup downloads the new version, checks it against the release's
  `SHA256SUMS`, replaces the program and restarts.
- Jump hosts (ProxyJump, also chained) and local and remote port forwards per session,
  imported from `~/.ssh/config`.
- Backup and restore of sessions, folders, snippets and settings (Settings, About).
- New screenshots and demo GIF.

### Fixed
- Release builds: Windows test of the self-update, and the checksum step.

## 0.6.0, 0.5.0

Tagged, but their release builds failed; nothing was published. Use 0.6.1.

## 0.4.0 — 2026-12-11

### Added
- Linux: the download has an `install.sh` that adds Gophershell to the app launcher with its
  icon; Wayland compositors now show the icon.
- Asks before pasting several lines that the shell would run at once.
- Optional Ctrl+V paste (Settings, Terminal).
- Update check at startup, with a popup when a new version is out.

## 0.3.1 — 2026-12-11

### Fixed
- Ctrl+Shift+V pasted the text twice.

### Changed
- New app icon.

## 0.3.0 — 2026-12-10

### Added
- Local shell tabs: PowerShell on Windows, your login shell on Linux.
- Nested session folders, right-click menus, session icons.
- Open remote files in your terminal editor.
- 9 themes and a sectioned settings window.

## 0.2.0 — 2026-12-10

### Changed
- Renamed from goterm to Gophershell. Sessions, settings and saved passwords move over on
  first start.

## 0.1.0 — 2026-12-10

First release: saved sessions, tabbed terminals, files panel with background transfers,
saved passwords in the OS keyring, quick connect, and import from OpenSSH, MobaXterm and
PuTTY.
