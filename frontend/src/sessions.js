// The sidebar: saved sessions, folders, the session dialog and importing.

import { ListSessions, SaveSession, TouchSession, DeleteSession, ScanImports, ImportFile, ImportSessions, ListFolders, CreateFolder, RenameFolder, DeleteFolder, ParseQuickConnect, Platform } from '../wailsjs/go/main/App';
import { ClipboardSetText } from '../wailsjs/runtime/runtime';
import { $, el, errText, icon } from './util.js';
import { tabs, views } from './state.js';
import { alertBox, confirmBox, promptBox, showDialog } from './dialogs.js';
import { menuFromEvent } from './menu.js';
import { openLocalShell, openSession } from './connect.js';
import { setTabColor } from './tabs.js';

// X11 forwarding needs an X server, which only Linux has.
Platform().then((os) => $('#x11-option').classList.toggle('hidden', os !== 'linux')).catch(() => {});

function syncKeyField() {
    const form = $('#session-dialog form');
    const rdp = form.elements.protocol.value === 'rdp';
    const auth = rdp ? 'password' : form.elements.authType.value;
    for (const node of form.querySelectorAll('.ssh-only')) node.classList.toggle('hidden', rdp);
    for (const node of form.querySelectorAll('.rdp-only')) node.classList.toggle('hidden', !rdp);
    $('#remember-label').textContent = rdp ? 'Remember the password in the system keyring (asked on first connect)' : 'Remember password / passphrase in the system keyring';
    $('#session-advanced summary').textContent = rdp ? 'Jump host' : 'Jump host, proxy command, start command, port forwards, agent and X11';
    for (const node of form.querySelectorAll('.key-only')) node.classList.toggle('hidden', auth !== 'key');
    form.querySelector('.secret-only').classList.toggle('hidden', auth === 'agent');
}
$('#session-dialog select[name=authType]').addEventListener('change', syncKeyField);
$('#session-dialog select[name=protocol]').addEventListener('change', (e) => {
    // Follow the type with the port, unless another one was typed.
    const port = e.target.form.elements.port;
    const [from, to] = e.target.value === 'rdp' ? ['22', '3389'] : ['3389', '22'];
    if (port.value === from) port.value = to;
    syncKeyField();
});

// Collapsed sidebar folders are a per-machine view preference.
const COLLAPSED_KEY = 'gophershell.collapsedFolders';
let collapsedFolders = new Set();
try {
    // Falls back to the key used before the rename (goterm v0.1).
    const saved = localStorage.getItem(COLLAPSED_KEY) ?? localStorage.getItem('goterm.collapsedFolders');
    collapsedFolders = new Set(JSON.parse(saved || '[]'));
} catch {}

function saveCollapsedFolders() {
    try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsedFolders]));
    } catch {}
}

export let allSessions = [];
let allFolders = [];

export async function refreshSessions() {
    try {
        [allSessions, allFolders] = await Promise.all([ListSessions(), ListFolders()]);
    } catch (err) {
        await alertBox('Could not load sessions', errText(err));
    }
    renderSessions();
    return allSessions;
}

// Called when a session connects: remembers the time for the Recent section.
export function noteSessionUsed(id) {
    const s = allSessions.find((x) => x.id === id);
    if (!s) return;
    s.lastUsed = Math.floor(Date.now() / 1000);
    renderSessions();
    TouchSession(id).catch(() => {});
}

const RECENT_COUNT = 5;

const parentFolder = (folder) => folder.includes(' / ') ? folder.slice(0, folder.lastIndexOf(' / ')) : '';
const folderName = (folder) => (folder.includes(' / ') ? folder.slice(folder.lastIndexOf(' / ') + 3) : folder);

async function moveSession(session, folder) {
    try {
        await SaveSession({ ...session, folder });
        await refreshSessions();
    } catch (err) {
        await alertBox('Could not move session', errText(err));
    }
}

async function setFavorite(session, favorite) {
    try {
        await SaveSession({ ...session, favorite });
        await refreshSessions();
    } catch (err) {
        await alertBox('Could not change favorite', errText(err));
    }
}

export async function newFolder(parent = '') {
    const name = await promptBox('New folder', parent ? `Inside ${parent}` : 'Use "A / B" for a folder inside another.');
    if (!name) return;
    try {
        await CreateFolder(parent ? `${parent} / ${name}` : name);
        await refreshSessions();
    } catch (err) {
        await alertBox('Could not create folder', errText(err));
    }
}

async function renameFolder(folder) {
    const name = await promptBox('Rename folder', `Rename "${folder}" (use "A / B" to move it inside another folder)`, { value: folder });
    if (!name || name === folder) return;
    try {
        const renamed = await RenameFolder(folder, name);
        if (collapsedFolders.delete(folder)) collapsedFolders.add(renamed);
        saveCollapsedFolders();
        await refreshSessions();
    } catch (err) {
        await alertBox('Could not rename folder', errText(err));
    }
}

async function deleteFolder(folder) {
    const parent = parentFolder(folder);
    const ok = await confirmBox('Delete folder',
        `Delete "${folder}" and its subfolders? Sessions inside are kept and move to ${parent ? `"${parent}"` : 'the top level'}.`,
        { okLabel: 'Delete' });
    if (!ok) return;
    try {
        await DeleteFolder(folder);
        await refreshSessions();
    } catch (err) {
        await alertBox('Could not delete folder', errText(err));
    }
}

function sessionMenu(s) {
    const targets = [{ label: 'Top level', disabled: !s.folder, action: () => moveSession(s, '') }];
    for (const f of allFolders) targets.push({ label: f, disabled: f === s.folder, action: () => moveSession(s, f) });
    return [
        { label: 'Connect', action: () => openSession(s) },
        '-',
        { label: s.favorite ? 'Remove from favorites' : 'Add to favorites', action: () => setFavorite(s, !s.favorite) },
        { label: 'Edit…', action: () => editSession(s) },
        { label: 'Duplicate', action: () => editSession({ ...s, id: '', name: `${s.name} (copy)` }) },
        { label: 'Move to', items: targets },
        { label: 'Copy address', hint: `${s.user}@${s.host}`, action: () => ClipboardSetText(`${s.user}@${s.host}${s.port === (s.protocol === 'rdp' ? 3389 : 22) ? '' : `:${s.port}`}`) },
        '-',
        { label: 'Delete', danger: true, action: () => deleteSession(s) },
    ];
}

const newRdp = (folder = '') => editSession({ id: '', folder, protocol: 'rdp', port: 3389 });

function folderMenu(folder) {
    return [
        { label: 'New session here…', action: () => editSession({ id: '', folder, port: 22, authType: 'auto' }) },
        { label: 'New remote desktop here…', action: () => newRdp(folder) },
        { label: 'New folder inside…', action: () => newFolder(folder) },
        '-',
        { label: 'Rename…', action: () => renameFolder(folder) },
        { label: 'Delete', danger: true, action: () => deleteFolder(folder) },
    ];
}

const listMenu = () => [
    { label: 'New session…', action: () => editSession(null) },
    { label: 'New remote desktop…', action: () => newRdp() },
    { label: 'New folder…', action: () => newFolder() },
    '-',
    { label: 'Import sessions…', action: () => importSessions() },
    { label: 'Local shell', hint: 'Ctrl+Shift+T', action: () => openLocalShell() },
];

// Sessions are dragged onto folders (or the list background) to move them.
const SESSION_DRAG = 'application/x-gophershell-session';

function dropTarget(node, folder) {
    node.addEventListener('dragover', (e) => {
        if (!e.dataTransfer.types.includes(SESSION_DRAG)) return;
        e.preventDefault();
        e.stopPropagation();
        node.classList.add('drop-over');
    });
    node.addEventListener('dragleave', () => node.classList.remove('drop-over'));
    node.addEventListener('drop', (e) => {
        const id = e.dataTransfer.getData(SESSION_DRAG);
        if (!id) return;
        e.preventDefault();
        e.stopPropagation();
        node.classList.remove('drop-over');
        const session = allSessions.find((s) => s.id === id);
        if (session && session.folder !== folder) moveSession(session, folder);
    });
}

// Words in the search box must all appear in the name, folder, user, host or tags.
// A word like "#prod" matches tags only.
function matchingSessions() {
    const words = $('#session-search').value.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return allSessions;
    return allSessions.filter((s) => {
        const tags = (s.tags ?? []).map((t) => t.toLowerCase());
        const text = `${s.name} ${s.folder} ${s.user}@${s.host}:${s.port} ${tags.join(' ')}`.toLowerCase();
        return words.every((w) => (w.startsWith('#') ? w.length > 1 && tags.some((t) => t.startsWith(w.slice(1))) : text.includes(w)));
    });
}

export function renderSessions() {
    const sessions = matchingSessions();
    const searching = $('#session-search').value.trim() !== '';
    const list = $('#session-list');
    const live = new Set([...tabs, ...views].filter((t) => t.state === 'connected' && t.session.id).map((t) => t.session.id));

    const sessionRow = (s, depth) => {
        const row = el('li', {
            tabindex: '0',
            'data-key': `s:${s.id}`,
            onkeydown: (e) => rowKeys(e, () => openSession(s), () => sessionMenu(s)),
            class: `session${live.has(s.id) ? ' live' : ''}`,
            title: `${s.protocol === 'rdp' ? 'Remote desktop: ' : ''}${s.user}@${s.host}:${s.port}${live.has(s.id) ? ' (connected)' : ''}`,
            style: `padding-left: ${8 + depth * 14}px`,
            ...(s.color ? { 'data-color': s.color } : {}),
            draggable: 'true',
            ondblclick: () => openSession(s),
            oncontextmenu: (e) => menuFromEvent(e, sessionMenu(s)),
            ondragstart: (e) => {
                e.dataTransfer.setData(SESSION_DRAG, s.id);
                e.dataTransfer.effectAllowed = 'move';
            },
        },
            icon(s.protocol === 'rdp' ? 'local' : 'server'),
            el('span', { class: 'session-name' }, s.name),
            ...(s.tags ?? []).slice(0, 2).map((t) => el('span', { class: 'tag', title: `Search #${t}`, onclick: (e) => { e.stopPropagation(); searchFor(`#${t}`); } }, t)),
            ...(s.favorite ? [el('span', { class: 'fav-star', title: 'Favorite' }, '★')] : []),
            el('span', { class: 'live-dot' }),
            el('span', { class: 'session-actions' },
                el('button', { class: 'icon', title: 'Connect', onclick: (e) => { e.stopPropagation(); openSession(s); } }, icon('play')),
                el('button', { class: 'icon', title: 'More actions', onclick: (e) => menuFromEvent(e, sessionMenu(s)) }, icon('more')),
            ),
        );
        return row;
    };

    // Folders form a tree from their " / " separated names. While searching, only
    // folders with matching sessions are shown, all open.
    const folders = new Set(searching ? [] : allFolders);
    for (const s of sessions) {
        for (let f = s.folder; f; f = parentFolder(f)) folders.add(f);
    }
    const children = (parent) => [...folders].filter((f) => parentFolder(f) === parent)
        .sort((x, y) => x.localeCompare(y, undefined, { sensitivity: 'base' }));
    const sessionsIn = (folder) => sessions.filter((s) => (s.folder || '') === folder);
    const countIn = (folder) => sessions.filter((s) => s.folder && (s.folder === folder || s.folder.startsWith(`${folder} / `))).length;

    const rows = [];
    // Favorites and recent sessions come first; they are shortcuts, the sessions stay in their folders.
    const addSection = (key, title, glyph, items) => {
        if (!items.length) return;
        const open = !collapsedFolders.has(key);
        rows.push(el('li', {
            class: 'folder section',
            style: 'padding-left: 4px',
            onclick: () => {
                if (open) collapsedFolders.add(key);
                else collapsedFolders.delete(key);
                saveCollapsedFolders();
                renderSessions();
            },
        },
            el('span', { class: `twisty${open ? ' open' : ''}` }, '›'),
            el('span', { class: 'tree-icon section-glyph' }, glyph),
            el('span', { class: 'session-name' }, title),
            el('span', { class: 'folder-count' }, String(items.length)),
        ));
        if (open) rows.push(...items.map((s) => sessionRow(s, 1)));
    };
    if (!searching) {
        const favorites = allSessions.filter((s) => s.favorite);
        addSection('@favorites', 'Favorites', '★', favorites);
        const recent = allSessions.filter((s) => !s.favorite && s.lastUsed)
            .sort((a, b) => b.lastUsed - a.lastUsed).slice(0, RECENT_COUNT);
        addSection('@recent', 'Recent', '↺', recent);
    }
    const addFolder = (folder, depth) => {
        const open = searching || !collapsedFolders.has(folder);
        const row = el('li', {
            tabindex: '0',
            'data-key': `f:${folder}`,
            onkeydown: (e) => rowKeys(e, () => e.target.click(), () => folderMenu(folder)),
            class: 'folder',
            style: `padding-left: ${4 + depth * 14}px`,
            title: folder,
            onclick: () => {
                if (searching) return;
                if (open) collapsedFolders.add(folder);
                else collapsedFolders.delete(folder);
                saveCollapsedFolders();
                renderSessions();
            },
            oncontextmenu: (e) => menuFromEvent(e, folderMenu(folder)),
        },
            el('span', { class: `twisty${open ? ' open' : ''}` }, '›'),
            icon(open ? 'folderOpen' : 'folder'),
            el('span', { class: 'session-name' }, folderName(folder)),
            el('span', { class: 'folder-count' }, String(countIn(folder))),
        );
        dropTarget(row, folder);
        rows.push(row);
        if (!open) return;
        for (const sub of children(folder)) addFolder(sub, depth + 1);
        rows.push(...sessionsIn(folder).map((s) => sessionRow(s, depth + 1)));
    };
    for (const f of children('')) addFolder(f, 0);
    rows.push(...sessionsIn('').map((s) => sessionRow(s, 0)));

    // Drawing the list again must not lose the keyboard's place.
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    list.replaceChildren(...rows);
    if (focused) [...list.children].find((r) => r.dataset.key === focused)?.focus();
    $('#folder-list').replaceChildren(...allFolders.map((f) => el('option', { value: f })));
    if (allSessions.length === 0) {
        list.append(el('li', { class: 'hint' }, 'No sessions yet. Click + to add one, or type user@host above.'));
    } else if (sessions.length === 0) {
        list.append(el('li', { class: 'hint' }, `No match. Press Enter to connect to "${$('#session-search').value.trim()}".`));
    }
}

// Enter opens a row, the menu key or Shift+F10 its menu, arrows move.
function rowKeys(e, open, menu) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter') open();
    else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) menuFromEvent(e, menu());
    else if (e.key === 'ArrowDown') e.target.nextElementSibling?.focus();
    else if (e.key === 'ArrowUp') e.target.previousElementSibling?.focus();
    else return;
    e.preventDefault();
}

function searchFor(text) {
    $('#session-search').value = text;
    renderSessions();
}

// Right-click on the empty part of the list, and dropping a session there moves it to the top level.
$('#session-list').addEventListener('contextmenu', (e) => {
    if (e.target === e.currentTarget || e.target.classList.contains('hint')) menuFromEvent(e, listMenu());
});
dropTarget($('#session-list'), '');
$('#new-folder').addEventListener('click', () => newFolder());

// Search box: typing filters the list. Enter opens the only match, or quick-connects
// when the text looks like an address (user@host, host:port) or matches nothing.
$('#session-search').addEventListener('input', renderSessions);
$('#session-search').addEventListener('keydown', async (e) => {
    const box = e.currentTarget;
    if (e.key === 'Escape') {
        box.value = '';
        renderSessions();
        return;
    }
    if (e.key !== 'Enter') return;
    const text = box.value.trim();
    if (!text) return;
    const matches = matchingSessions();
    const looksLikeAddress = /[@:]/.test(text);
    if (matches.length && !looksLikeAddress) {
        openSession(matches[0]);
    } else {
        try {
            openSession(await ParseQuickConnect(text));
        } catch (err) {
            await alertBox('Quick connect', errText(err));
            return;
        }
    }
    box.value = '';
    renderSessions();
});

// Edits `session`, or creates a new one when it has no id (optionally prefilled).
// Returns the saved session, or null.
// One editable port forward row in the session dialog.
function forwardRow(f = { type: 'local', listenPort: '', host: 'localhost', port: '' }) {
    const row = el('div', { class: 'forward-row' },
        el('select', { class: 'fwd-type', title: 'Direction' },
            el('option', { value: 'local' }, 'Local'),
            el('option', { value: 'remote' }, 'Remote'),
            el('option', { value: 'dynamic' }, 'SOCKS'),
        ),
        el('input', { class: 'fwd-port fwd-listen', type: 'number', min: '1', max: '65535', placeholder: 'port', title: 'Port to listen on' }),
        el('span', {}, '→'),
        el('input', { class: 'fwd-host', placeholder: 'target host', spellcheck: 'false', title: 'Target host' }),
        el('input', { class: 'fwd-port fwd-target', type: 'number', min: '1', max: '65535', placeholder: 'port', title: 'Target port' }),
        el('button', { type: 'button', class: 'icon', title: 'Remove', onclick: () => row.remove() }, icon('close')),
    );
    const type = row.querySelector('.fwd-type');
    type.value = f.type;
    row.querySelector('.fwd-listen').value = f.listenPort || '';
    row.querySelector('.fwd-host').value = f.host || 'localhost';
    row.querySelector('.fwd-target').value = f.port || '';
    // A SOCKS proxy has no fixed target: each client says where to connect.
    const syncType = () => row.classList.toggle('socks', type.value === 'dynamic');
    type.addEventListener('change', syncType);
    syncType();
    return row;
}

$('#add-forward').addEventListener('click', () => {
    const row = forwardRow();
    $('#forward-list').append(row);
    row.querySelector('.fwd-listen').focus();
});

// Rows left completely empty are dropped; half-filled ones go to SaveSession,
// which reports what is wrong.
function collectForwards() {
    return [...document.querySelectorAll('#forward-list .forward-row')].map((row) => ({
        type: row.querySelector('.fwd-type').value,
        listenPort: Number(row.querySelector('.fwd-listen').value) || 0,
        host: row.querySelector('.fwd-host').value.trim(),
        port: Number(row.querySelector('.fwd-target').value) || 0,
    })).filter((f) => f.listenPort || (f.type !== 'dynamic' && f.port));
}

export async function editSession(session) {
    const dlg = $('#session-dialog');
    const form = dlg.querySelector('form');
    const { action, data } = await showDialog(dlg, {
        setup: () => {
            form.reset();
            $('#session-dialog-title').textContent = session?.id ? 'Edit session' : 'New session';
            if (session) {
                for (const key of ['name', 'folder', 'host', 'user', 'port', 'keyPath', 'jumpHost', 'proxyCommand', 'color', 'protocol', 'domain', 'startCommand']) {
                    form.elements[key].value = session[key] ?? '';
                }
                form.elements.authType.value = session.authType || 'auto';
                form.elements.savePassword.checked = Boolean(session.savePassword);
                form.elements.forwardAgent.checked = Boolean(session.forwardAgent);
                form.elements.forwardX11.checked = Boolean(session.forwardX11);
                form.elements.favorite.checked = Boolean(session.favorite);
                form.elements.tags.value = (session.tags ?? []).join(', ');
            }
            const forwards = session?.forwards ?? [];
            $('#forward-list').replaceChildren(...forwards.map((f) => forwardRow(f)));
            $('#session-advanced').open = Boolean(session?.jumpHost || session?.startCommand || session?.proxyCommand || forwards.length || session?.forwardAgent || session?.forwardX11);
            $('#jump-list').replaceChildren(...allSessions
                .filter((s) => s.id !== session?.id && s.protocol !== 'rdp')
                .map((s) => el('option', { value: `${s.user}@${s.host}:${s.port}` }, s.name)));
            syncKeyField();
        },
        collect: () => ({
            name: form.elements.name.value,
            protocol: form.elements.protocol.value,
            domain: form.elements.domain.value,
            folder: form.elements.folder.value,
            host: form.elements.host.value,
            user: form.elements.user.value,
            port: form.elements.port.value,
            authType: form.elements.authType.value,
            keyPath: form.elements.keyPath.value,
            jumpHost: form.elements.jumpHost.value,
            startCommand: form.elements.startCommand.value,
            proxyCommand: form.elements.proxyCommand.value,
            forwards: collectForwards(),
            forwardAgent: form.elements.forwardAgent.checked,
            forwardX11: form.elements.forwardX11.checked,
            color: form.elements.color.value,
            favorite: form.elements.favorite.checked,
            tags: form.elements.tags.value.split(',').map((t) => t.trim()).filter(Boolean),
            savePassword: form.elements.savePassword.checked && (form.elements.protocol.value === 'rdp' || form.elements.authType.value !== 'agent'),
        }),
    });
    if (action !== 'save') return null;

    try {
        const saved = await SaveSession({ resolution: session?.resolution ?? '', ...data, id: session?.id ?? '', port: Number(data.port) || 22 });
        // Open tabs of the session take the new colour now, the rest on reconnect.
        for (const t of [...tabs, ...views]) {
            if (saved.id && t.session.id === saved.id) setTabColor(t, saved.color);
        }
        await refreshSessions();
        return saved;
    } catch (err) {
        await alertBox('Could not save session', errText(err));
        return null;
    }
}

async function deleteSession(session) {
    if (!(await confirmBox('Delete session', `Delete "${session.name}"?`, { okLabel: 'Delete' }))) return;
    try {
        await DeleteSession(session.id);
        await refreshSessions();
    } catch (err) {
        await alertBox('Could not delete session', errText(err));
    }
}

$('#new-session').addEventListener('click', () => editSession(null));

const authLabels = { password: 'password', key: 'key', agent: 'ssh-agent' };

$('#import-file').addEventListener('click', () => $('#import-dialog').close('file'));

// Shows the scan result and returns { action, data: chosen sessions }.
function showImportDialog(scan) {
    const list = $('#import-list');
    const groups = new Map();
    scan.candidates.forEach((c, i) => {
        if (!groups.has(c.source)) groups.set(c.source, []);
        groups.get(c.source).push([c, i]);
    });
    const fresh = scan.candidates.filter((c) => !c.exists && !c.duplicate);

    const sections = [...groups].map(([source, items]) => el('section', {},
        el('h3', {}, `${source} (${items.length})`),
        el('ul', {}, ...items.map(([c, i]) => {
            const s = c.session;
            const box = el('input', { type: 'checkbox', 'data-index': i });
            box.checked = !c.exists && !c.duplicate;
            box.disabled = c.exists;
            const details = [`${s.user}@${s.host}:${s.port}`, s.protocol === 'rdp' ? 'remote desktop' : authLabels[s.authType] ?? s.authType];
            if (s.keyPath) details.push(s.keyPath);
            if (c.exists) details.push('already saved');
            else if (c.duplicate) details.push('duplicate');
            return el('li', {}, el('label', {}, box,
                el('span', {},
                    el('b', {}, s.name),
                    el('span', { class: 'detail' }, details.join(' · ')),
                    c.note ? el('span', { class: 'detail warn' }, c.note) : '',
                ),
            ));
        })),
    ));

    const sources = scan.sources.map((src) => {
        const state = src.error ? `error: ${src.error}` : src.found ? `${src.count} session(s)` : 'not found';
        return el('li', { class: src.error ? 'warn' : src.found ? '' : 'muted' }, `${src.name} — ${src.path} — ${state}`);
    });

    return showDialog($('#import-dialog'), {
        setup: () => {
            list.replaceChildren(...sections);
            $('#import-sources').replaceChildren(...sources);
            $('#import-sources-box').open = scan.candidates.length === 0;
            $('#import-message').textContent = scan.candidates.length === 0
                ? 'No sessions found. Use "From file…" for a portable MobaXterm.ini, .rdp files or another config file.'
                : fresh.length
                    ? `Found ${fresh.length} new session(s). Select the ones to add.`
                    : 'All found sessions are already saved.';
            $('#import-ok').disabled = fresh.length === 0;
        },
        collect: () => [...list.querySelectorAll('input:checked')]
            .map((box) => scan.candidates[Number(box.dataset.index)].session),
    });
}

// Imports from OpenSSH config, MobaXterm.ini, .rdp files, Remmina and Windows' registry.
// On startup the dialog only opens when there are sessions not saved yet.
export async function importSessions({ startup = false } = {}) {
    let scan;
    try {
        scan = await ScanImports();
    } catch (err) {
        if (!startup) await alertBox('Could not scan for sessions', errText(err));
        return;
    }
    // Remote desktops alone do not bring the dialog up: old connections would at every start.
    if (startup && !scan.candidates.some((c) => !c.exists && !c.duplicate && c.session.protocol !== 'rdp')) return;

    for (;;) {
        const { action, data: chosen } = await showImportDialog(scan);
        if (action === 'file') {
            try {
                const fromFile = await ImportFile();
                if (fromFile.sources.length > 0) scan = fromFile;
            } catch (err) {
                await alertBox('Could not read file', errText(err));
            }
            continue;
        }
        if (action !== 'ok' || chosen.length === 0) return;
        try {
            await ImportSessions(chosen);
        } catch (err) {
            await alertBox('Import failed', errText(err));
        }
        await refreshSessions();
        return;
    }
}

$('#import-sessions').addEventListener('click', () => importSessions());
