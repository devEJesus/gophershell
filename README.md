# Gophershell

[![Release](https://img.shields.io/github/v/release/devEJesus/gophershell)](https://github.com/devEJesus/gophershell/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/devEJesus/gophershell/total)](https://github.com/devEJesus/gophershell/releases)
[![License](https://img.shields.io/github/license/devEJesus/gophershell)](LICENSE)

A small, fast SSH client for Linux and Windows, in the spirit of MobaXterm:
saved sessions, tabbed terminals and a files panel next to every terminal.
Built with Go, [Wails](https://wails.io) and [xterm.js](https://xtermjs.org).

Website: <https://gophershell.edgardev.pt>

[![GitHub stars](https://img.shields.io/github/stars/devEJesus/gophershell?style=social)](https://github.com/devEJesus/gophershell)
Free and open source. If Gophershell saves you time, a ⭐ on GitHub helps other people find it.

![Gophershell demo: connect, split the tab, send a snippet to both shells, connect through a jump host with port forwards](docs/demo.gif)

<sub>Demo with sample servers and data. [Watch the 30 second video on YouTube](https://www.youtube.com/watch?v=DBOOzrCWRYE), or the [vertical Short](https://www.youtube.com/shorts/InX1mBi5vOc).</sub>

## Features

**Sessions**
- Saved sessions in nested folders, with search; drag sessions between folders
- Right-click menus on sessions, folders, tabs and files; the list and the tabs also work from the keyboard
- A start command per session, such as `tmux attach`, typed after every login
- Favorites, tags and recent sessions: a ★ puts a session at the top; search tags as `#prod`
- Quick connect: type `user@host`, `host:port` or an `~/.ssh/config` alias and press Enter
- Jump hosts (ProxyJump), also chained, and proxy commands (ProxyCommand: AWS SSM, Cloudflare Access, HTTP proxies), and local, remote or SOCKS port forwards per session
- Agent forwarding (`ssh -A`) per session, through ssh-agent or the Windows OpenSSH agent
- X11 forwarding (`ssh -X`) per session, on Linux: windows of programs on the server open on your screen
- Tunnels window: every port forward of your open connections in one list, with start, stop and a form to add one without editing the session
- Optional: reopen the tabs from last time when Gophershell starts
- SSH keys window: create an Ed25519 or RSA key pair, copy its public key, and install it on a server like `ssh-copy-id`
- A colour per session that marks its tabs, for example red for production
- Command palette (Ctrl+Shift+P): connect, switch tabs, run actions and open settings by typing
- Import from OpenSSH config (including ProxyJump, port forwards and ForwardAgent), MobaXterm (`MobaXterm.ini`, SSH and RDP), PuTTY (Windows registry), Windows Remote Desktop (`.rdp` files in Documents and Desktop, and its connection history) and Remmina
- Backup and restore of sessions, folders, snippets and settings in one file
- Password, private key (OpenSSH or PuTTY `.ppk`), ssh-agent or automatic login (agent, default keys, then password; an encrypted default key asks for its passphrase)
- Optional saved passwords in the OS keyring, never in plain files

**Terminal**
- Tabs you can drag into order; duplicate a tab to get a second shell on the same connection without logging in again
- Split view: two shells side by side, with a draggable divider
- Collect results: run a snippet on all servers in the background and read each output in one list
- Snippets: saved commands you send to the current tab or to every open tab at once, with
  variables filled in from each session (`{{host}}`, `{{user}}`) or asked for (`{{?branch}}`)
- Local shell tabs next to your SSH tabs: PowerShell on Windows, your login shell on Linux
- Find in scrollback, clickable links, correct emoji and CJK widths
- Reconnect a closed tab with Enter; rename tabs by double-clicking them
- Keepalive: a dead connection closes the tab instead of hanging it, and the tab reconnects
  by itself
- Zoom the font with Ctrl+= / Ctrl+- / Ctrl+0 or Ctrl + mouse wheel
- Type into all tabs at once, for running the same command on several servers
- Optional session logs: each tab's output saved to a text file
- Asks before pasting several lines that the shell would run as commands; optional Ctrl+V paste

**Performance page**
- A server tab's **⋯** or right-click menu, **Performance**: CPU, load, memory, swap, network speed, disks and busiest processes, with short graphs
- Reads `/proc` over a separate SSH session while the page is open; nothing is installed on the server (Linux servers)
- Optional CPU and memory readout in the tab header (Settings, Connections)

**Files panel**
- Directory tree that loads folders as you open them
- Upload and download files or whole folders in the background, with progress, speed and cancel. Uploads ask before replacing, and a cancelled or failed transfer leaves the existing file as it was
- Local pane: this computer's folders under the server's, with drag and drop between them
- Copy files and folders from one server to another: right-click, **Copy to server…**. The data passes through your computer, so the servers do not need to reach each other
- Edit remote files in a local editor (VS Code, Sublime, Notepad++ or the system default): every save is uploaded
- Double-click a file to download it, edit it locally or open it in your terminal editor (`vim` by default, configurable)
- Rename, delete, permissions (`chmod`), copy path and `cd` here from the right-click menu
- Optionally follows the terminal's current folder as you `cd` (bash and zsh)

**Appearance**
- 9 themes for the app and the terminal: Gophershell Dark and Light, System (follows your OS),
  Dracula, Nord, Gruvbox, Solarized Dark, Catppuccin Mocha and Tokyo Night, with live preview
- Cursor shape and blink, font and size
- Output highlighting: errors, warnings, log levels, dates, IPs and your own regular expressions get colours; minimum contrast for hard-to-read text

**Remote desktop (experimental)**
- Open an RDP server in a tab: save it as a session (**+**, type *Remote desktop*) or connect once from the command palette (Ctrl+Shift+P, **Remote desktop…**). Uses [IronRDP](https://github.com/Devolutions/IronRDP) (MIT or Apache-2.0)
- The desktop follows the window size, or a fixed resolution. Text copies both ways with Ctrl+C and Ctrl+V while the desktop is on screen; untick **Clipboard** to keep it private
- **Copy files…** puts files on the remote clipboard; paste them into a folder there with Ctrl+V
- A lost connection keeps its tab, with **Reconnect**. Saved desktops reopen with the other tabs
- Through a jump host: the same setting as for SSH sessions
- The server's certificate is trusted on first use; a changed one is refused until you choose to trust it. A saved session can keep its password in the system keyring
- Not yet: copying files back to this computer, sound, printers and drives

**Security**
- Unknown host keys must be confirmed; changed host keys are refused, with a warning and the
  option to trust the new key when you know why it changed
- Manage trusted host keys in Settings
- Two-factor logins: one-time codes and other server questions are asked in a dialog
- Reads your existing `~/.ssh/known_hosts`; new keys go to Gophershell's own file

| | |
|---|---|
| ![Sessions, terminal, files panel and the update popup](docs/screenshots/main.png) | ![Split view: two shells side by side](docs/screenshots/split.png) |
| ![Snippets palette](docs/screenshots/snippets.png) | ![Session with a colour, a jump host and port forwards](docs/screenshots/session.png) |
| ![Settings and themes](docs/screenshots/settings.png) | ![Import dialog](docs/screenshots/import.png) |
| ![Find in scrollback](docs/screenshots/search.png) | ![Second factor during login](docs/screenshots/two-factor.png) |
| ![Trusted host keys](docs/screenshots/known-hosts.png) | ![Command palette](docs/screenshots/palette.png) |
| ![Performance page: CPU, memory, network, disks and processes of a server](docs/screenshots/performance.png) | |

## Install

Download the latest build from the [Releases page](https://github.com/devEJesus/gophershell/releases):

- **Windows**: `gophershell-<version>-windows-amd64.zip`. Unzip and run `gophershell.exe`.
  Needs the WebView2 runtime, which is included in Windows 10 and 11.
  The executable is not code-signed yet, so Windows SmartScreen may show *"Windows protected
  your PC"* on first start. Click **More info → Run anyway**.
- **Linux**: `gophershell-<version>-linux-amd64.tar.gz`. Extract it and run `./install.sh` in the
  extracted folder. This puts `gophershell` in `~/.local/bin` and adds it to your app launcher
  with its icon (`./install.sh --uninstall` removes it again). You can also run `./gophershell`
  directly without installing.
  Needs GTK 3 and WebKitGTK 4.1 (`webkit2gtk-4.1` on Arch, `libwebkit2gtk-4.1-0` on Debian/Ubuntu).

- **Windows with Scoop**: `scoop bucket add gophershell https://github.com/devEJesus/scoop-gophershell`,
  then `scoop install gophershell`. Update with `scoop update gophershell`.
- **Arch Linux**: build the package from the recipe in this repository (an AUR package will follow):
  ```sh
  curl -O https://raw.githubusercontent.com/devEJesus/gophershell/main/packaging/aur/gophershell-bin/PKGBUILD
  makepkg -si
  ```

To build it yourself, see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Usage

**Sessions and folders.** Right-click a session, a folder or the empty list for its actions:
connect, edit, duplicate, move to a folder, copy the address, new folder, rename, delete.
Drag a session onto a folder to move it. Folders nest with "A / B" names; deleting a
folder keeps its sessions and moves them up.

**Connect.** Type an address in the search box at the top of the sidebar and press
Enter, or click **+** to create a saved session. Double-click a saved session to
connect. A quick-connect tab shows a ☆ button to save it as a session.

**Command palette.** Press Ctrl+Shift+P, also inside a terminal, or click **⌕ Commands** in the
tab bar. Type a few letters of a session, an open tab, an action, a settings page or a snippet
and press Enter. Letters may be left out: `homlab` finds *homelab*. Open tabs come before
connecting the same session again.

**Favorites, tags and recent.** Tick *Favorite* in the session dialog, or choose *Add to favorites*
in a session's right-click menu, to list it under *Favorites* at the top of the sidebar. Add tags
(separated by commas) and search them with `#`, for example `#prod`; click a tag in the list to
search it. The five sessions you connected to last are listed under *Recent*.

**Highlighting.** Words such as `error`, `denied`, `warning`, `INFO` and dates are coloured in the
terminal output, on every server and shell. Settings, Highlighting turns built-in rules on and off
(IP addresses, web addresses and absolute paths are available too), lets you add your own regular
expressions with a colour, and shows a live preview. Only colours are added: the text stays as it
was, so copy, search and session logs are unchanged. Text a program colours itself (`ls --color`,
`grep --color`) and full-screen programs (vim, htop, less) are left alone. A match that wraps over
two screen lines is not coloured. *Minimum contrast* lightens or darkens text a theme makes hard to
read. The command palette can turn highlighting off and on.

**Colours.** Pick a colour in the session dialog. Its tabs then get a stripe in that colour, the
terminal a line along its top, and the session a mark in the sidebar, so a production server
stands out from a test one.

**Jump hosts and port forwards.** Open *Jump host, proxy command, port forwards, agent and X11* in the session dialog.
Enter a jump host as `user@host:port`; separate several with commas to hop through them in
order. A jump host that is also a saved session logs in like that session (its key, agent or
saved password); any other uses automatic login (ssh-agent, then default keys). When a jump host
needs a password or key passphrase, Gophershell asks for it and remembers it until you quit. Port forwards open when the session connects and close with its last tab:
*Local* makes a port on this computer reach a host through the server (`ssh -L`), *Remote*
makes a port on the server reach a host from this computer (`ssh -R`), and *SOCKS* starts a
SOCKS5 proxy that sends a browser's or any app's connections through the server (`ssh -D`).
They listen on localhost only. The terminal shows each forward, or why one could not open.

**SSH keys.** Click **🔑** above the session list (or *SSH keys…* in the command palette). The window
lists the key pairs in `~/.ssh` with their fingerprints. *Create a new key* makes an Ed25519 key
(or RSA 4096 for very old servers) with an optional passphrase and comment, saved as
`~/.ssh/<name>` (mode 0600) and `<name>.pub`; it never overwrites an existing file. *Copy public
key* puts the public key on the clipboard for GitHub, GitLab or a server's `authorized_keys`.
*Install on server* adds it to the `authorized_keys` of an open connection, like `ssh-copy-id`:
it creates `~/.ssh` with the right permissions, adds the key only if it is not there yet, and says
whether it was added or already present. Then set the session to *Private key* with that file, or
leave it on *Automatic*, which tries `id_ed25519`, `id_ecdsa` and `id_rsa`. The private key never
leaves your computer.

**Tunnels.** Click **⇄ Tunnels** in the sidebar (or *Tunnels…* in the command palette) to see the
port forwards of every open connection in one list. *Stop* closes a port and keeps the entry,
*Start* opens it again (also for a forward that could not open at connect time, once the port is
free), and ✕ drops it from the list. The form at the bottom adds a forward to a connection that is
already open, for example a database port you now need, without editing the session. A forward
added there lasts until the connection closes; the saved session is not changed. Stopping a
tunnel does not cut connections that already go through it.

**Proxy command.** Some servers are only reachable through a helper program, such as AWS Systems
Manager, Cloudflare Access, Google IAP or an HTTP proxy. Enter its command line in *Proxy command*
in the same section, for example `aws ssm start-session --target %h --document-name
AWS-StartSSHSession --parameters portNumber=%p`. Gophershell runs it when you connect and talks SSH
through its input and output, like OpenSSH's `ProxyCommand`. `%h`, `%p` and `%r` become the host,
port and user. The command runs on your computer with your rights, so use only commands you
trust; the import dialog shows each one it finds. If the command fails, the error shows what it
printed. A proxy command and a jump host cannot be combined. Importing `ssh -W %h:%p bastion`
turns it into a jump host.

**Agent forwarding.** Tick *Forward ssh-agent* in the same section to use your keys on the
server, for example for `git pull` or to hop on to another server, without copying them there.
It needs a running ssh-agent (on Windows, the OpenSSH Authentication Agent service). Turn it on
only for servers you trust: while you are connected, anyone with root on the server can use
your keys. The terminal says so when the server does not allow it (`AllowAgentForwarding no`).

**X11 forwarding.** Tick *Forward X11* in the same section (Linux only) to start a program on the
server that has a window, such as `xeyes` or `gitk`, and see it on your screen. It needs an X
server on your computer (on Wayland, XWayland, which most desktops start for you; `DISPLAY` must
be set), and `X11Forwarding yes` and `xauth` on the server. Gophershell gives the server a made-up
access cookie and swaps in your real one only on your side, so the server never sees it. The
terminal says what is missing when forwarding cannot start. Turn it on only for servers you
trust: a program there can watch your keyboard and screen while you are connected.

**Reopen tabs.** Settings, Connections, *Reopen the tabs from last time when Gophershell starts*
reconnects the saved sessions that were open when you quit, and starts the local shells, in the
same order and with your tab names. Servers that need a password or second factor ask for it
one after another. Tabs opened with quick connect have no saved session and are not reopened.
It is off by default, because it connects to servers when you start the app.

**Reconnect.** When a connection breaks (network down, server rebooting), the tab tries again
after 2, 5, 10, 20 and 30 seconds, without asking for the password again. Press Esc to stop, or
Enter to try right away. A shell you exit yourself is not reconnected. Turn it off under
Settings, Connections.

**Typing in all tabs.** Press Ctrl+Shift+B or click **⇶ All tabs** in the tab bar. Everything you
type or paste then goes to every connected tab, and each terminal gets an orange frame as a
reminder. Press Ctrl+Shift+B again to stop.

**Session logs.** Turn on *Save each tab's output to a log file* under Settings, Connections. Each
connection gets a text file named after the tab and the time, in the `logs` folder next to your
settings or a folder you choose. Colours and other terminal codes are removed, so the logs read
as plain text.

**Two-factor logins.** When a server asks questions during login, such as a one-time code
from an authenticator app, Gophershell shows them in a dialog. A plain password question is
answered with the session's password, so you only type the code.

**Host keys.** The first connection to a server shows its key fingerprint to confirm. If a
known server's key changes later, the connection is refused and Gophershell shows the old and
new fingerprints; trust the new key only if you know why it changed (for example, the server
was reinstalled). Settings, Known hosts lists every trusted key; remove one to be asked again.

**Backup.** Settings, Backup has **Export backup…** and **Restore backup…**. A backup is one
JSON file with your sessions, folders, snippets, settings and trusted host keys. Passwords stay
in the keyring and are not included. Restoring adds only sessions, snippets and host keys you do
not have yet, and replaces your settings only if you tick that option.

**Import.** Gophershell offers to import sessions on first start when it finds any. Use the
⇣ button in the sidebar to import again, or **From file…** in the dialog for a
portable `MobaXterm.ini`, `.rdp` or `.remmina` files, or another config file. Saved passwords are never imported.

**Files.** The files panel opens on connect (configurable). Click a folder to open it,
double-click a folder to make it the top folder, and use the toolbar to refresh, upload files,
upload a folder or create a folder. Hover a row for download and delete. Uploads go
into the selected folder. Drag the panel's left edge to resize it. Right-click a file or folder
for more: edit locally, open in the terminal editor, rename, copy path, `cd` here in the terminal,
upload here.

**Edit files locally.** Right-click a file in the files panel and choose *Edit locally*.
Gophershell downloads it to a private temporary folder and opens it in your editor: the system's
default app for the file type, or the command set under Settings, Files, *Local editor* (for
example `code`, `subl` or `"C:\Program Files\Notepad++\notepad++.exe"`). Each time you save,
the file is uploaded again; the files panel shows when. If the file changed on the server since
you opened it, Gophershell asks before overwriting it. Saves are uploaded until you press ✕
next to the file or close the tab; then the local copy is deleted. Files over 32 MB are
downloaded instead. File types the system would run rather than open (`.bat`, `.js` on Windows,
`.desktop` on Linux) need a local editor set.

**Local pane.** Click the monitor button in the files panel header to show this computer's
folders below the server's files. Drag a file or folder from one list onto a folder (or the
empty part) of the other to upload or download it, or use the ↑ button and the right-click
menu. If the server's copy of an edited file changed, the conflict dialog lists the differing
lines.

**Edit files in the terminal.** Set *Double-clicking a file* to *Opens it in the terminal editor*.
Gophershell then types `vim '<file>'` (or your terminal editor) into the session's terminal, so
you edit the file directly on the server.

**Split view.** Press Ctrl+Shift+E or a tab's **Split view** menu entry to open a second shell on the same
connection next to it. Click a side to type there; drag the line between them to resize. Each side
is still its own tab with its own files panel. Press Ctrl+Shift+E again to unsplit; closing one
side gives the whole view to the other.

**Snippets.** Click **⌘ Snippets** at the bottom of the sidebar or press Ctrl+Shift+S. Type to
filter, then Enter or a click types the command into the active tab. Tick *Send to all open tabs*
to run it on every connected server at once. A snippet can span several lines and either run
(press Enter) or stay on the prompt for you to edit. Snippets are stored in `snippets.json`.

Snippets can contain variables. `{{host}}`, `{{user}}`, `{{port}}` and `{{name}}` become the
session's host, user, port and name, separately for each tab, so `ssh-copy-id {{user}}@{{host}}`
works everywhere. `{{?branch}}` asks for a value before sending, once for all tabs, and
`{{?branch:main}}` fills in `main` as a suggestion. Tick *Collect the output in a results list* to run the snippet in the background on the active
server tab, or on every server tab with *Send to all open tabs*. A results list shows each
server's output, exit status and time, and *Copy all* puts everything on the clipboard. Nothing
is typed into the terminals, and local shell tabs are skipped.

Other text in double braces, such as
`docker ps --format '{{.Names}}'`, is sent unchanged.

**Follow the terminal folder.** Tick *Follow terminal folder* at the bottom of the
files panel. For bash and zsh, Gophershell sends a one-line setup at the first prompt of
each connection so the shell reports its folder; the line is hidden from the
terminal. It is off by default because other shells (fish, network devices) would
show it as an error.

### Keyboard shortcuts

| Keys | Action |
|---|---|
| Ctrl+Shift+C / Ctrl+Shift+V | Copy / paste |
| Ctrl+V | Paste, when *Ctrl+V pastes* is on in Settings (off by default: sends ^V to the shell) |
| Ctrl+Shift+F | Find in scrollback (Enter / Shift+Enter: next / previous, Esc: close) |
| Ctrl+Shift+D | Duplicate tab on the same connection |
| Ctrl+Tab / Ctrl+Shift+Tab | Next / previous tab |
| Ctrl+Shift+W | Close the tab |
| Ctrl+Shift+E | Split: a second shell side by side (again to unsplit) |
| Ctrl+Shift+P | Command palette: sessions, tabs, actions, settings, snippets |
| Ctrl+Shift+S | Snippets |
| Ctrl+Shift+B | Type in all tabs at once (again to stop) |
| Ctrl+= / Ctrl+- / Ctrl+0 | Bigger / smaller / default font (also Ctrl + mouse wheel) |
| Esc (while a tab waits to reconnect) | Stop reconnecting |
| Ctrl+Shift+T | New local shell tab (also the `>_` button in the sidebar) |
| Enter (in a closed tab) | Reconnect |
| Double-click a tab | Rename it |
| Esc (in the search box) | Clear the search |

### Settings

The ⚙ button in the sidebar opens the settings. Type in the search box at the top to find a
setting; sections without a match are hidden and matches are highlighted.

- **Appearance**: theme (click a card to preview it; Cancel restores the old one), font from a
  dropdown of the monospace fonts on your computer (each shown in its own face, with a preview),
  size, cursor shape and blink
- **Terminal**: scrollback length, copy on select, Ctrl+V paste, multi-line paste check, renderer
- **Connections**: automatic reconnect, session logs and their folder
- **Files**: open the files panel on connect, follow the terminal folder, what double-clicking a
  file does, editor command
- **Known hosts**: trusted host keys
- **Shortcuts**: every keyboard shortcut
- **Backup**: export and restore, with what each includes
- **Your data**: where your data is stored
- **About**: version, update check, project link

*Unsaved changes* shows next to the buttons until you save or cancel. **Reset to defaults**
fills in the default values; nothing changes until you press Save.

**Paste check.** When you paste several lines and the shell would run them right away, Gophershell
shows the lines and asks first. Shells with bracketed paste (bash 5.1+, zsh, fish) and editors
like vim do not run pasted lines, so there it pastes without asking.

**Update check.** At startup Gophershell asks GitHub for the latest release. When a newer one
exists, a small popup appears in the bottom-right corner. **Update now** downloads the new
version, checks it against the release's SHA-256 checksums, replaces the program file and offers to
restart. When the program's folder is not writable (for example a system-wide install), the popup
links to the release page instead. It sends nothing about you or your sessions. Turn it off
under Settings, About.

Changes apply to open tabs immediately.

The **Standard (DOM)** renderer is the default because the WebGL renderer makes typing
lag under WebKitGTK on Linux. WebGL can be faster for very heavy output, especially on
Windows.

## Where Gophershell keeps its data

| What | Linux | Windows |
|---|---|---|
| Sessions, settings, snippets, known hosts | `~/.config/gophershell/` | `%AppData%\gophershell\` |
| Saved passwords | Secret Service (GNOME Keyring, KWallet) | Windows Credential Manager |

`sessions.json`, `snippets.json` and `settings.json` are plain JSON and safe to copy between
machines; **Export backup…** in Settings puts them in one file. Saved passwords are stored under the service name `gophershell`, keyed by session ID.

**Upgrading from goterm (v0.1).** Gophershell was called goterm before v0.2.0. On first
start it copies your sessions, settings and known hosts from the old `goterm` folder, and
moves saved passwords to the new keyring name the first time each session connects.

## Known limitations

- Drag and drop works through Wails on Windows. On Linux (WebKitGTK, Wayland) it does not
  work yet; use the upload buttons.
- X11 forwarding is for Linux only; there is no X server to forward to on Windows. No VNC, and remote desktop (RDP) is experimental.
- Gophershell runs inside a system webview, so it uses more memory than a native terminal
  (roughly 150–300 MB; not measured since the memory work in the changelog). Settings, Terminal
  has *Use the graphics card*: turn it off to save memory on Windows.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how Gophershell is built
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md): building, testing and releasing
- [CHANGELOG.md](CHANGELOG.md): what changed in each version

## License

[MIT](LICENSE)
