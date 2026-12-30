// The local pane of the files panel: this computer's folders next to the server's,
// for dragging files between them.

import { LocalHome, LocalList, LocalMkdir } from '../wailsjs/go/main/App';
import { el, errText, formatSize, icon } from './util.js';
import { promptBox } from './dialogs.js';
import { menuFromEvent } from './menu.js';
import { virtualList } from './virtual.js';

// Drag payloads: a local row carries LOCAL_DRAG, a remote row REMOTE_DRAG (JSON).
export const LOCAL_DRAG = 'application/x-gophershell-local';
export const REMOTE_DRAG = 'application/x-gophershell-remote';

const sepOf = (p) => (p.includes('\\') && !p.includes('/') ? '\\' : '/');

export function joinLocal(dir, name) {
    const sep = sepOf(dir);
    return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

export function parentLocal(dir) {
    const sep = sepOf(dir);
    const trimmed = dir.length > 1 ? dir.replace(/[\\/]+$/, '') : dir;
    const idx = trimmed.lastIndexOf(sep);
    if (idx < 0) return dir;
    if (idx === 0) return sep;
    // "C:\foo" -> "C:\"
    if (sep === '\\' && /^[A-Za-z]:$/.test(trimmed.slice(0, idx))) return trimmed.slice(0, idx + 1);
    return trimmed.slice(0, idx);
}

// hooks: upload(paths, remoteDir?) sends local paths to the server; download(remote, localDir)
// fetches a dragged remote item; remoteDir() is the remote folder uploads go to by default.
export function buildLocalPane({ upload, download, remoteDir }) {
    const pathInput = el('input', { spellcheck: 'false' });
    const rowsEl = el('div');
    const list = el('div', { class: 'local-list' }, rowsEl);
    const status = el('div', { class: 'sftp-status' });
    const pane = { root: null, path: null };
    let entries = [];

    const setStatus = (msg, isError = false) => {
        status.textContent = msg;
        status.classList.toggle('error', isError);
    };

    // Only the rows on screen are built (see virtual.js).
    const rows = virtualList(list, rowsEl, (entry) => (entry.note ? el('div', { class: 'tree-row muted' }, entry.note) : buildRow(entry)));
    const render = () => rows.set(entries.length ? entries : [{ note: 'Empty folder' }]);

    const buildRow = (entry) => {
        const full = joinLocal(pane.path, entry.name);
        const row = el('div', {
            class: `tree-row ${entry.isDir ? 'dir' : 'file'}`,
            title: `${entry.mode}  ${full}`,
            draggable: 'true',
            'data-path': full,
            ondblclick: () => entry.isDir && open(full),
            oncontextmenu: (e) => menuFromEvent(e, [
                ...(entry.isDir ? [{ label: 'Open', action: () => open(full) }] : []),
                { label: 'Upload to server', hint: remoteDir() ?? '', action: () => upload([full]) },
                '-',
                { label: 'New folder here…', action: () => newFolder() },
                { label: 'Refresh', action: () => open(pane.path) },
            ]),
            ondragstart: (e) => {
                e.dataTransfer.setData(LOCAL_DRAG, JSON.stringify({ path: full, isDir: entry.isDir }));
                e.dataTransfer.effectAllowed = 'copy';
            },
        },
            el('span', { class: 'twisty' }),
            icon(entry.isDir ? 'folder' : 'file'),
            el('span', { class: 'tree-name' }, entry.name),
            el('span', { class: 'tree-size' }, entry.isDir ? '' : formatSize(entry.size)),
            el('span', { class: 'row-actions' },
                el('button', { class: 'icon', title: 'Upload to the server', onclick: (e) => { e.stopPropagation(); upload([full]); } }, icon('up')),
            ),
        );
        if (entry.isDir) acceptRemote(row, full);
        return row;
    };

    // A remote item dropped on a folder row, or on the list, is downloaded there.
    function acceptRemote(node, dir) {
        node.addEventListener('dragover', (e) => {
            if (!e.dataTransfer.types.includes(REMOTE_DRAG)) return;
            e.preventDefault();
            e.stopPropagation();
            node.classList.add('drop-over');
        });
        node.addEventListener('dragleave', () => node.classList.remove('drop-over'));
        node.addEventListener('drop', (e) => {
            const raw = e.dataTransfer.getData(REMOTE_DRAG);
            node.classList.remove('drop-over');
            if (!raw) return;
            e.preventDefault();
            e.stopPropagation();
            const { path, isDir } = JSON.parse(raw);
            download(path, isDir, dir ?? pane.path);
        });
    }
    list.addEventListener('contextmenu', (e) => {
        if (e.target === list || e.target === rowsEl) {
            menuFromEvent(e, [
                { label: 'New folder…', action: () => newFolder() },
                { label: 'Refresh', action: () => open(pane.path) },
            ]);
        }
    });

    async function open(dir) {
        try {
            entries = await LocalList(dir);
            pane.path = dir;
            pathInput.value = dir;
            render();
            setStatus(`${entries.length} items`);
        } catch (err) {
            setStatus(errText(err), true);
        }
    }

    async function newFolder() {
        const name = await promptBox('New local folder', `Create in ${pane.path}`);
        if (!name || /[\\/]/.test(name)) return;
        try {
            await LocalMkdir(joinLocal(pane.path, name));
            await open(pane.path);
        } catch (err) {
            setStatus(errText(err), true);
        }
    }

    pathInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && pathInput.value.trim()) open(pathInput.value.trim());
    });
    acceptRemote(list, null); // dropping on the empty part uses the current folder

    const button = (iconName, title, fn) => el('button', { class: 'icon', title, onclick: fn }, icon(iconName));
    pane.root = el('div', { class: 'local-pane hidden' },
        el('div', { class: 'sftp-header' },
            el('span', { class: 'sftp-title' }, 'This computer'),
            button('refresh', 'Refresh', () => open(pane.path)),
            button('newFolder', 'New folder', () => newFolder()),
        ),
        el('div', { class: 'sftp-path' },
            button('up', 'Parent folder', () => open(parentLocal(pane.path))),
            pathInput,
        ),
        list,
        status,
    );

    // The first time the pane is shown it opens the home folder.
    pane.show = async (show) => {
        pane.root.classList.toggle('hidden', !show);
        if (!show) rows.release();
        if (show && !pane.path) await open(await LocalHome().catch(() => '/'));
        else if (show) render();
    };
    pane.currentDir = () => pane.path;
    pane.refresh = () => pane.path && open(pane.path);
    return pane;
}
