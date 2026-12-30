// The files panel of a tab, with its transfers.

import { EditRemoteFile, EditDiff, StopEdit, ResolveEdit, SftpRename, Write, SftpHome, SftpList, SftpMkdir, SftpRemove, SftpChmod, StartDownload, DownloadInto, PickUpload, UploadPaths, CancelTransfer, CopyToServer, ListConnections } from '../wailsjs/go/main/App';
import { EventsOn, ClipboardSetText } from '../wailsjs/runtime/runtime';
import { $, el, errText, formatSize, icon, joinPath, parentPath, shellQuote } from './util.js';
import { settings, tabs } from './state.js';
import { confirmBox, promptBox, showDialog } from './dialogs.js';
import { menuFromEvent } from './menu.js';
import { saveSettings } from './settings.js';
import { buildLocalPane, LOCAL_DRAG, REMOTE_DRAG } from './localpane.js';
import { virtualList } from './virtual.js';
import { pageTransfers, uploadFromPage } from './dragdrop.js';

// The files panel width is shared by all tabs and remembered between runs.
const SFTP_WIDTH_KEY = 'gophershell.sftpWidth';
try {
    const saved = Number(localStorage.getItem(SFTP_WIDTH_KEY) ?? localStorage.getItem('goterm.sftpWidth'));
    if (saved) document.documentElement.style.setProperty('--sftp-width', `${saved}px`);
} catch {}

function startResize(e) {
    const handle = e.currentTarget;
    const pane = handle.closest('.pane');
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('dragging');
    let width = 0;
    const move = (ev) => {
        const rect = pane.getBoundingClientRect();
        width = Math.round(Math.min(Math.max(rect.right - ev.clientX, 200), rect.width - 300));
        document.documentElement.style.setProperty('--sftp-width', `${width}px`);
    };
    const up = () => {
        handle.classList.remove('dragging');
        handle.removeEventListener('pointermove', move);
        try {
            if (width) localStorage.setItem(SFTP_WIDTH_KEY, String(width));
        } catch {}
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up, { once: true });
}

const LOCAL_PANE_KEY = 'gophershell.localPane';

// The SFTP panel is a lazy directory tree. Folders load their children on first expand;
// `cache` maps a directory path to its entries, `expanded` holds the open folders.
export function buildSftpPanel(tab) {
    const pathInput = el('input', { spellcheck: 'false' });
    const tree = el('div', { class: 'tree', role: 'tree' });
    const listEl = el('div', { class: 'sftp-list' }, tree);
    listEl.style.setProperty('--wails-drop-target', 'drop');
    const transfersEl = el('div', { class: 'transfers' });
    const status = el('div', { class: 'sftp-status' });
    const panel = { root: null, path: null };
    // The local pane shows this computer's folders; items are dragged (or sent with ↑) between the two lists.
    const local = buildLocalPane({
        upload: (paths) => run(() => sendPaths(targetDir(), paths)),
        download: (remotePath, isDir, dir) => run(async () => {
            await DownloadInto(tab.connId, remotePath, isDir, dir);
            local.refresh();
        }),
        remoteDir: () => panel.path,
    });
    let cache = new Map();
    let expanded = new Set();
    let selected = null; // { path, isDir }

    const followBox = el('input', { type: 'checkbox' });
    followBox.checked = settings.followTerminal;
    followBox.addEventListener('change', () => run(async () => {
        await saveSettings({ ...settings, followTerminal: followBox.checked });
        if (!followBox.checked) return;
        if (tab.cwd) panel.follow(tab.cwd);
        else if (tab.followInjected === false && tab.state === 'connected') {
            setStatus('Follows from the next connect (or as soon as the shell reports its folder).');
        }
    }));

    const setStatus = (msg, isError = false) => {
        status.textContent = msg;
        status.classList.toggle('error', isError);
    };
    // Asks before an upload replaces what is already in the folder.
    const replaceOK = async (dir, names) => {
        const there = new Set((await SftpList(tab.connId, dir)).map((e) => e.name));
        const same = names.filter((n) => there.has(n));
        if (!same.length) return true;
        const list = same.slice(0, 8).join('\n') + (same.length > 8 ? `\n… and ${same.length - 8} more` : '');
        return confirmBox('Already there', `${dir} already has:\n\n${list}\n\nReplace files with the same name?`, { okLabel: 'Replace', risky: true });
    };
    const sendPaths = async (dir, paths) => {
        if (!paths?.length) return;
        if (await replaceOK(dir, paths.map((p) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop()))) await UploadPaths(tab.connId, dir, paths);
    };

    // Permissions in octal, such as 644; the listing shows the current ones.
    const chmod = (path) => run(async () => {
        const mode = await promptBox('Permissions', `Octal permissions for ${path}, such as 644 (file) or 755 (script or folder).`, { value: modeOf(path) });
        if (!mode) return;
        await SftpChmod(tab.connId, path, mode.trim());
        await refresh();
    });
    // "-rwxr-xr-x" as "755", or "" when the entry is not listed.
    const modeOf = (path) => {
        const entry = cache.get(parentPath(path))?.find((e) => joinPath(parentPath(path), e.name) === path);
        if (!entry?.mode) return '';
        return entry.mode.slice(-9).match(/.{3}/g).map((t) => (t[0] !== '-' ? 4 : 0) + (t[1] !== '-' ? 2 : 0) + (t[2] !== '-' ? 1 : 0)).join('');
    };

    const run = async (fn) => {
        try {
            await fn();
        } catch (err) {
            setStatus(errText(err), true);
        }
    };

    const loadDir = async (dir) => {
        cache.set(dir, await SftpList(tab.connId, dir));
    };

    // Upload and new folder go into the selected folder, or the selected file's folder.
    const targetDir = () => {
        if (!selected) return panel.path;
        return selected.isDir ? selected.path : parentPath(selected.path);
    };

    // Only the rows on screen are built, so a folder with 100,000 files stays light.
    const list = virtualList(listEl, tree, (item) => (item.note
        ? el('div', { class: 'tree-row muted', style: indent(item.depth) }, item.note)
        : treeRow(item.entry, item.full, item.depth, item.open)));

    const render = () => {
        const items = [];
        const walk = (dir, depth) => {
            for (const entry of cache.get(dir) ?? []) {
                const full = joinPath(dir, entry.name);
                const open = entry.isDir && expanded.has(full);
                items.push({ entry, full, depth, open });
                if (open) {
                    if (cache.has(full)) walk(full, depth + 1);
                    else items.push({ note: 'Loading…', depth: depth + 1 });
                }
            }
        };
        walk(panel.path, 0);
        if (items.length === 0) items.push({ note: 'Empty folder', depth: 0 });
        list.set(items);
    };

    const indent = (depth) => `padding-left: ${8 + depth * 16 + 16}px`;

    const treeRow = (entry, full, depth, open) => {
        const action = (label, title, fn) => el('button', {
            class: 'icon',
            title,
            onclick: (e) => { e.stopPropagation(); fn(); },
        }, label);
        const actions = el('span', { class: 'row-actions' });
        actions.append(action(icon('download'), entry.isDir ? 'Download folder' : 'Download', () => download(full, entry.isDir)));
        actions.append(action(icon('close'), 'Delete', () => remove(full, entry.isDir)));

        const guides = Array.from({ length: depth }, () => el('span', { class: 'guide' }));
        const row = el('div', {
            class: `tree-row ${entry.isDir ? 'dir' : 'file'}${selected?.path === full ? ' selected' : ''}`,
            title: `${entry.mode}  ${full}`,
            'data-path': full,
            onclick: () => {
                selected = { path: full, isDir: entry.isDir };
                if (entry.isDir) toggle(full);
                else render();
            },
            ondblclick: () => (entry.isDir ? setRoot(full) : openFile(full)),
            oncontextmenu: (e) => {
                selected = { path: full, isDir: entry.isDir };
                render();
                menuFromEvent(e, entry.isDir ? dirMenu(full) : fileMenu(full));
            },
        },
            ...guides,
            el('span', { class: `twisty${open ? ' open' : ''}` }, entry.isDir ? '›' : ''),
            icon(entry.isDir ? (open ? 'folderOpen' : 'folder') : 'file'),
            el('span', { class: 'tree-name' }, entry.name),
            el('span', { class: 'tree-size' }, entry.isDir ? '' : formatSize(entry.size)),
            actions,
        );
        // Folders are drop targets: files dropped on one are uploaded into it.
        if (entry.isDir) {
            row.style.setProperty('--wails-drop-target', 'drop');
            acceptLocal(row, full);
        }
        row.draggable = true;
        row.addEventListener('dragstart', (e) => {
            e.dataTransfer.setData(REMOTE_DRAG, JSON.stringify({ path: full, isDir: entry.isDir }));
            e.dataTransfer.effectAllowed = 'copy';
        });
        return row;
    };

    // A local item dropped on a folder row, or on the list, is uploaded there.
    function acceptLocal(node, dir) {
        node.addEventListener('dragover', (e) => {
            if (!e.dataTransfer.types.includes(LOCAL_DRAG)) return;
            e.preventDefault();
            e.stopPropagation();
            node.classList.add('drop-over');
        });
        node.addEventListener('dragleave', () => node.classList.remove('drop-over'));
        node.addEventListener('drop', (e) => {
            const raw = e.dataTransfer.getData(LOCAL_DRAG);
            node.classList.remove('drop-over');
            if (!raw) return;
            e.preventDefault();
            e.stopPropagation();
            const { path } = JSON.parse(raw);
            run(async () => {
                await sendPaths(dir ?? targetDir(), [path]);
            });
        });
    }
    acceptLocal(listEl, null);

    // A closed folder gives its listings back; a big one is read again when it is reopened.
    const forgetBelow = (dir) => {
        const prefix = joinPath(dir, '');
        for (const d of [...cache.keys()]) {
            if (d.startsWith(prefix)) cache.delete(d);
        }
        for (const d of [...expanded]) {
            if (d.startsWith(prefix)) expanded.delete(d);
        }
        if ((cache.get(dir)?.length ?? 0) > 2000) cache.delete(dir);
    };

    const toggle = (dir) => run(async () => {
        if (expanded.has(dir)) {
            expanded.delete(dir);
            forgetBelow(dir);
            render();
            return;
        }
        expanded.add(dir);
        render();
        if (!cache.has(dir)) {
            try {
                await loadDir(dir);
            } catch (err) {
                expanded.delete(dir);
                throw err;
            } finally {
                render();
            }
        }
    });

    const setRoot = (dir) => run(async () => {
        await loadDir(dir);
        panel.path = dir;
        pathInput.value = dir;
        selected = null;
        render();
        setStatus(`${cache.get(dir).length} items`);
    });

    // Reloads the root and every open folder below it; folders that vanished are closed.
    const refresh = async () => {
        const dirs = [panel.path, ...[...expanded].filter((d) => d.startsWith(joinPath(panel.path, '')))];
        cache = new Map();
        await loadDir(panel.path);
        for (const dir of dirs.slice(1)) {
            try {
                await loadDir(dir);
            } catch {
                expanded.delete(dir);
            }
        }
        render();
    };

    const download = (remotePath, isDir) => run(async () => {
        await StartDownload(tab.connId, remotePath, isDir);
    });

    const upload = (dir, folder) => run(async () => {
        await sendPaths(dir, await PickUpload(dir, folder));
    });

    // Types a command into this tab's shell, as if the user typed it.
    const typeCommand = (command) => {
        if (tab.state !== 'connected') return;
        Write(tab.connId, `${command}\r`).catch(() => {});
        tab.term.focus();
    };
    const openInEditor = (path) => typeCommand(`${settings.editorCommand} ${shellQuote(path)}`);
    const editLocally = (path) => run(async () => {
        panel.onEdit(await EditRemoteFile(tab.connId, path));
    });
    const openFile = (path) => {
        if (settings.fileOpen === 'editor') openInEditor(path);
        else if (settings.fileOpen === 'local') editLocally(path);
        else download(path, false);
    };

    const newFolderIn = (dir) => run(async () => {
        const name = await promptBox('New folder', `Create in ${dir}`);
        if (!name) return;
        await SftpMkdir(tab.connId, joinPath(dir, name));
        if (dir !== panel.path) expanded.add(dir);
        await refresh();
    });

    const rename = (path) => run(async () => {
        const name = await promptBox('Rename', path, { value: path.slice(path.lastIndexOf('/') + 1) });
        if (!name || name.includes('/')) return;
        const target = joinPath(parentPath(path), name);
        if (target === path) return;
        await SftpRename(tab.connId, path, target);
        if (expanded.delete(path)) expanded.add(target);
        if (selected?.path === path) selected = { ...selected, path: target };
        await refresh();
    });

    const copyPath = (path) => ClipboardSetText(path);

    const copyToServer = (path, isDir) => run(async () => {
        const choice = await askCopyTarget(path, tab.connId);
        if (!choice) return;
        const { connId, serverName, dir } = choice;
        const name = path.slice(path.lastIndexOf('/') + 1);
        if ((await SftpList(connId, dir)).some((e) => e.name === name)) {
            const message = isDir
                ? `${joinPath(dir, name)} exists on ${serverName}. Copy into it and replace files with the same name?`
                : `Replace ${joinPath(dir, name)} on ${serverName}?`;
            if (!(await confirmBox('Already there', message, { okLabel: 'Replace', risky: true }))) return;
        }
        await CopyToServer(tab.connId, path, isDir, connId, dir);
    });
    // Reloads the tree after a copy from another server landed in it.
    panel.changed = (dir) => {
        if (!visible()) return;
        if (dir !== panel.path) expanded.add(dir);
        run(refresh);
    };

    // "Download to this computer's folder" appears while the local pane is open.
    const toLocalItem = (path, isDir) => (local.path && !local.root.classList.contains('hidden')
        ? [{ label: 'Download to local pane', hint: local.currentDir(), action: () => local.root && run(async () => {
            await DownloadInto(tab.connId, path, isDir, local.currentDir());
            local.refresh();
        }) }]
        : []);

    const fileMenu = (path) => [
        { label: 'Edit locally', hint: settings.localEditor || 'default app', action: () => editLocally(path) },
        { label: 'Open in terminal editor', hint: settings.editorCommand, action: () => openInEditor(path) },
        { label: 'Download…', action: () => download(path, false) },
        ...toLocalItem(path, false),
        { label: 'Copy to server…', action: () => copyToServer(path, false) },
        '-',
        { label: 'Rename…', action: () => rename(path) },
        { label: 'Permissions…', action: () => chmod(path) },
        { label: 'Copy path', action: () => copyPath(path) },
        '-',
        { label: 'Delete', danger: true, action: () => remove(path, false) },
    ];
    const dirMenu = (path) => [
        { label: 'Open', action: () => setRoot(path) },
        { label: 'cd here in terminal', action: () => typeCommand(`cd ${shellQuote(path)}`) },
        '-',
        { label: 'Upload files here…', action: () => upload(path, false) },
        { label: 'Upload folder here…', action: () => upload(path, true) },
        { label: 'New folder here…', action: () => newFolderIn(path) },
        { label: 'Download folder…', action: () => download(path, true) },
        ...toLocalItem(path, true),
        { label: 'Copy to server…', action: () => copyToServer(path, true) },
        '-',
        { label: 'Rename…', action: () => rename(path) },
        { label: 'Permissions…', action: () => chmod(path) },
        { label: 'Copy path', action: () => copyPath(path) },
        '-',
        { label: 'Delete', danger: true, action: () => remove(path, true) },
    ];
    const backgroundMenu = () => [
        { label: 'Refresh', action: () => run(refresh) },
        { label: 'cd here in terminal', action: () => typeCommand(`cd ${shellQuote(panel.path)}`) },
        '-',
        { label: 'Upload files…', action: () => upload(panel.path, false) },
        { label: 'Upload folder…', action: () => upload(panel.path, true) },
        { label: 'New folder…', action: () => newFolderIn(panel.path) },
        '-',
        { label: 'Copy path', action: () => copyPath(panel.path) },
    ];
    listEl.addEventListener('contextmenu', (e) => {
        if (!e.target.closest('.tree-row') && panel.path) menuFromEvent(e, backgroundMenu());
    });

    const remove = (remotePath, isDir) => run(async () => {
        const message = isDir ? `Delete ${remotePath} and everything in it?` : `Delete ${remotePath}?`;
        if (!(await confirmBox(`Delete ${isDir ? 'folder' : 'file'}`, message, { okLabel: 'Delete' }))) return;
        await SftpRemove(tab.connId, remotePath, isDir);
        if (selected?.path === remotePath) selected = null;
        expanded.delete(remotePath);
        await refresh();
        setStatus(`Deleted ${remotePath}`);
    });

    pathInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') setRoot(pathInput.value.trim() || '/');
    });

    const button = (iconName, title, fn) => el('button', { class: 'icon', title, onclick: fn }, icon(iconName));
    panel.root = el('div', { class: 'sftp hidden' },
        el('div', { class: 'splitter', title: 'Drag to resize', onpointerdown: startResize }),
        el('div', { class: 'sftp-header' },
            el('span', { class: 'sftp-title' }, 'Files'),
            button('refresh', 'Refresh', () => run(refresh)),
            button('upload', 'Upload files to selected folder', () => upload(targetDir(), false)),
            button('uploadFolder', 'Upload a folder to selected folder', () => upload(targetDir(), true)),
            button('newFolder', 'New folder in selected folder', () => newFolderIn(targetDir())),
            button('local', 'Show this computer next to the server (drag files between them)', () => toggleLocal()),
            button('close', 'Hide files panel', () => showSftp(tab, false)),
        ),
        el('div', { class: 'sftp-path' },
            button('up', 'Parent folder', () => setRoot(parentPath(panel.path ?? '/'))),
            pathInput,
        ),
        listEl,
        local.root,
        transfersEl,
        el('div', { class: 'sftp-footer' },
            el('label', { class: 'follow', title: 'Show the folder the terminal is in (bash/zsh)' }, followBox, 'Follow terminal folder'),
            status,
        ),
    );

    const toggleLocal = async () => {
        const show = local.root.classList.contains('hidden');
        await local.show(show);
        panel.root.classList.toggle('with-local', show);
        panel.root.querySelector('.sftp-header .icon[title^="Show this"]')?.classList.toggle('on', show);
        try {
            localStorage.setItem(LOCAL_PANE_KEY, show ? '1' : '0');
        } catch {}
    };
    panel.showLocalIfWanted = () => {
        try {
            if (localStorage.getItem(LOCAL_PANE_KEY) === '1' && local.root.classList.contains('hidden')) toggleLocal();
        } catch {}
    };

    const visible = () => !panel.root.classList.contains('hidden') && tab.state === 'connected';

    // ---- transfers ----
    const rows = new Map(); // transfer ID -> { row, bar, text, button, last }
    panel.onTransfer = (tr) => {
        let r = rows.get(tr.id);
        if (!r) {
            r = {
                bar: el('div', { class: 'bar' }),
                text: el('span', { class: 'transfer-text' }),
                button: el('button', { class: 'icon', title: 'Cancel' }, icon('close')),
                last: { done: 0, time: performance.now(), speed: 0 },
            };
            r.button.addEventListener('click', () => {
                if (r.finished) {
                    r.row.remove();
                    rows.delete(tr.id);
                } else if (pageTransfers.has(tr.id)) {
                    pageTransfers.get(tr.id).cancelled = true;
                } else {
                    CancelTransfer(tr.id);
                }
            });
            r.row = el('div', { class: `transfer ${tr.kind}` },
                el('div', { class: 'transfer-line' },
                    el('span', { class: 'transfer-kind' }, { upload: '↑', download: '↓', copy: '⇆' }[tr.kind]),
                    el('span', { class: 'transfer-name', title: `${tr.name} → ${tr.dest}` }, tr.name),
                    r.button,
                ),
                el('div', { class: 'progress' }, r.bar),
                r.text,
            );
            rows.set(tr.id, r);
            transfersEl.append(r.row);
            // Finished transfers that nobody dismissed do not pile up.
            for (const [id, old] of rows) {
                if (rows.size <= 20) break;
                if (old.finished) {
                    old.row.remove();
                    rows.delete(id);
                }
            }
        }

        // Speed: smoothed bytes per second between updates.
        const now = performance.now();
        const dt = (now - r.last.time) / 1000;
        if (dt > 0.05 && tr.done >= r.last.done) {
            const inst = (tr.done - r.last.done) / dt;
            r.last.speed = r.last.speed ? r.last.speed * 0.7 + inst * 0.3 : inst;
            r.last.done = tr.done;
            r.last.time = now;
        }

        const pct = tr.total > 0 ? Math.min(100, (tr.done / tr.total) * 100) : tr.total === 0 ? 100 : 0;
        r.bar.style.width = `${pct}%`;
        r.row.classList.toggle('counting', tr.total < 0);
        r.row.dataset.state = tr.state;
        const files = tr.files > 1 ? ` · ${tr.files} files` : '';
        if (tr.state === 'running') {
            r.text.textContent = tr.total < 0
                ? 'Counting files…'
                : `${formatSize(tr.done)} / ${formatSize(tr.total)}${files} · ${formatSize(Math.round(r.last.speed))}/s`;
            return;
        }

        r.finished = true;
        r.button.title = 'Dismiss';
        if (tr.state === 'done') {
            r.text.textContent = `${{ upload: 'Uploaded', download: 'Saved', copy: 'Copied' }[tr.kind]} ${formatSize(tr.total)}${files} → ${tr.dest}`;
            setTimeout(() => {
                r.row.remove();
                rows.delete(tr.id);
            }, 5000);
            if (tr.kind === 'upload' && visible()) {
                if (tr.dest !== panel.path) expanded.add(tr.dest);
                run(refresh);
            }
        } else {
            r.text.textContent = tr.state === 'cancelled' ? 'Cancelled' : tr.error;
        }
    };

    // ---- files edited locally ----
    // One row per file: it says when the last save was uploaded; ✕ stops.
    const editRows = new Map(); // edit ID -> { row, text }
    panel.onEdit = async (ed) => {
        let r = editRows.get(ed.id);
        if (!r && ed.state === 'closed' && !ed.error) return;
        if (!r) {
            r = { text: el('span', { class: 'transfer-text' }) };
            const stop = el('button', { class: 'icon', title: 'Stop uploading saves', onclick: () => {
                if (r.closed) {
                    r.row.remove();
                    editRows.delete(ed.id);
                } else {
                    StopEdit(ed.id);
                }
            } }, icon('close'));
            r.row = el('div', { class: 'transfer edit' },
                el('div', { class: 'transfer-line' },
                    el('span', { class: 'transfer-kind' }, '✎'),
                    el('span', { class: 'transfer-name', title: ed.path }, ed.name),
                    stop,
                ),
                r.text,
            );
            editRows.set(ed.id, r);
            transfersEl.append(r.row);
        }
        r.row.dataset.state = ed.state;
        const time = ed.saved ? new Date(ed.saved).toLocaleTimeString() : '';
        r.text.textContent = {
            open: ed.error || (time ? `Saved to the server at ${time}. Watching for saves.` : 'Open in your editor. Each save is uploaded.'),
            uploading: 'Uploading…',
            saved: `Saved to the server at ${time}. Watching for saves.`,
            conflict: 'Changed on the server too.',
            error: `Upload failed: ${ed.error}`,
            closed: ed.error || 'Stopped.',
        }[ed.state] ?? ed.state;
        if (ed.state === 'saved' && visible()) run(refresh);
        if (ed.state === 'closed') {
            r.closed = true;
            if (!ed.error) {
                r.row.remove();
                editRows.delete(ed.id);
            }
        }
        if (ed.state === 'conflict') {
            const ok = await askOverwrite(ed);
            ResolveEdit(ed.id, ok);
        }
    };

    // Folder for files dropped at `target`: the folder row under the pointer, else the selected folder.
    panel.dropDir = (target) => target?.closest('.tree-row.dir')?.dataset.path ?? targetDir();
    panel.uploadPaths = (dir, paths) => run(() => sendPaths(dir, paths));
    panel.uploadDropped = (dir, files) => run(async () => {
        if (await replaceOK(dir, [...files].map((x) => x.name))) await uploadFromPage(tab, dir, files);
    });

    panel.open = () => run(async () => {
        if (settings.followTerminal && tab.cwd) await setRoot(tab.cwd);
        else if (panel.path) await refresh();
        else await setRoot(await SftpHome(tab.connId));
    });
    // Called with each folder the shell reports.
    panel.follow = (dir) => {
        if (settings.followTerminal && visible() && dir !== panel.path) setRoot(dir);
    };
    panel.syncFollow = () => {
        followBox.checked = settings.followTerminal;
    };
    // Called on every (re)connect: the old tree may be stale.
    panel.reset = () => {
        panel.path = null;
        cache = new Map();
        expanded = new Set();
        selected = null;
        list.set([]);
        setStatus('');
    };
    // The panel is hidden: its rows leave the page; showing it loads the folder again.
    panel.release = () => list.release();
    return panel;
}

// Asks whether to overwrite the server's changed copy, showing the differences.
// Returns true to overwrite.
async function askOverwrite(ed) {
    let diff = [];
    let problem = '';
    try {
        diff = await EditDiff(ed.id);
    } catch (err) {
        problem = `Cannot show the differences: ${errText(err)}.`;
    }
    const { action } = await showDialog($('#conflict-dialog'), {
        setup: () => {
            $('#conflict-title').textContent = `${ed.name} changed on the server`;
            $('#conflict-message').textContent = problem
                || (diff.length ? 'Red lines are on the server now, green lines are in your copy.' : 'The server\'s copy now has the same text as yours.');
            $('#conflict-diff').replaceChildren(...diff.map((l) => el('div', {
                class: { '+': 'add', '-': 'del', '…': 'gap' }[l.op] ?? '',
            }, l.op === '…' ? `… ${l.text}` : `${l.op === ' ' ? ' ' : l.op} ${l.text}`)));
            $('#conflict-diff').classList.toggle('hidden', diff.length === 0);
            requestAnimationFrame(() => $('#conflict-keep').focus());
        },
    });
    return action === 'overwrite';
}

// Asks which open connection and folder to copy to. Returns null when cancelled.
async function askCopyTarget(path, ownConnId) {
    const connections = await ListConnections();
    const select = $('#copy-conn');
    const input = $('#copy-dir');
    // Each connection starts in its home folder, until a folder is typed.
    let typed = false;
    const suggest = async () => {
        if (typed) return;
        const id = select.value;
        const home = await SftpHome(id).catch(() => '');
        if (!typed && select.value === id) input.value = home;
    };
    const onInput = () => { typed = true; };
    const { action, data } = await showDialog($('#copy-dialog'), {
        setup: () => {
            $('#copy-source').textContent = path;
            select.replaceChildren(...connections.map((c) => el('option', { value: c.id }, c.name)));
            const other = connections.find((c) => c.id !== ownConnId);
            if (other) select.value = other.id;
            input.value = '';
            input.addEventListener('input', onInput);
            select.addEventListener('change', suggest);
            suggest();
        },
        collect: () => {
            input.removeEventListener('input', onInput);
            select.removeEventListener('change', suggest);
            return { connId: select.value, serverName: select.selectedOptions[0]?.textContent, dir: input.value.trim() };
        },
    });
    return action === 'ok' && data.connId && data.dir ? data : null;
}

// Local editing news goes to the files panel of the tab that owns the connection.
EventsOn('edit:update', (ed) => {
    for (const tab of tabs) {
        if (tab.connId === ed.connId) tab.sftp.onEdit(ed);
    }
});

// Transfer progress goes to the files panel of the tab that owns the connection.
EventsOn('transfer:update', (tr) => {
    for (const tab of tabs) {
        if (tab.connId === tr.connId) tab.sftp.onTransfer(tr);
        // Also after a failed copy: some files may have arrived.
        if (tr.kind === 'copy' && tr.state !== 'running' && tab.connId === tr.destConnId) tab.sftp.changed(tr.destDir);
    }
});

export function showSftp(tab, show) {
    if (tab.state !== 'connected') return;
    tab.sftp.root.classList.toggle('hidden', !show);
    tab.sftpBtn.classList.toggle('on', show);
    if (!show) tab.sftp.release();
    if (show) {
        tab.sftp.open();
        tab.sftp.showLocalIfWanted();
    }
    requestAnimationFrame(() => tab.fit.fit());
}

export function toggleSftp(tab) {
    showSftp(tab, tab.sftp.root.classList.contains('hidden'));
}
