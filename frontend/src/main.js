import '@xterm/xterm/css/xterm.css';
import './style.css';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { THEMES, resolveTheme, applyUiTheme, onSystemThemeChange } from './themes.js';
import { WebglAddon } from '@xterm/addon-webgl';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import {
    ListSessions, SaveSession, DeleteSession,
    ScanImports, ImportFile, ImportSessions, ListFolders, CreateFolder, RenameFolder, DeleteFolder, SftpRename, Duplicate, RememberSecret, ParseQuickConnect, Version, StartLocalShell, ConfigFolder, OpenConfigFolder, OpenURL, GetSettings, SaveSettings, DefaultSettings, CheckUpdate, InstallUpdate, ListFonts, StartLog, OpenLogFolder, TakeNotices, SetJumpSecret, AnswerAuthPrompt, ListKnownHosts, RemoveKnownHost, TrustChangedHostKey, ExportBackup, OpenBackup, RestoreBackup, RestartApp, ListSnippets, SaveSnippet, DeleteSnippet,
    Connect, StartShell, Write, Resize, Disconnect, ConfirmHostKey,
    SftpHome, SftpList, SftpMkdir, SftpRemove, StartDownload, StartUpload, UploadPaths, CancelTransfer, UploadChunk, SftpMkdirAll,
} from '../wailsjs/go/main/App';
import { EventsOn, EventsOff, ClipboardGetText, ClipboardSetText, BrowserOpenURL, OnFileDrop, CanResolveFilePaths } from '../wailsjs/runtime/runtime';

const $ = (sel) => document.querySelector(sel);

function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (key === 'class') node.className = value;
        else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
}

function binToBytes(bin) {
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
}

function errText(err) {
    return String(err?.message ?? err);
}

// ---------- Dialogs ----------

// Dialogs open one at a time. `setup` fills the dialog when its turn comes;
// `collect` reads its fields on close, before the next queued dialog reuses them.
let dialogQueue = Promise.resolve();

function showDialog(dlg, { setup, collect } = {}) {
    const run = () => new Promise((resolve) => {
        setup?.();
        dlg.returnValue = '';
        dlg.addEventListener('close', () => resolve({ action: dlg.returnValue, data: collect?.() }), { once: true });
        dlg.showModal();
    });
    const result = dialogQueue.then(run);
    dialogQueue = result.catch(() => {});
    return result;
}

// `risky` focuses Cancel, so pressing Enter does not confirm by accident.
async function confirmBox(title, message, { okLabel = 'OK', cancel = true, risky = false } = {}) {
    const { action } = await showDialog($('#confirm-dialog'), {
        setup: () => {
            $('#confirm-title').textContent = title;
            $('#confirm-message').textContent = message;
            $('#confirm-ok').textContent = okLabel;
            $('#confirm-cancel').classList.toggle('hidden', !cancel);
            if (risky) requestAnimationFrame(() => $('#confirm-cancel').focus());
        },
    });
    return action === 'ok';
}

// Cancel buttons are type="button" so Enter submits the primary button instead.
for (const btn of document.querySelectorAll('dialog [data-cancel]')) {
    btn.addEventListener('click', () => btn.closest('dialog').close('cancel'));
}

const alertBox =(title, message) => confirmBox(title, message, { cancel: false });

// Returns the entered text, or null when cancelled.
async function promptBox(title, message, { password = false, value = '' } = {}) {
    const result = await promptDialog(title, message, { password, value });
    return result ? result.value : null;
}

// Asks for a password or passphrase with a "Remember" checkbox.
// Returns { value, remember }, or null when cancelled.
function promptSecret(title, message, rememberDefault) {
    return promptDialog(title, message, { password: true, remember: rememberDefault });
}

// `remember` undefined hides the checkbox.
async function promptDialog(title, message, { password = false, remember, value = '' } = {}) {
    const dlg = $('#prompt-dialog');
    const input = dlg.querySelector('input[name=value]');
    const box = $('#prompt-remember');
    const { action, data } = await showDialog(dlg, {
        setup: () => {
            $('#prompt-title').textContent = title;
            $('#prompt-message').textContent = message;
            input.type = password ? 'password' : 'text';
            input.value = value;
            $('#prompt-remember-row').classList.toggle('hidden', remember === undefined);
            box.checked = Boolean(remember);
            requestAnimationFrame(() => {
                input.focus();
                input.select();
            });
        },
        collect: () => {
            const value = input.value;
            input.value = '';
            return { value, remember: box.checked };
        },
    });
    return action === 'ok' ? data : null;
}

// ---------- Context menus ----------
//
// showMenu(x, y, items): items are { label, action, hint?, danger?, disabled?, items? }
// or '-' for a separator. An item with `items` opens a submenu on hover.

let openMenu = null;

function closeMenu() {
    openMenu?.remove();
    openMenu = null;
}

function buildMenu(items) {
    const menu = el('div', { class: 'menu', role: 'menu' });
    for (const item of items) {
        if (item === '-') {
            menu.append(el('div', { class: 'menu-sep' }));
            continue;
        }
        const row = el('div', {
            class: `menu-item${item.danger ? ' danger' : ''}${item.disabled ? ' disabled' : ''}`,
            role: 'menuitem',
        },
            el('span', { class: 'menu-label' }, item.label),
            item.hint ? el('span', { class: 'menu-hint' }, item.hint) : '',
            item.items ? el('span', { class: 'menu-arrow' }, '›') : '',
        );
        if (item.items) {
            row.addEventListener('mouseenter', () => {
                if (row.querySelector(':scope > .menu')) return;
                const sub = buildMenu(item.items);
                sub.classList.add('submenu');
                row.append(sub);
                if (sub.getBoundingClientRect().right > window.innerWidth) sub.classList.add('left');
            });
            row.addEventListener('mouseleave', () => row.querySelector(':scope > .menu')?.remove());
        } else if (!item.disabled) {
            row.addEventListener('click', (e) => {
                e.stopPropagation();
                closeMenu();
                item.action();
            });
        }
        menu.append(row);
    }
    return menu;
}

function showMenu(x, y, items) {
    closeMenu();
    const menu = buildMenu(items);
    document.body.append(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(x, window.innerWidth - rect.width - 4)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - rect.height - 4)}px`;
    openMenu = menu;
}

// Opens a menu at the mouse for a contextmenu event, or under a button.
function menuFromEvent(e, items) {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'contextmenu') showMenu(e.clientX, e.clientY, items);
    else {
        const r = e.currentTarget.getBoundingClientRect();
        showMenu(r.left, r.bottom + 2, items);
    }
}

document.addEventListener('mousedown', (e) => {
    if (openMenu && !openMenu.contains(e.target)) closeMenu();
}, true);
document.addEventListener('keydown', (e) => e.key === 'Escape' && closeMenu());
window.addEventListener('blur', closeMenu);
window.addEventListener('resize', closeMenu);

// ---------- Sessions ----------

function syncKeyField() {
    const form = $('#session-dialog form');
    const auth = form.elements.authType.value;
    form.querySelector('.key-only').classList.toggle('hidden', auth !== 'key');
    form.querySelector('.secret-only').classList.toggle('hidden', auth === 'agent');
}
$('#session-dialog select[name=authType]').addEventListener('change', syncKeyField);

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

let allSessions = [];
let allFolders = [];

async function refreshSessions() {
    try {
        [allSessions, allFolders] = await Promise.all([ListSessions(), ListFolders()]);
    } catch (err) {
        await alertBox('Could not load sessions', errText(err));
    }
    renderSessions();
    return allSessions;
}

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

async function newFolder(parent = '') {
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
        { label: 'Edit…', action: () => editSession(s) },
        { label: 'Duplicate', action: () => editSession({ ...s, id: '', name: `${s.name} (copy)` }) },
        { label: 'Move to', items: targets },
        { label: 'Copy address', hint: `${s.user}@${s.host}`, action: () => ClipboardSetText(`${s.user}@${s.host}${s.port === 22 ? '' : `:${s.port}`}`) },
        '-',
        { label: 'Delete', danger: true, action: () => deleteSession(s) },
    ];
}

function folderMenu(folder) {
    return [
        { label: 'New session here…', action: () => editSession({ id: '', folder, port: 22, authType: 'auto' }) },
        { label: 'New folder inside…', action: () => newFolder(folder) },
        '-',
        { label: 'Rename…', action: () => renameFolder(folder) },
        { label: 'Delete', danger: true, action: () => deleteFolder(folder) },
    ];
}

const listMenu = () => [
    { label: 'New session…', action: () => editSession(null) },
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

// Words in the search box must all appear in the name, folder, user or host.
function matchingSessions() {
    const words = $('#session-search').value.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return allSessions;
    return allSessions.filter((s) => {
        const text = `${s.name} ${s.folder} ${s.user}@${s.host}:${s.port}`.toLowerCase();
        return words.every((w) => text.includes(w));
    });
}

function renderSessions() {
    const sessions = matchingSessions();
    const searching = $('#session-search').value.trim() !== '';
    const list = $('#session-list');
    const live = new Set([...tabs].filter((t) => t.state === 'connected' && t.session.id).map((t) => t.session.id));

    const sessionRow = (s, depth) => {
        const row = el('li', {
            class: `session${live.has(s.id) ? ' live' : ''}`,
            title: `${s.user}@${s.host}:${s.port}${live.has(s.id) ? ' (connected)' : ''}`,
            style: `padding-left: ${8 + depth * 14}px`,
            draggable: 'true',
            ondblclick: () => openSession(s),
            oncontextmenu: (e) => menuFromEvent(e, sessionMenu(s)),
            ondragstart: (e) => {
                e.dataTransfer.setData(SESSION_DRAG, s.id);
                e.dataTransfer.effectAllowed = 'move';
            },
        },
            icon('server'),
            el('span', { class: 'session-name' }, s.name),
            el('span', { class: 'live-dot' }),
            el('span', { class: 'session-actions' },
                el('button', { class: 'icon', title: 'Connect', onclick: (e) => { e.stopPropagation(); openSession(s); } }, '▶'),
                el('button', { class: 'icon', title: 'More actions', onclick: (e) => menuFromEvent(e, sessionMenu(s)) }, '⋯'),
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
    const addFolder = (folder, depth) => {
        const open = searching || !collapsedFolders.has(folder);
        const row = el('li', {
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

    list.replaceChildren(...rows);
    $('#folder-list').replaceChildren(...allFolders.map((f) => el('option', { value: f })));
    if (allSessions.length === 0) {
        list.append(el('li', { class: 'hint' }, 'No sessions yet. Click + to add one, or type user@host above.'));
    } else if (sessions.length === 0) {
        list.append(el('li', { class: 'hint' }, `No match. Press Enter to connect to "${$('#session-search').value.trim()}".`));
    }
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
        el('button', { type: 'button', class: 'icon', title: 'Remove', onclick: () => row.remove() }, '✕'),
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

async function editSession(session) {
    const dlg = $('#session-dialog');
    const form = dlg.querySelector('form');
    const { action, data } = await showDialog(dlg, {
        setup: () => {
            form.reset();
            $('#session-dialog-title').textContent = session?.id ? 'Edit session' : 'New session';
            if (session) {
                for (const key of ['name', 'folder', 'host', 'user', 'port', 'authType', 'keyPath', 'jumpHost']) {
                    form.elements[key].value = session[key] ?? '';
                }
                form.elements.savePassword.checked = Boolean(session.savePassword);
            }
            const forwards = session?.forwards ?? [];
            $('#forward-list').replaceChildren(...forwards.map((f) => forwardRow(f)));
            $('#session-advanced').open = Boolean(session?.jumpHost || forwards.length);
            $('#jump-list').replaceChildren(...allSessions
                .filter((s) => s.id !== session?.id)
                .map((s) => el('option', { value: `${s.user}@${s.host}:${s.port}` }, s.name)));
            syncKeyField();
        },
        collect: () => ({
            name: form.elements.name.value,
            folder: form.elements.folder.value,
            host: form.elements.host.value,
            user: form.elements.user.value,
            port: form.elements.port.value,
            authType: form.elements.authType.value,
            keyPath: form.elements.keyPath.value,
            jumpHost: form.elements.jumpHost.value,
            forwards: collectForwards(),
            savePassword: form.elements.savePassword.checked && form.elements.authType.value !== 'agent',
        }),
    });
    if (action !== 'save') return null;

    try {
        const saved = await SaveSession({ ...data, id: session?.id ?? '', port: Number(data.port) || 22 });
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
            const details = [`${s.user}@${s.host}:${s.port}`, authLabels[s.authType] ?? s.authType];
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
                ? 'No sessions found. Use "From file…" for a portable MobaXterm.ini or another config file.'
                : fresh.length
                    ? `Found ${fresh.length} new session(s). Select the ones to add.`
                    : 'All found sessions are already saved.';
            $('#import-ok').disabled = fresh.length === 0;
        },
        collect: () => [...list.querySelectorAll('input:checked')]
            .map((box) => scan.candidates[Number(box.dataset.index)].session),
    });
}

// Imports from OpenSSH config, MobaXterm.ini and PuTTY (Windows).
// On startup the dialog only opens when there are sessions not saved yet.
async function importSessions({ startup = false } = {}) {
    let scan;
    try {
        scan = await ScanImports();
    } catch (err) {
        if (!startup) await alertBox('Could not scan for sessions', errText(err));
        return;
    }
    if (startup && !scan.candidates.some((c) => !c.exists && !c.duplicate)) return;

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

// ---------- Settings ----------

let settings = {
    theme: 'gopher-dark',
    cursorStyle: 'block',
    cursorBlink: true,
    renderer: 'dom',
    fontFamily: 'monospace',
    fontSize: 14,
    scrollback: 3000,
    filesOnConnect: true,
    copyOnSelect: false,
    followTerminal: false,
    fileOpen: 'download',
    editorCommand: 'vim',
    ctrlVPaste: false,
    confirmMultilinePaste: true,
    checkUpdates: true,
    autoReconnect: true,
    logSessions: false,
    logFolder: '',
};

async function loadSettings() {
    try {
        settings = await GetSettings();
    } catch (err) {
        await alertBox('Could not load settings', `${errText(err)}\n\nUsing defaults.`);
    }
    applyTheme(settings.theme);
}

// Applies a theme to the app and every terminal. `id` may be "system".
function applyTheme(id) {
    const theme = resolveTheme(id);
    applyUiTheme(theme);
    for (const tab of tabs) tab.term.options.theme = theme.term;
}

onSystemThemeChange(() => settings.theme === 'system' && applyTheme('system'));

// Applies settings to every open tab without reconnecting.
function applySettings() {
    applyTheme(settings.theme);
    for (const tab of tabs) {
        tab.term.options.cursorStyle = settings.cursorStyle;
        tab.term.options.cursorBlink = settings.cursorBlink;
        tab.term.options.fontFamily = settings.fontFamily;
        tab.term.options.fontSize = settings.fontSize;
        tab.term.options.scrollback = settings.scrollback;
        setRenderer(tab, settings.renderer);
        tab.sftp.syncFollow();
        if (paneShown(tab)) requestAnimationFrame(() => tab.fit.fit());
    }
}

const VALUE_FIELDS = ['theme', 'cursorStyle', 'renderer', 'fontFamily', 'fontSize', 'scrollback', 'fileOpen', 'editorCommand', 'logFolder'];
const CHECK_FIELDS = ['cursorBlink', 'filesOnConnect', 'copyOnSelect', 'followTerminal', 'ctrlVPaste', 'confirmMultilinePaste', 'checkUpdates', 'autoReconnect', 'logSessions'];

function fillSettingsForm(form, values) {
    for (const key of VALUE_FIELDS) form.elements[key].value = values[key];
    for (const key of CHECK_FIELDS) form.elements[key].checked = values[key];
    renderThemeGrid(values.theme);
    syncFontPicker();
}

// ---------- Font picker ----------

// The picker lists the monospace fonts installed on this computer, each drawn
// in its own face. Picking one stores `"Name", monospace` in the font list
// field; "Default" stores the built-in list.
let defaultFontStack = '';
let monoFonts = null; // cached after the first look

// monospaceFonts keeps the installed fonts whose letters all have one width.
// A font is installed when text in it measures the same with a sans-serif and
// a serif fallback behind it (so neither fallback was used).
function monospaceFonts(names) {
    const ctx = document.createElement('canvas').getContext('2d');
    const width = (font, text) => {
        ctx.font = `20px ${font}`;
        return ctx.measureText(text).width;
    };
    const sample = 'mmmmmmmmmmlli10OW';
    return names.filter((name) => {
        const face = `"${name.replace(/"/g, '')}"`;
        if (Math.abs(width(`${face}, sans-serif`, sample) - width(`${face}, serif`, sample)) > 0.5) return false;
        return Math.abs(width(`${face}, serif`, 'iiiiiiiiii') - width(`${face}, serif`, 'MMMMMMMMMM')) < 0.5;
    });
}

async function loadFonts() {
    if (!defaultFontStack) defaultFontStack = (await DefaultSettings()).fontFamily;
    if (!monoFonts) {
        try {
            monoFonts = monospaceFonts(await ListFonts() ?? []);
        } catch {
            monoFonts = [];
        }
    }
}

const fontStackFor = (name) => (name === null ? defaultFontStack : `"${name}", monospace`);

// firstFont names the font a stack starts with, or null for the default stack.
function firstFont(stack) {
    if (!stack || stack === defaultFontStack) return null;
    return stack.split(',')[0].trim().replace(/^["']|["']$/g, '');
}

function syncFontPicker() {
    const form = $('#settings-dialog form');
    const stack = form.elements.fontFamily.value;
    const name = firstFont(stack);
    const label = $('#font-picker-name');
    label.textContent = name === null ? 'Default (JetBrains Mono and fallbacks)' : name;
    label.style.fontFamily = stack || defaultFontStack;
    // A list the picker cannot show as one font stays visible in the custom field.
    const custom = name !== null && stack !== fontStackFor(name);
    if (custom) $('#font-custom').open = true;
    renderFontPreview();
}

function renderFontPreview() {
    const form = $('#settings-dialog form');
    const t = resolveTheme(form.elements.theme.value).term;
    const box = $('#font-preview');
    box.style.fontFamily = form.elements.fontFamily.value || defaultFontStack;
    box.style.fontSize = `${Number(form.elements.fontSize.value) || 14}px`;
    box.style.background = t.background;
    box.style.color = t.foreground;
    box.replaceChildren(
        el('span', { style: `color:${t.green ?? '#0dbc79'}` }, 'deploy@web-01'), ':~$ ls -la\n',
        'drwxr-xr-x  6 deploy  4096 ', el('span', { style: `color:${t.blue ?? '#2472c8'}` }, 'app'), '\n',
        '0O 1lI |{}[]() => != <= ~ @#%&\n',
        'The quick brown fox jumps over the lazy dog',
    );
}

function setFont(name) {
    const form = $('#settings-dialog form');
    form.elements.fontFamily.value = fontStackFor(name);
    closeFontMenu();
    syncFontPicker();
    updateSettingsDirty();
}

function renderFontList() {
    const q = $('#font-search').value.trim().toLowerCase();
    const current = firstFont($('#settings-dialog form').elements.fontFamily.value);
    const options = [null, ...monoFonts].filter((n) => !q || (n ?? 'default').toLowerCase().includes(q));
    const list = $('#font-list');
    list.replaceChildren(...options.map((name) => el('button', {
        type: 'button',
        role: 'option',
        class: `font-option${name === current ? ' selected' : ''}`,
        style: `font-family:${fontStackFor(name)}`,
        onclick: () => setFont(name),
    }, name ?? 'Default', name === null ? el('small', {}, 'JetBrains Mono and fallbacks') : '')));
    if (!options.length) list.append(el('p', { class: 'muted' }, monoFonts.length ? 'No font matches.' : 'No monospace fonts found.'));
    list.querySelector('.font-option')?.classList.add('cursor');
}

async function openFontMenu() {
    await loadFonts();
    $('#font-menu').classList.remove('hidden');
    $('#font-search').value = '';
    renderFontList();
    $('#font-list .selected')?.scrollIntoView({ block: 'nearest' });
    $('#font-search').focus();
}

function closeFontMenu() {
    $('#font-menu').classList.add('hidden');
}

const fontMenuOpen = () => !$('#font-menu').classList.contains('hidden');

$('#font-picker').addEventListener('click', () => (fontMenuOpen() ? closeFontMenu() : openFontMenu()));
$('#font-search').addEventListener('input', renderFontList);
$('#font-search').addEventListener('keydown', (e) => {
    const items = [...document.querySelectorAll('#font-list .font-option')];
    const at = items.findIndex((i) => i.classList.contains('cursor'));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = items[Math.max(0, Math.min(items.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))];
        items.forEach((i) => i.classList.toggle('cursor', i === next));
        next?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
        e.preventDefault();
        items[at]?.click();
    } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeFontMenu();
        $('#font-picker').focus();
    }
});
// Esc in the menu closes only the menu, not the settings window.
$('#settings-dialog').addEventListener('cancel', (e) => {
    if (fontMenuOpen()) {
        e.preventDefault();
        closeFontMenu();
    }
});
document.addEventListener('mousedown', (e) => {
    if (fontMenuOpen() && !e.target.closest('.font-field')) closeFontMenu();
});
$('#settings-dialog form').elements.fontSize.addEventListener('input', renderFontPreview);
$('#settings-dialog form').elements.fontFamily.addEventListener('input', syncFontPicker);

// Theme cards with a small preview: app background, panel, accent and terminal colours.
// Clicking one previews it live; Cancel restores the saved theme.
function renderThemeGrid(selected) {
    const form = $('#settings-dialog form');
    const card = (id, theme, label) => {
        const t = theme.term;
        const swatches = [t.background, theme.ui.bg2, theme.ui.accent, t.red ?? '#cd3131', t.green ?? '#0dbc79', t.blue ?? '#2472c8', t.foreground];
        return el('button', {
            type: 'button',
            class: `theme-card${id === selected ? ' selected' : ''}`,
            title: label,
            onclick: () => {
                form.elements.theme.value = id;
                applyTheme(id);
                renderThemeGrid(id);
                renderFontPreview();
                updateSettingsDirty();
            },
        },
            el('span', { class: 'theme-preview', style: `background:${t.background};color:${t.foreground}` },
                el('span', { class: 'theme-prompt' }, el('span', { style: `color:${t.green ?? '#0dbc79'}` }, 'user@host'), ':~$ ls'),
                el('span', { class: 'theme-swatches' }, ...swatches.map((c) => el('span', { style: `background:${c}` }))),
            ),
            el('span', { class: 'theme-name' }, label),
        );
    };
    const cards = [card('system', resolveTheme('system'), 'System (light/dark)')];
    for (const [id, theme] of Object.entries(THEMES)) cards.push(card(id, theme, theme.name));
    $('#theme-grid').replaceChildren(...cards);
}

// Left-hand navigation between the settings sections.
for (const btn of document.querySelectorAll('.settings-nav [data-section]')) {
    btn.addEventListener('click', () => showSettingsSection(btn.dataset.section));
}

function showSettingsSection(name) {
    for (const b of document.querySelectorAll('.settings-nav [data-section]')) b.classList.toggle('active', b.dataset.section === name);
    for (const sec of document.querySelectorAll('.settings-body section')) sec.classList.toggle('hidden', sec.dataset.section !== name);
    $('.settings-body').scrollTop = 0;
    if (name === 'hosts') renderKnownHosts();
}

// Search: hides sections without a match, opens the first one that has one when
// the open section has none, and highlights the matching settings.
function filterSettings() {
    const q = $('#settings-search').value.trim().toLowerCase();
    let first = null;
    for (const btn of document.querySelectorAll('.settings-nav [data-section]')) {
        const sec = document.querySelector(`.settings-body section[data-section="${btn.dataset.section}"]`);
        let hit = !q || btn.textContent.toLowerCase().includes(q);
        for (const item of sec.querySelectorAll('label, p, .shortcut, .theme-card, h3')) {
            const match = Boolean(q) && item.textContent.toLowerCase().includes(q);
            item.classList.toggle('match', match && item.tagName !== 'H3');
            hit ||= match;
        }
        btn.classList.toggle('hidden', !hit);
        if (hit && !first) first = btn.dataset.section;
    }
    $('#settings-no-match').classList.toggle('hidden', Boolean(first));
    const active = document.querySelector('.settings-nav [data-section].active');
    if (first && (!active || active.classList.contains('hidden'))) showSettingsSection(first);
}
$('#settings-search').addEventListener('input', filterSettings);
$('#settings-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') e.preventDefault(); // do not submit the settings form
});

// The keyboard shortcuts, shown in Settings.
const SHORTCUTS = [
    ['Ctrl+Shift+C / Ctrl+Shift+V', 'Copy / paste'],
    ['Ctrl+V', 'Paste, when "Ctrl+V pastes" is on'],
    ['Ctrl+Shift+F', 'Find in scrollback'],
    ['Ctrl+Shift+D', 'Duplicate the tab on the same connection'],
    ['Ctrl+Shift+E', 'Split: a second shell side by side'],
    ['Ctrl+Shift+T', 'New local shell tab'],
    ['Ctrl+Shift+S', 'Snippets'],
    ['Ctrl+Shift+B', 'Type in all tabs at once'],
    ['Ctrl+= / Ctrl+- / Ctrl+0', 'Bigger / smaller / default font'],
    ['Ctrl + mouse wheel', 'Bigger / smaller font'],
    ['Enter (closed tab)', 'Reconnect'],
    ['Esc (reconnecting tab)', 'Stop reconnecting'],
    ['Double-click a tab', 'Rename it'],
];
$('#shortcut-list').replaceChildren(...SHORTCUTS.map(([keys, what]) => el('div', { class: 'shortcut' }, el('kbd', {}, keys), el('span', {}, what))));

// Trusted host keys from ~/.ssh/known_hosts (read only) and Gophershell's own
// file, where entries can be removed so the next connection asks again.
async function renderKnownHosts() {
    const listEl = $('#known-hosts');
    let list;
    try {
        list = await ListKnownHosts();
    } catch (err) {
        listEl.replaceChildren(el('p', { class: 'muted' }, errText(err)));
        return;
    }
    if (!list.length) {
        listEl.replaceChildren(el('p', { class: 'muted' }, 'No trusted hosts yet. A host is added here the first time you accept its key.'));
        return;
    }
    listEl.replaceChildren(...list.map((h) => el('div', { class: 'known-host' },
        el('span', { class: 'known-host-text' },
            el('span', { class: 'known-host-name' }, h.hosts),
            el('span', { class: 'known-host-key' }, `${h.keyType} ${h.fingerprint}`),
        ),
        h.removable
            ? el('button', {
                type: 'button',
                title: 'Forget this key; the next connection asks again',
                onclick: async () => {
                    try {
                        await RemoveKnownHost(h.line, h.fingerprint);
                    } catch (err) {
                        $('#known-hosts-status').textContent = errText(err);
                    }
                    renderKnownHosts();
                },
            }, 'Remove')
            : el('span', { class: 'muted known-host-source', title: h.file }, '~/.ssh, read only'),
    )));
}

$('#settings-open-folder').addEventListener('click', () => OpenConfigFolder());
$('#open-log-folder').addEventListener('click', () => OpenLogFolder().catch((err) => alertBox('Could not open the log folder', errText(err))));

$('#backup-export').addEventListener('click', async () => {
    const status = $('#backup-status');
    try {
        const path = await ExportBackup();
        if (path) status.textContent = `Saved to ${path}`;
    } catch (err) {
        status.textContent = `Could not save the backup: ${errText(err)}`;
    }
});

// Restoring needs its own dialog, and dialogs open one at a time, so the
// settings dialog closes first (unsaved changes there are dropped, like Cancel).
$('#backup-restore').addEventListener('click', async () => {
    let backup;
    try {
        backup = await OpenBackup();
    } catch (err) {
        $('#backup-status').textContent = errText(err);
        return;
    }
    if (!backup?.format) return;
    $('#settings-dialog').close('cancel');
    const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const { action } = await showDialog($('#restore-dialog'), {
        setup: () => {
            const made = backup.created ? ` from ${new Date(backup.created).toLocaleString()}` : '';
            $('#restore-summary').textContent = `Backup${made}: ${count(backup.sessions?.length ?? 0, 'session')}, ` +
                `${count(backup.snippets?.length ?? 0, 'snippet')}, ${count(backup.folders?.length ?? 0, 'folder')}.`;
            $('#restore-settings').checked = false;
        },
    });
    if (action !== 'ok') return;
    try {
        const withSettings = $('#restore-settings').checked;
        const res = await RestoreBackup(backup, withSettings);
        if (withSettings) await loadSettings().then(applySettings);
        await refreshSessions();
        const skipped = res.skipped ? ` ${count(res.skipped, 'session')} you already had ${res.skipped === 1 ? 'was' : 'were'} skipped.` : '';
        await alertBox('Backup restored', `Added ${count(res.sessions, 'session')}, ${count(res.snippets, 'snippet')} and ${count(res.folders, 'folder')}.${skipped}`);
    } catch (err) {
        await alertBox('Could not restore the backup', errText(err));
    }
});
$('#settings-github').addEventListener('click', (e) => {
    e.preventDefault();
    OpenURL('https://github.com/devEJesus/gophershell');
});

$('#settings-reset').addEventListener('click', async () => {
    const defaults = await DefaultSettings();
    fillSettingsForm($('#settings-dialog form'), defaults);
    applyTheme(defaults.theme);
    updateSettingsDirty();
});

async function saveSettings(next) {
    settings = await SaveSettings(next);
    applySettings();
}

// readSettingsForm returns the settings as the form shows them.
function readSettingsForm() {
    const form = $('#settings-dialog form');
    return {
        theme: form.elements.theme.value,
        cursorStyle: form.elements.cursorStyle.value,
        cursorBlink: form.elements.cursorBlink.checked,
        renderer: form.elements.renderer.value,
        fontFamily: form.elements.fontFamily.value,
        fontSize: Number(form.elements.fontSize.value) || 0,
        scrollback: Number(form.elements.scrollback.value) || 0,
        filesOnConnect: form.elements.filesOnConnect.checked,
        copyOnSelect: form.elements.copyOnSelect.checked,
        followTerminal: form.elements.followTerminal.checked,
        fileOpen: form.elements.fileOpen.value,
        editorCommand: form.elements.editorCommand.value,
        ctrlVPaste: form.elements.ctrlVPaste.checked,
        confirmMultilinePaste: form.elements.confirmMultilinePaste.checked,
        checkUpdates: form.elements.checkUpdates.checked,
        autoReconnect: form.elements.autoReconnect.checked,
        logSessions: form.elements.logSessions.checked,
        logFolder: form.elements.logFolder.value,
    };
}

// "Unsaved changes" shows while the form differs from the saved settings.
function updateSettingsDirty() {
    const shown = readSettingsForm();
    const dirty = Object.keys(shown).some((k) => String(shown[k]) !== String(settings[k]));
    $('#settings-dirty').classList.toggle('hidden', !dirty);
}
$('#settings-dialog form').addEventListener('input', updateSettingsDirty);
$('#settings-dialog form').addEventListener('change', updateSettingsDirty);

async function openSettings() {
    const { action, data } = await showDialog($('#settings-dialog'), {
        setup: async () => {
            await loadFonts();
            closeFontMenu();
            $('#font-custom').open = false;
            fillSettingsForm($('#settings-dialog form'), settings);
            $('#settings-search').value = '';
            filterSettings();
            showSettingsSection('appearance');
            updateSettingsDirty();
            $('#settings-version').textContent = `Gophershell ${await Version()}`;
            $('#settings-config-folder').textContent = await ConfigFolder();
            $('#backup-status').textContent = '';
        },
        collect: readSettingsForm,
    });
    if (action !== 'save') {
        applyTheme(settings.theme); // undo a previewed theme
        return;
    }
    try {
        await saveSettings(data);
    } catch (err) {
        applyTheme(settings.theme);
        await alertBox('Could not save settings', errText(err));
    }
}

$('#open-settings').addEventListener('click', openSettings);

// ---------- Tabs ----------

const tabs = new Set();
let activeTab = null;

// Pastes into a tab's terminal. Several lines pasted into a shell without bracketed
// paste mode run as commands straight away, so that case asks first.
async function pasteText(tab, text) {
    if (!text) return;
    const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
    if (settings.confirmMultilinePaste && lines.length > 1 && !tab.term.modes.bracketedPasteMode) {
        const preview = lines.slice(0, 8).map((l) => (l.length > 80 ? `${l.slice(0, 80)}…` : l)).join('\n');
        const more = lines.length > 8 ? `\n… and ${lines.length - 8} more lines` : '';
        const ok = await confirmBox(
            `Paste ${lines.length} lines?`,
            `The shell may run each line as a command.\n\n${preview}${more}`,
            { okLabel: 'Paste' },
        );
        tab.term.focus();
        if (!ok) return;
    }
    tab.lastInputAt = performance.now();
    tab.term.paste(text);
}

function createTab(session) {
    const term = new Terminal({
        cursorBlink: settings.cursorBlink,
        cursorStyle: settings.cursorStyle,
        fontFamily: settings.fontFamily,
        fontSize: settings.fontSize,
        scrollback: settings.scrollback,
        theme: resolveTheme(settings.theme).term,
        allowProposedApi: true, // needed by the unicode11 and search decoration APIs
    });
    const fit = new FitAddon();
    term.loadAddon(fit);

    const termEl = el('div', { class: 'term' });
    const tab = {
        session,
        term,
        fit,
        connId: null,
        state: 'new',
        termEl,
        sftp: null,
    };

    tab.status = el('span', { class: 'tab-status' });
    // Local shell tabs have no files panel and nothing to save.
    tab.sftpBtn = el('button', {
        class: `icon${session.local ? ' hidden' : ''}`,
        title: 'Toggle SFTP browser',
        onclick: (e) => { e.stopPropagation(); toggleSftp(tab); },
    }, '⇅');
    tab.label = el('span', { class: 'tab-label', title: 'Double-click to rename' }, session.name);
    tab.label.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        renameTab(tab);
    });
    // Quick-connect tabs have no saved session yet; offer to save one.
    tab.saveBtn = el('button', {
        class: `icon${session.id || session.local ? ' hidden' : ''}`,
        title: 'Save as session',
        onclick: (e) => { e.stopPropagation(); saveTabSession(tab); },
    }, '☆');
    const tabTitle = session.local ? 'Shell on this computer' : `${session.user}@${session.host}`;
    tab.header = el('div', { class: 'tab', onclick: () => activate(tab), title: tabTitle },
        tab.status,
        tab.label,
        tab.saveBtn,
        tab.sftpBtn,
        tab.splitBtn = el('button', { class: 'icon', title: 'Split: open a second shell side by side (Ctrl+Shift+E)', onclick: (e) => { e.stopPropagation(); toggleSplit(tab); } }, '◫'),
        el('button', { class: 'icon', title: 'Duplicate tab, reusing the connection (Ctrl+Shift+D)', onclick: (e) => { e.stopPropagation(); duplicateTab(tab); } }, '⧉'),
        el('button', { class: 'icon', title: 'Close', onclick: (e) => { e.stopPropagation(); closeTab(tab); } }, '✕'),
    );
    tab.sftp = buildSftpPanel(tab);
    tab.search = new SearchAddon();
    tab.searchBar = buildSearchBar(tab);
    tab.zoomHint = el('div', { class: 'zoom-hint' });
    tab.pane = el('div', { class: 'pane' },
        el('div', { class: 'term-wrap' }, termEl, tab.searchBar.root, tab.zoomHint),
        tab.sftp.root,
    );

    $('#tabs').append(tab.header);
    $('#panes').append(tab.pane);
    // In a split, clicking or typing in a pane makes its tab the active one.
    tab.pane.addEventListener('focusin', () => {
        if (tab.split && activeTab !== tab) activate(tab, { focus: false });
    });
    term.open(termEl);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    term.loadAddon(new WebLinksAddon((_event, uri) => BrowserOpenURL(uri)));
    term.loadAddon(tab.search);
    // OSC 7 reports the shell's folder: "file://host/path" or, from our own setup, a plain path.
    term.parser.registerOscHandler(7, (data) => {
        const dir = parseOsc7(data);
        if (dir) {
            tab.cwd = dir;
            tab.sftp.follow(dir);
        }
        return true;
    });
    setRenderer(tab, settings.renderer);
    term.onSelectionChange(() => {
        const selection = term.getSelection();
        if (settings.copyOnSelect && selection) ClipboardSetText(selection);
    });

    term.onData((data) => {
        if (tab.state === 'connected') {
            Write(tab.connId, data).catch(() => {});
            broadcastInput(tab, data);
        } else if (tab.state === 'closed' && data === '\r') {
            cancelReconnect(tab);
            connectTab(tab);
        } else if (tab.state === 'closed' && data === '\x1b' && tab.reconnectTimer) {
            cancelReconnect(tab);
            term.writeln('\x1b[90mStopped reconnecting. Press Enter to reconnect.\x1b[0m');
        }
    });
    // Ctrl + mouse wheel zooms, like in a browser.
    termEl.addEventListener('wheel', (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        zoomFont(e.deltaY < 0 ? 1 : -1);
    }, { passive: false });
    term.onResize(({ cols, rows }) => {
        if (tab.state === 'connected') Resize(tab.connId, cols, rows).catch(() => {});
    });
    let pasteShortcutAt = 0; // when a paste shortcut last fired, see the paste listener below
    term.attachCustomKeyEventHandler((e) => {
        if (e.type === 'keydown') tab.lastInputAt = performance.now();
        // Ctrl+= / Ctrl+- / Ctrl+0 zoom the terminal font for every tab.
        const zoom = e.type === 'keydown' && e.ctrlKey && !e.shiftKey && !e.altKey &&
            { Equal: 1, NumpadAdd: 1, Minus: -1, NumpadSubtract: -1, Digit0: 0, Numpad0: 0 }[e.code];
        if (zoom !== false && zoom !== undefined) {
            e.preventDefault();
            zoomFont(zoom);
            return false;
        }
        if (e.type === 'keydown' && e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyV' && settings.ctrlVPaste) {
            e.preventDefault();
            pasteShortcutAt = performance.now();
            ClipboardGetText().then((text) => pasteText(tab, text));
            return false;
        }
        if (e.type !== 'keydown' || !e.ctrlKey || !e.shiftKey) return true;
        if (e.code === 'KeyC') {
            const selection = term.getSelection();
            if (selection) ClipboardSetText(selection);
            return false;
        }
        if (e.code === 'KeyT') {
            openLocalShell();
            return false;
        }
        if (e.code === 'KeyD') {
            duplicateTab(tab);
            return false;
        }
        if (e.code === 'KeyE') {
            toggleSplit(tab);
            return false;
        }
        if (e.code === 'KeyF') {
            tab.searchBar.open();
            return false;
        }
        if (e.code === 'KeyS') {
            openSnippets();
            return false;
        }
        if (e.code === 'KeyB') {
            setBroadcast(!broadcast);
            return false;
        }
        if (e.code === 'KeyV') {
            // Stop the webview's own paste event too, or the text arrives twice.
            e.preventDefault();
            pasteShortcutAt = performance.now();
            ClipboardGetText().then((text) => pasteText(tab, text));
            return false;
        }
        return true;
    });
    // Every native paste (middle click, menus) also goes through pasteText, so it
    // gets the multi-line check. Some webviews fire one after Ctrl+Shift+V despite
    // preventDefault; that one is dropped, since the shortcut already pasted.
    termEl.addEventListener('paste', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (performance.now() - pasteShortcutAt < 500) return;
        pasteText(tab, e.clipboardData?.getData('text/plain') ?? '');
    }, true);
    tab.resizeObserver = new ResizeObserver(() => {
        if (paneShown(tab)) fit.fit();
    });
    tab.resizeObserver.observe(termEl);

    tabs.add(tab);
    activate(tab);
    return tab;
}

// "webgl" draws on the GPU; "dom" is xterm's default renderer. WebGL falls back
// to DOM when it is unavailable or its GPU context is lost.
function setRenderer(tab, renderer) {
    if (renderer === 'webgl' && !tab.webgl) {
        try {
            const webgl = new WebglAddon();
            webgl.onContextLoss(() => setRenderer(tab, 'dom'));
            tab.term.loadAddon(webgl);
            tab.webgl = webgl;
        } catch (err) {
            console.warn('WebGL renderer unavailable, using DOM renderer:', err);
        }
    } else if (renderer !== 'webgl' && tab.webgl) {
        tab.webgl.dispose();
        tab.webgl = null;
    }
}

const searchDecorations = {
    matchBackground: '#5c4b1c',
    matchOverviewRuler: '#d29922',
    activeMatchBackground: '#b8860b',
    activeMatchColorOverviewRuler: '#ffd75f',
};

// Find bar over the terminal: Ctrl+Shift+F opens, Enter / Shift+Enter step, Esc closes.
function buildSearchBar(tab) {
    const input = el('input', { placeholder: 'Find in scrollback', spellcheck: 'false' });
    const count = el('span', { class: 'search-count' });
    const options = { decorations: searchDecorations };

    const find = (backwards = false) => {
        if (!input.value) return;
        if (backwards) tab.search.findPrevious(input.value, options);
        else tab.search.findNext(input.value, options);
    };
    const close = () => {
        root.classList.add('hidden');
        tab.search.clearDecorations();
        count.textContent = '';
        tab.term.focus();
    };

    input.addEventListener('input', () => {
        if (input.value) tab.search.findNext(input.value, { ...options, incremental: true });
        else {
            tab.search.clearDecorations();
            count.textContent = '';
        }
    });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            find(e.shiftKey);
        } else if (e.key === 'Escape') {
            close();
        }
    });
    tab.search.onDidChangeResults(({ resultIndex, resultCount }) => {
        if (!input.value) count.textContent = '';
        else if (resultCount === 0) count.textContent = 'No results';
        else count.textContent = resultIndex >= 0 ? `${resultIndex + 1}/${resultCount}` : `${resultCount}+`;
    });

    const button = (label, title, fn) => el('button', { class: 'icon', title, onclick: fn }, label);
    const root = el('div', { class: 'search-bar hidden' },
        input,
        count,
        button('↑', 'Previous (Shift+Enter)', () => find(true)),
        button('↓', 'Next (Enter)', () => find(false)),
        button('✕', 'Close (Esc)', close),
    );

    return {
        root,
        open() {
            const selection = tab.term.getSelection();
            if (selection && !selection.includes('\n')) input.value = selection;
            root.classList.remove('hidden');
            input.focus();
            input.select();
            find();
        },
    };
}

function renameTab(tab) {
    const input = el('input', { class: 'tab-rename', value: tab.label.textContent, spellcheck: 'false' });
    const finish = (save) => {
        if (save && input.value.trim()) tab.label.textContent = input.value.trim();
        input.replaceWith(tab.label);
        tab.term.focus();
    };
    input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => input.isConnected && finish(true));
    input.addEventListener('click', (e) => e.stopPropagation());
    tab.label.replaceWith(input);
    input.focus();
    input.select();
}

async function saveTabSession(tab) {
    const saved = await editSession({ ...tab.session, id: '' });
    if (!saved) return;
    tab.session = saved;
    tab.saveBtn.classList.add('hidden');
    tab.label.textContent = saved.name;
}

// Shows a tab, together with its split partner if it has one. `focus: false`
// keeps keyboard focus where it is (used when a click already moved it).
function activate(tab, { focus = true } = {}) {
    activeTab = tab;
    const pair = tab?.split ?? null;
    for (const t of tabs) {
        const shown = t === tab || (pair !== null && t.split === pair);
        t.header.classList.toggle('active', t === tab);
        t.header.classList.toggle('split-shown', shown && t !== tab);
        t.pane.classList.toggle('hidden', !shown);
        t.pane.classList.toggle('focused', pair !== null && t === tab);
    }
    layoutSplit(pair);
    $('#empty').classList.toggle('hidden', tabs.size > 0);
    $('#broadcast').classList.toggle('hidden', tabs.size < 2);
    if (tabs.size < 2 && broadcast) setBroadcast(false);
    if (tab) {
        requestAnimationFrame(() => {
            for (const t of tabs) if (paneShown(t)) t.fit.fit();
            if (focus) tab.term.focus();
        });
    }
}

const paneShown = (tab) => !tab.pane.classList.contains('hidden');

// ---------- Split view ----------

// Two tabs can share the view side by side. Both point at one pair object:
// { left, right, ratio }, ratio being the left pane's share of the width.
const splitDivider = el('div', { class: 'split-divider hidden', title: 'Drag to resize' });
$('#panes').append(splitDivider);

function layoutSplit(pair) {
    for (const t of tabs) {
        if (t.split === pair && pair) continue;
        t.pane.style.left = t.pane.style.right = '';
    }
    splitDivider.classList.toggle('hidden', !pair);
    if (!pair) return;
    const pct = pair.ratio * 100;
    pair.left.pane.style.left = '0';
    pair.left.pane.style.right = `${100 - pct}%`;
    pair.right.pane.style.left = `${pct}%`;
    pair.right.pane.style.right = '0';
    splitDivider.style.left = `${pct}%`;
}

// Splits a tab with a new shell on the same connection (a duplicate), or undoes
// the split when the tab already has a partner. The partner stays open as its own tab.
function toggleSplit(tab) {
    if (tab.split) {
        unsplit(tab.split);
        activate(tab);
        return;
    }
    duplicateTab(tab, { split: true });
}

function pairTabs(left, right) {
    const pair = { left, right, ratio: 0.5 };
    left.split = right.split = pair;
    left.header.after(right.header);
    for (const t of [left, right]) {
        t.splitBtn.classList.add('on');
        t.splitBtn.title = 'Unsplit (Ctrl+Shift+E)';
    }
}

function unsplit(pair) {
    for (const t of [pair.left, pair.right]) {
        t.split = null;
        t.header.classList.remove('split-shown');
        t.pane.classList.remove('focused');
        t.splitBtn.classList.remove('on');
        t.splitBtn.title = 'Split: open a second shell side by side (Ctrl+Shift+E)';
    }
}

splitDivider.addEventListener('pointerdown', (e) => {
    const pair = activeTab?.split;
    if (!pair) return;
    e.preventDefault();
    splitDivider.setPointerCapture(e.pointerId);
    splitDivider.classList.add('dragging');
    let frame = 0;
    const move = (ev) => {
        const rect = $('#panes').getBoundingClientRect();
        pair.ratio = Math.min(Math.max((ev.clientX - rect.left) / rect.width, 0.2), 0.8);
        layoutSplit(pair);
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => { pair.left.fit.fit(); pair.right.fit.fit(); });
    };
    const up = () => {
        splitDivider.classList.remove('dragging');
        splitDivider.removeEventListener('pointermove', move);
        activeTab?.term.focus();
    };
    splitDivider.addEventListener('pointermove', move);
    splitDivider.addEventListener('pointerup', up, { once: true });
});

function setState(tab, state) {
    tab.state = state;
    if (tab.session.id) renderSessions(); // live dot in the sidebar
    tab.status.className = `tab-status ${state}`;
    if (state !== 'connected') {
        tab.sftp.root.classList.add('hidden');
        tab.sftpBtn.classList.remove('on');
    }
}

function detach(tab) {
    if (!tab.connId) return;
    EventsOff(`term:data:${tab.connId}`);
    EventsOff(`term:closed:${tab.connId}`);
    tab.connId = null;
}

// With `reconnect`, a broken connection is retried on its own (if the setting is on).
function markClosed(tab, message, { reconnect = false } = {}) {
    if (tab.state === 'disposed') return;
    detach(tab);
    setState(tab, 'closed');
    tab.term.writeln(`\r\n\x1b[90m${message} Press Enter to reconnect.\x1b[0m`);
    if (reconnect && settings.autoReconnect && !tab.session.local) scheduleReconnect(tab);
    else tab.reconnectAttempt = 0;
}

// Retries after 2, 5, 10, 20 and 30 seconds, then gives up until Enter.
const RECONNECT_DELAYS = [2, 5, 10, 20, 30];

function scheduleReconnect(tab) {
    const attempt = tab.reconnectAttempt ?? 0;
    if (attempt >= RECONNECT_DELAYS.length) {
        tab.reconnectAttempt = 0;
        tab.term.writeln('\x1b[90mStopped trying to reconnect.\x1b[0m');
        return;
    }
    const delay = RECONNECT_DELAYS[attempt];
    tab.reconnectAttempt = attempt + 1;
    tab.term.writeln(`\x1b[90mReconnecting in ${delay} s (attempt ${attempt + 1} of ${RECONNECT_DELAYS.length}). Press Esc to stop.\x1b[0m`);
    tab.reconnectTimer = setTimeout(() => {
        tab.reconnectTimer = null;
        if (tab.state === 'closed') connectTab(tab);
    }, delay * 1000);
}

function cancelReconnect(tab) {
    clearTimeout(tab.reconnectTimer);
    tab.reconnectTimer = null;
    tab.reconnectAttempt = 0;
}

// ---------- Font zoom ----------

// Changes the terminal font size for every tab and saves it; 0 resets it.
async function zoomFont(step) {
    const size = step === 0 ? (await DefaultSettings()).fontSize : Math.min(32, Math.max(8, settings.fontSize + step));
    if (size !== settings.fontSize) {
        try {
            await saveSettings({ ...settings, fontSize: size });
        } catch {}
    }
    const hint = activeTab?.zoomHint;
    if (!hint) return;
    hint.textContent = `${settings.fontSize} px`;
    hint.classList.add('show');
    clearTimeout(hint.timer);
    hint.timer = setTimeout(() => hint.classList.remove('show'), 700);
}

// ---------- Typing into all tabs ----------

// While on, what is typed or pasted in one tab also goes to every other
// connected tab. Only the user's own input is copied: data the terminal sends
// by itself (answers to the program's queries) stays in its tab.
let broadcast = false;

function setBroadcast(on) {
    broadcast = on;
    const btn = $('#broadcast');
    btn.classList.toggle('on', on);
    btn.textContent = on ? '⇶ All tabs: on' : '⇶ All tabs';
    document.body.classList.toggle('broadcasting', on);
    activeTab?.term.focus();
}

function broadcastInput(from, data) {
    if (!broadcast || performance.now() - (from.lastInputAt ?? 0) > 100) return;
    for (const t of tabs) {
        if (t !== from && t.state === 'connected') Write(t.connId, data).catch(() => {});
    }
}

$('#broadcast').addEventListener('click', () => setBroadcast(!broadcast));

// Session logs start before the shell, so the log has its first output too.
async function startTabLog(tab, id) {
    if (!settings.logSessions) return;
    try {
        const path = await StartLog(id, tab.label.textContent);
        tab.term.writeln(`\x1b[90mLogging to ${path}\x1b[0m`);
    } catch (err) {
        tab.term.writeln(`\x1b[33mCould not start the session log: ${errText(err)}\x1b[0m`);
    }
}

async function openSession(session) {
    const tab = createTab(session);
    await connectTab(tab);
}

// Opens a connection. The secret comes from, in order: this tab's earlier login
// (so reconnect needs no typing), the keyring (empty secret = "use saved"), or a
// prompt. Returns the connection ID, or null when the user cancels.
async function connectWithPrompts(tab) {
    const s = tab.session;
    let secret = tab.secret ?? '';
    let prompted = null;
    let jumpPrompts = 0;
    for (let attempt = 0; ; attempt++) {
        try {
            const id = await Connect(s, secret);
            if (secret) tab.secret = secret;
            if (prompted && s.id) await updateSavedSecret(s, prompted);
            return id;
        } catch (err) {
            const msg = errText(err);
            // A jump host asks for its own password, kept in memory by the backend.
            const jump = msg.match(/^jump host (password|passphrase) (required|wrong): (\S+)$/);
            if (jump) {
                if (++jumpPrompts > 3) throw err;
                attempt--;
                const [, kind, state, hop] = jump;
                if (state === 'wrong') tab.term.writeln(`\x1b[33mWrong ${kind} for jump host ${hop}.\x1b[0m`);
                const typed = await promptSecret(kind === 'passphrase' ? 'Jump host key passphrase' : 'Jump host password', hop, undefined);
                if (!typed) return null;
                await SetJumpSecret(hop, typed.value);
                continue;
            }
            const usesPassword = s.authType === 'password' || s.authType === 'auto';
            const wrongPassword = usesPassword && msg.includes('unable to authenticate');
            const wrongPassphrase = msg.includes('wrong passphrase');
            const needSecret = msg.includes('password required') || msg.includes('passphrase required') || wrongPassword || wrongPassphrase;
            if (!needSecret || attempt >= 3) throw err;
            if (wrongPassword && secret) tab.term.writeln('\x1b[33mWrong password.\x1b[0m');
            if (wrongPassphrase) tab.term.writeln('\x1b[33mWrong passphrase.\x1b[0m');
            tab.secret = null;
            const isKey = s.authType === 'key';
            // Unsaved (quick-connect) sessions have nowhere to store a secret: no checkbox.
            const rememberDefault = s.id ? Boolean(s.savePassword) : undefined;
            prompted = await promptSecret(isKey ? 'Key passphrase' : 'Password', isKey ? s.keyPath : `${s.user}@${s.host}`, rememberDefault);
            if (!prompted) return null;
            secret = prompted.value;
        }
    }
}

// Stores or drops the keyring entry after a login typed at the prompt.
async function updateSavedSecret(session, { value, remember }) {
    try {
        if (remember) await RememberSecret(session.id, value);
        if (remember !== Boolean(session.savePassword)) {
            // SaveSession also deletes the keyring entry when savePassword is false.
            Object.assign(session, await SaveSession({ ...session, savePassword: remember }));
            refreshSessions();
        }
    } catch (err) {
        await alertBox('Could not save the password', `${errText(err)}\n\nOn Linux this needs a running keyring service such as GNOME Keyring or KWallet.`);
    }
}

// Opens a second tab on the same connection: no new login. A local shell gets a
// new local shell. With `split` the new tab opens side by side with the source.
async function duplicateTab(source, { split = false } = {}) {
    const local = source.session.local;
    const tab = createTab(local ? { ...LOCAL_SESSION } : source.session);
    if (split) {
        pairTabs(source, tab);
        activate(tab);
    }
    if (local) return connectTab(tab);
    tab.secret = source.secret;
    await connectTab(tab, source.state === 'connected' ? source.connId : null);
}

// ---------- Local shell ----------

const LOCAL_SESSION = { id: '', name: 'Local shell', local: true, folder: '', user: '', host: '', port: 0 };

function openLocalShell() {
    connectTab(createTab({ ...LOCAL_SESSION }));
}

$('#open-local').addEventListener('click', openLocalShell);

// Starts (or restarts, from a closed tab) a shell on this computer.
async function startLocalTab(tab) {
    setState(tab, 'connecting');
    const id = `local-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    tab.connId = id;
    tab.cwd = null;
    tab.followInjected = true; // no files panel to follow
    EventsOn(`term:data:${id}`, (b64) => writeOutput(tab, atob(b64)));
    EventsOn(`term:closed:${id}`, () => markClosed(tab, 'Shell exited.'));
    await startTabLog(tab, id);
    try {
        tab.fit.fit();
        await StartLocalShell(id, tab.term.cols, tab.term.rows);
    } catch (err) {
        tab.term.writeln(`\x1b[31m${errText(err)}\x1b[0m`);
        return markClosed(tab, 'Could not start the shell.');
    }
    setState(tab, 'connected');
    if (activeTab === tab) tab.term.focus();
}

async function connectTab(tab, duplicateOf = null) {
    const s = tab.session;
    if (s.local) return startLocalTab(tab);
    setState(tab, 'connecting');
    const via = s.jumpHost && !duplicateOf ? ` via ${s.jumpHost}` : '';
    tab.term.writeln(`\x1b[90m${duplicateOf ? 'Opening a new shell on' : 'Connecting to'} ${s.user}@${s.host}:${s.port}${via}...\x1b[0m`);

    let id;
    try {
        id = duplicateOf ? await Duplicate(duplicateOf).catch(() => connectWithPrompts(tab)) : await connectWithPrompts(tab);
    } catch (err) {
        tab.term.writeln(`\x1b[31m${errText(err)}\x1b[0m`);
        if (errText(err).includes('unable to authenticate')) {
            tab.term.writeln('\x1b[33mAuthentication failed: wrong password, or the key is not in the server\'s ~/.ssh/authorized_keys.\x1b[0m');
        }
        markClosed(tab, 'Connection failed.', { reconnect: tab.reconnectAttempt > 0 && !errText(err).includes('HOST KEY CHANGED') });
        if (errText(err).includes('HOST KEY CHANGED') && await offerNewHostKey(errText(err))) connectTab(tab);
        return;
    }
    if (id === null) return markClosed(tab, 'Cancelled.');
    tab.reconnectAttempt = 0;
    if (tab.state === 'disposed') {
        Disconnect(id);
        return;
    }

    if (!duplicateOf) {
        for (const line of (await TakeNotices(id).catch(() => null)) ?? []) {
            tab.term.writeln(line.startsWith('!') ? `\x1b[33m${line.slice(2)}\x1b[0m` : `\x1b[90m${line}\x1b[0m`);
        }
    }
    tab.connId = id;
    tab.cwd = null;
    tab.followInjected = false;
    EventsOn(`term:data:${id}`, (b64) => {
        writeOutput(tab, atob(b64));
        scheduleFollowSetup(tab);
    });
    EventsOn(`term:closed:${id}`, (reason) => markClosed(tab, reason === 'lost' ? 'Connection lost.' : 'Connection closed.', { reconnect: reason === 'lost' }));
    await startTabLog(tab, id);

    try {
        tab.fit.fit();
        await StartShell(id, tab.term.cols, tab.term.rows);
    } catch (err) {
        tab.term.writeln(`\x1b[31m${errText(err)}\x1b[0m`);
        Disconnect(id);
        return markClosed(tab, 'Could not start shell.');
    }
    setState(tab, 'connected');
    scheduleFollowSetup(tab);
    tab.sftp.reset();
    if (settings.filesOnConnect) showSftp(tab, true);
    if (activeTab === tab) tab.term.focus();
}

// ---------- Follow terminal folder ----------

// One line that makes bash and zsh report their folder with OSC 7 before every prompt.
// It is typed into the shell once per connection. The leading space keeps it out of
// history (HISTCONTROL=ignorespace); "if [ -n" and ": gtend" let writeOutput hide its echo.
const FOLLOW_SETUP = ' if [ -n "$ZSH_VERSION" ]; then _gt7(){ printf \'\\e]7;%s\\a\' "$PWD"; }; ' +
    'precmd_functions+=(_gt7); else PROMPT_COMMAND=\'printf "\\e]7;%s\\a" "$PWD";\'"$PROMPT_COMMAND"; fi; : gtend\r';
const FOLLOW_ECHO_START = 'if [ -n "$ZSH_VERSION" ]';
const FOLLOW_ECHO_END = ': gtend';

function parseOsc7(data) {
    if (!data.startsWith('file://')) return data.startsWith('/') ? data : null;
    const rest = data.slice('file://'.length);
    const slash = rest.indexOf('/');
    if (slash < 0) return null;
    try {
        return decodeURIComponent(rest.slice(slash));
    } catch {
        return rest.slice(slash);
    }
}

// Sends the setup once the login output has been quiet for 500ms, so it lands at the
// first prompt. Only at the start of a connection: later a full-screen program
// (vim, top) could be running and would receive the text instead of the shell.
function scheduleFollowSetup(tab) {
    if (!settings.followTerminal || tab.followInjected || tab.state !== 'connected') return;
    clearTimeout(tab.followIdle);
    tab.followIdle = setTimeout(() => {
        if (tab.followInjected || tab.state !== 'connected' || tab.cwd) {
            tab.followInjected = true; // the shell already reports OSC 7 itself
            return;
        }
        tab.followInjected = true;
        tab.followFilter = { buf: '', timer: setTimeout(() => flushFollowFilter(tab), 2000) };
        Write(tab.connId, FOLLOW_SETUP).catch(() => flushFollowFilter(tab));
    }, 500);
}

// Writes shell output (a binary string) to the terminal. While the setup line is in
// flight, output is held back until its echo can be cut out; after 2s it is shown as is.
function writeOutput(tab, bin) {
    const filter = tab.followFilter;
    if (!filter) {
        tab.term.write(binToBytes(bin));
        return;
    }
    filter.buf += bin;
    const start = filter.buf.indexOf(FOLLOW_ECHO_START);
    const end = start >= 0 ? filter.buf.indexOf(FOLLOW_ECHO_END, start) : -1;
    const lineEnd = end >= 0 ? filter.buf.indexOf('\n', end) : -1;
    if (lineEnd < 0) return;

    // Drop the whole echoed line, including the prompt in front of it.
    const lineStart = filter.buf.lastIndexOf('\n', start) + 1;
    const before = lineStart > 0 ? filter.buf.slice(0, lineStart) : '\r\x1b[2K'; // prompt already on screen
    flushFollowFilter(tab, before + filter.buf.slice(lineEnd + 1));
}

function flushFollowFilter(tab, out) {
    const filter = tab.followFilter;
    if (!filter) return;
    clearTimeout(filter.timer);
    tab.followFilter = null;
    const text = out ?? filter.buf;
    if (text) tab.term.write(binToBytes(text));
}

function closeTab(tab) {
    cancelReconnect(tab);
    if (tab.connId) Disconnect(tab.connId);
    detach(tab);
    tab.state = 'disposed';
    tab.resizeObserver.disconnect();
    clearTimeout(tab.followIdle);
    tab.term.dispose();
    const partner = tab.split && (tab.split.left === tab ? tab.split.right : tab.split.left);
    if (tab.split) unsplit(tab.split);
    tab.header.remove();
    tab.pane.remove();
    tabs.delete(tab);
    if (activeTab === tab) activate(partner || ([...tabs].at(-1) ?? null));
    else if (partner) activate(activeTab);
}

// ---------- SFTP panel ----------

// Quotes a path for a POSIX shell: 'it'\''s' style.
function shellQuote(text) {
    return `'${text.replaceAll("'", "'\\''")}'`;
}

function joinPath(dir, name) {
    return dir.endsWith('/') ? dir + name : `${dir}/${name}`;
}

function parentPath(dir) {
    const trimmed = dir.replace(/\/+$/, '');
    const idx = trimmed.lastIndexOf('/');
    return idx <= 0 ? '/' : trimmed.slice(0, idx);
}

function formatSize(bytes) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (bytes >= 1024 && i < units.length - 1) {
        bytes /= 1024;
        i++;
    }
    return `${i === 0 ? bytes : bytes.toFixed(1)} ${units[i]}`;
}

const icons = {
    folder: '<svg viewBox="0 0 16 16"><path d="M1.5 3h4.2l1.5 1.5h7.3v8.5h-13z" fill="currentColor"/></svg>',
    folderOpen: '<svg viewBox="0 0 16 16"><path d="M1.5 3h4.2l1.5 1.5h6.3V6H4L1.5 13z" fill="currentColor" opacity=".55"/><path d="M4 6.5h11l-2.5 6.5h-11z" fill="currentColor"/></svg>',
    file: '<svg viewBox="0 0 16 16"><path d="M3.5 1.5h6l3 3v10h-9z M9.5 1.5v3h3" fill="none" stroke="currentColor"/></svg>',
    server: '<svg viewBox="0 0 16 16"><rect x="2" y="2.5" width="12" height="4.5" rx="1" fill="none" stroke="currentColor"/><rect x="2" y="9" width="12" height="4.5" rx="1" fill="none" stroke="currentColor"/><circle cx="4.5" cy="4.75" r=".8" fill="currentColor"/><circle cx="4.5" cy="11.25" r=".8" fill="currentColor"/></svg>',
    refresh: '<svg viewBox="0 0 16 16"><path d="M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    upload: '<svg viewBox="0 0 16 16"><path d="M8 11V2.5M4.5 6 8 2.5 11.5 6M2.5 13.5h11" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    newFolder: '<svg viewBox="0 0 16 16"><path d="M1.5 3h4.2l1.5 1.5h7.3v8.5h-13z M8 7v4M6 9h4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
    close: '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
    uploadFolder: '<svg viewBox="0 0 16 16"><path d="M1.5 3h4.2l1.5 1.5h7.3v8.5h-13z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M8 11.5V7M6 9l2-2 2 2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    up: '<svg viewBox="0 0 16 16"><path d="M8 13V3M4 7l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

function icon(name) {
    const span = el('span', { class: `tree-icon ${name}` });
    span.innerHTML = icons[name];
    return span;
}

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

// The SFTP panel is a lazy directory tree. Folders load their children on first expand;
// `cache` maps a directory path to its entries, `expanded` holds the open folders.
function buildSftpPanel(tab) {
    const pathInput = el('input', { spellcheck: 'false' });
    const tree = el('div', { class: 'tree', role: 'tree' });
    const listEl = el('div', { class: 'sftp-list' }, tree);
    listEl.style.setProperty('--wails-drop-target', 'drop');
    const transfersEl = el('div', { class: 'transfers' });
    const status = el('div', { class: 'sftp-status' });
    const panel = { root: null, path: null };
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

    const render = () => {
        const rows = [];
        const walk = (dir, depth) => {
            for (const entry of cache.get(dir) ?? []) {
                const full = joinPath(dir, entry.name);
                const open = entry.isDir && expanded.has(full);
                rows.push(treeRow(entry, full, depth, open));
                if (open) {
                    if (cache.has(full)) walk(full, depth + 1);
                    else rows.push(el('div', { class: 'tree-row muted', style: indent(depth + 1) }, 'Loading…'));
                }
            }
        };
        walk(panel.path, 0);
        if (rows.length === 0) rows.push(el('div', { class: 'tree-row muted', style: indent(0) }, 'Empty folder'));
        tree.replaceChildren(...rows);
    };

    const indent = (depth) => `padding-left: ${8 + depth * 16 + 16}px`;

    const treeRow = (entry, full, depth, open) => {
        const action = (label, title, fn) => el('button', {
            class: 'icon',
            title,
            onclick: (e) => { e.stopPropagation(); fn(); },
        }, label);
        const actions = el('span', { class: 'row-actions' });
        actions.append(action('↓', entry.isDir ? 'Download folder' : 'Download', () => download(full, entry.isDir)));
        actions.append(action('✕', 'Delete', () => remove(full, entry.isDir)));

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
        if (entry.isDir) row.style.setProperty('--wails-drop-target', 'drop');
        return row;
    };

    const toggle = (dir) => run(async () => {
        if (expanded.has(dir)) {
            expanded.delete(dir);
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
        await StartUpload(tab.connId, dir, folder);
    });

    // Types a command into this tab's shell, as if the user typed it.
    const typeCommand = (command) => {
        if (tab.state !== 'connected') return;
        Write(tab.connId, `${command}\r`).catch(() => {});
        tab.term.focus();
    };
    const openInEditor = (path) => typeCommand(`${settings.editorCommand} ${shellQuote(path)}`);
    const openFile = (path) => (settings.fileOpen === 'editor' ? openInEditor(path) : download(path, false));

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

    const fileMenu = (path) => [
        { label: 'Open in editor', hint: settings.editorCommand, action: () => openInEditor(path) },
        { label: 'Download…', action: () => download(path, false) },
        '-',
        { label: 'Rename…', action: () => rename(path) },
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
        '-',
        { label: 'Rename…', action: () => rename(path) },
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
            button('upload', 'Upload files to selected folder (or drop files here)', () => upload(targetDir(), false)),
            button('uploadFolder', 'Upload a folder to selected folder', () => upload(targetDir(), true)),
            button('newFolder', 'New folder in selected folder', () => newFolderIn(targetDir())),
            button('close', 'Hide files panel', () => showSftp(tab, false)),
        ),
        el('div', { class: 'sftp-path' },
            button('up', 'Parent folder', () => setRoot(parentPath(panel.path ?? '/'))),
            pathInput,
        ),
        listEl,
        transfersEl,
        el('div', { class: 'sftp-footer' },
            el('label', { class: 'follow', title: 'Show the folder the terminal is in (bash/zsh)' }, followBox, 'Follow terminal folder'),
            status,
        ),
    );

    const visible = () => !panel.root.classList.contains('hidden') && tab.state === 'connected';

    // ---- transfers ----
    const rows = new Map(); // transfer ID -> { row, bar, text, button, last }
    panel.onTransfer = (tr) => {
        let r = rows.get(tr.id);
        if (!r) {
            r = {
                bar: el('div', { class: 'bar' }),
                text: el('span', { class: 'transfer-text' }),
                button: el('button', { class: 'icon', title: 'Cancel' }, '✕'),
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
                    el('span', { class: 'transfer-kind' }, tr.kind === 'upload' ? '↑' : '↓'),
                    el('span', { class: 'transfer-name', title: `${tr.name} → ${tr.dest}` }, tr.name),
                    r.button,
                ),
                el('div', { class: 'progress' }, r.bar),
                r.text,
            );
            rows.set(tr.id, r);
            transfersEl.append(r.row);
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
            r.text.textContent = `${tr.kind === 'upload' ? 'Uploaded' : 'Saved'} ${formatSize(tr.total)}${files} → ${tr.dest}`;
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

    // Folder for files dropped at `target`: the folder row under the pointer, else the selected folder.
    panel.dropDir = (target) => target?.closest('.tree-row.dir')?.dataset.path ?? targetDir();
    panel.uploadPaths = (dir, paths) => run(async () => {
        await UploadPaths(tab.connId, dir, paths);
    });
    panel.uploadDropped = (dir, files) => run(() => uploadFromPage(tab, dir, files));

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
        tree.replaceChildren();
        setStatus('');
    };
    return panel;
}

// Transfer progress goes to the files panel of the tab that owns the connection.
EventsOn('transfer:update', (tr) => {
    for (const tab of tabs) {
        if (tab.connId === tr.connId) tab.sftp.onTransfer(tr);
    }
});

// ---------- Drag and drop ----------
//
// Files dropped on a files panel are uploaded into the folder under the pointer.
// Three ways in, depending on the webview:
//  1. Windows (WebView2): Wails resolves real paths and calls OnFileDrop.
//  2. A text/uri-list with file:// URIs: real paths, handled in our drop listener.
//  3. Otherwise (WebKitGTK, whose native drop Wails cannot always read): the page
//     reads the files' contents and uploads them in chunks (uploadFromPage).

function tabForPanel(target) {
    const panelEl = target?.closest?.('.sftp');
    const tab = [...tabs].find((t) => t.sftp.root === panelEl);
    return tab && tab.state === 'connected' ? tab : null;
}

let lastPageDrop = 0;

OnFileDrop((x, y, paths) => {
    if (Date.now() - lastPageDrop < 2000) return; // already handled by the page listener
    const target = document.elementFromPoint(x, y);
    const tab = tabForPanel(target);
    if (tab && paths?.length) tab.sftp.uploadPaths(tab.sftp.dropDir(target), paths);
}, true);

const isFileDrag = (e) => [...(e.dataTransfer?.types ?? [])].some((t) => t === 'Files' || t === 'text/uri-list');

// Never let the webview open a dropped file as a page.
window.addEventListener('dragover', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = tabForPanel(e.target) ? 'copy' : 'none';
}, true);

window.addEventListener('drop', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    if (CanResolveFilePaths()) return; // Windows: Wails resolves the paths (way 1)

    const tab = tabForPanel(e.target);
    if (!tab) return;
    lastPageDrop = Date.now();
    const dir = tab.sftp.dropDir(e.target);

    const paths = (e.dataTransfer.getData('text/uri-list') || '')
        .split(/\r?\n/)
        .filter((line) => line.startsWith('file://'))
        .map(fileUriToPath)
        .filter(Boolean);
    if (paths.length) {
        tab.sftp.uploadPaths(dir, paths);
        return;
    }
    // Entries must be taken now: the DataTransfer is emptied after this handler returns.
    const entries = [...(e.dataTransfer.items ?? [])].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
    const files = entries.length ? entries : [...e.dataTransfer.files];
    if (files.length) tab.sftp.uploadDropped(dir, files);
}, true);

function fileUriToPath(uri) {
    try {
        const url = new URL(uri);
        const p = decodeURIComponent(url.pathname);
        return /^\/[A-Za-z]:\//.test(p) ? p.slice(1).replaceAll('/', '\\') : p; // file:///C:/x -> C:\x
    } catch {
        return null;
    }
}

// Lists the files under dropped FileSystemEntry objects (or plain File objects)
// as { file, rel } plus the folders to create, with "/"-separated relative paths.
async function collectDropped(items) {
    const files = [];
    const dirs = [];
    const fileOf = (entry) => new Promise((resolve, reject) => entry.file(resolve, reject));
    const readAll = async (reader) => {
        const out = [];
        for (;;) {
            const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
            if (!batch.length) return out;
            out.push(...batch);
        }
    };
    const walk = async (entry, rel) => {
        if (entry.isDirectory) {
            dirs.push(rel);
            for (const child of await readAll(entry.createReader())) await walk(child, `${rel}/${child.name}`);
        } else if (entry.isFile) {
            files.push({ file: await fileOf(entry), rel });
        }
    };
    for (const item of items) {
        if (item instanceof File) files.push({ file: item, rel: item.name });
        else await walk(item, item.name);
    }
    return { files, dirs };
}

function bufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
}

// Uploads from the page are reported through the same transfer rows as backend ones.
const pageTransfers = new Map(); // id -> { cancelled }
const UPLOAD_CHUNK = 1 << 20;

async function uploadFromPage(tab, dir, items) {
    const connId = tab.connId;
    const id = `page-${Date.now()}`;
    const state = { cancelled: false };
    pageTransfers.set(id, state);
    const info = {
        id, connId, kind: 'upload', dest: dir, total: -1, done: 0, files: 0, state: 'running', error: '',
        name: items.length > 1 ? `${items[0].name} and ${items.length - 1} more` : items[0].name,
    };
    const report = () => tab.sftp.onTransfer({ ...info });
    report();

    let current = null;
    try {
        const { files, dirs } = await collectDropped(items);
        info.total = files.reduce((sum, f) => sum + f.file.size, 0);
        info.files = files.length;
        report();
        for (const rel of dirs) await SftpMkdirAll(connId, joinPath(dir, rel));

        let lastReport = 0;
        for (const { file, rel } of files) {
            current = joinPath(dir, rel);
            let offset = 0;
            do {
                if (state.cancelled) throw new Error('cancelled');
                const chunk = await file.slice(offset, offset + UPLOAD_CHUNK).arrayBuffer();
                await UploadChunk(connId, current, offset, bufferToBase64(chunk));
                offset += chunk.byteLength;
                info.done += chunk.byteLength;
                if (performance.now() - lastReport > 150) {
                    lastReport = performance.now();
                    report();
                }
            } while (offset < file.size);
            current = null;
        }
        info.state = 'done';
    } catch (err) {
        info.state = state.cancelled ? 'cancelled' : 'error';
        info.error = errText(err);
        if (current) SftpRemove(connId, current, false).catch(() => {}); // drop the partial file
    } finally {
        pageTransfers.delete(id);
        report();
    }
}

function showSftp(tab, show) {
    if (tab.state !== 'connected') return;
    tab.sftp.root.classList.toggle('hidden', !show);
    tab.sftpBtn.classList.toggle('on', show);
    if (show) tab.sftp.open();
    requestAnimationFrame(() => tab.fit.fit());
}

function toggleSftp(tab) {
    showSftp(tab, tab.sftp.root.classList.contains('hidden'));
}

// ---------- Snippets ----------

// The palette lists saved commands; Enter or a click types the chosen one into
// the active tab, or every connected tab with "Send to all open tabs". Editing
// and deleting close the palette first (dialogs open one at a time), then reopen it.
let snippetsToAll = false;

async function openSnippets() {
    for (;;) {
        let list;
        try {
            list = await ListSnippets();
        } catch (err) {
            return alertBox('Could not load snippets', errText(err));
        }
        let chosen = null;
        await showDialog($('#snippets-dialog'), {
            setup: () => setupSnippetPalette(list, (c) => {
                chosen = c;
                $('#snippets-dialog').close('done');
            }),
            collect: () => { snippetsToAll = $('#snippet-all').checked; },
        });
        if (!chosen) {
            activeTab?.term.focus();
            return;
        }
        if (chosen.kind === 'send') return sendSnippet(chosen.snippet, snippetsToAll);
        if (chosen.kind === 'edit') await editSnippet(chosen.snippet);
        if (chosen.kind === 'delete' && await confirmBox('Delete snippet?', chosen.snippet.name, { okLabel: 'Delete' })) {
            await DeleteSnippet(chosen.snippet.id).catch((err) => alertBox('Could not delete the snippet', errText(err)));
        }
    }
}

function setupSnippetPalette(list, choose) {
    const search = $('#snippet-search');
    const listEl = $('#snippet-list');
    let shown = [];
    let selected = 0;
    const render = () => {
        const q = search.value.trim().toLowerCase();
        shown = list.filter((s) => !q || s.name.toLowerCase().includes(q) || s.command.toLowerCase().includes(q));
        selected = Math.min(selected, Math.max(shown.length - 1, 0));
        listEl.replaceChildren(...shown.map((s, i) => el('li', {
            class: i === selected ? 'selected' : '',
            title: s.command,
            onclick: () => choose({ kind: 'send', snippet: s }),
        },
            el('span', { class: 'snippet-text' },
                el('span', { class: 'snippet-name' }, s.name),
                el('span', { class: 'snippet-command' }, s.command.split('\n').join(' ⏎ ')),
            ),
            s.run ? el('span', { class: 'snippet-run', title: 'Presses Enter after the command' }, 'runs') : '',
            el('button', { type: 'button', class: 'icon', title: 'Edit', onclick: (e) => { e.stopPropagation(); choose({ kind: 'edit', snippet: s }); } }, '✎'),
            el('button', { type: 'button', class: 'icon', title: 'Delete', onclick: (e) => { e.stopPropagation(); choose({ kind: 'delete', snippet: s }); } }, '✕'),
        )));
        listEl.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
        $('#snippet-empty').classList.toggle('hidden', list.length > 0);
    };
    search.value = '';
    search.oninput = () => { selected = 0; render(); };
    search.onkeydown = (e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            selected = Math.max(0, Math.min(shown.length - 1, selected + (e.key === 'ArrowDown' ? 1 : -1)));
            render();
        }
    };
    // Enter sends the selected snippet from anywhere in the palette except a button.
    $('#snippets-dialog').onkeydown = (e) => {
        if (e.key !== 'Enter' || e.target.tagName === 'BUTTON') return;
        e.preventDefault();
        if (shown[selected]) choose({ kind: 'send', snippet: shown[selected] });
    };
    $('#snippet-new').onclick = () => choose({ kind: 'edit', snippet: null });
    $('#snippet-all').checked = snippetsToAll;
    $('#snippet-all').onchange = () => search.focus();
    render();
    requestAnimationFrame(() => search.focus());
}

// Opens the editor for a new (null) or existing snippet.
async function editSnippet(snippet) {
    const form = $('#snippet-edit-dialog form');
    const { action, data } = await showDialog($('#snippet-edit-dialog'), {
        setup: () => {
            $('#snippet-edit-title').textContent = snippet ? 'Edit snippet' : 'New snippet';
            form.elements.name.value = snippet?.name ?? '';
            form.elements.command.value = snippet?.command ?? '';
            form.elements.run.checked = snippet?.run ?? true;
            requestAnimationFrame(() => form.elements[snippet ? 'command' : 'name'].focus());
        },
        collect: () => ({
            id: snippet?.id ?? '',
            name: form.elements.name.value,
            command: form.elements.command.value,
            run: form.elements.run.checked,
        }),
    });
    if (action !== 'save') return;
    try {
        await SaveSnippet(data);
    } catch (err) {
        await alertBox('Could not save the snippet', errText(err));
    }
}

// Types a snippet as if from the keyboard: each line ends with Enter, and the
// last one too when the snippet runs.
function sendSnippet(snippet, toAll) {
    const targets = toAll ? [...tabs].filter((t) => t.state === 'connected') : [activeTab].filter((t) => t?.state === 'connected');
    if (!targets.length) return alertBox('No open terminal', 'Connect a session or open a local shell first.');
    const text = snippet.command.split('\n').join('\r') + (snippet.run ? '\r' : '');
    for (const t of targets) Write(t.connId, text).catch(() => {});
    activeTab?.term.focus();
}

$('#open-snippets').addEventListener('click', openSnippets);

// ---------- Host key confirmation ----------

EventsOn('hostkey:confirm', async (req) => {
    const ok = await confirmBox(
        'Unknown host',
        `The authenticity of host ${req.host} can't be established.\n\n` +
        `${req.keyType} key fingerprint:\n${req.fingerprint}\n\n` +
        'Trust this host and remember its key?',
        { okLabel: 'Trust' },
    );
    ConfirmHostKey(req.id, ok);
});

// A refused changed host key can be replaced, after a clear warning: it is
// expected after a server reinstall, and a sign of an attack otherwise.
async function offerNewHostKey(msg) {
    const m = msg.match(/HOST KEY CHANGED for (\S+) \(was (\S+), now (\S+)\)/);
    if (!m) return false;
    const [, host, was, now] = m;
    const ok = await confirmBox(
        'Host key changed',
        `The key of ${host} is not the one Gophershell knows.\n\n` +
        `Known key:\n${was}\n\nNew key:\n${now}\n\n` +
        'This happens when the server was reinstalled or its keys were regenerated. It can also mean someone ' +
        'is intercepting the connection. Only trust the new key if you know why it changed, ideally after ' +
        'comparing the fingerprint with the server\'s administrator.',
        { okLabel: 'Trust new key', risky: true },
    );
    if (!ok) return false;
    try {
        await TrustChangedHostKey(host);
        return true;
    } catch (err) {
        await alertBox('Could not save the new key', errText(err));
        return false;
    }
}

// ---------- Login questions ----------

// The server asks questions during login (keyboard-interactive): one-time codes,
// second factors, or a password it asks for itself. One field per question;
// hidden ones are password fields.
EventsOn('auth:prompt', async (req) => {
    const box = $('#auth-questions');
    const { action, data } = await showDialog($('#auth-dialog'), {
        setup: () => {
            $('#auth-host').textContent = req.host;
            $('#auth-instruction').textContent = req.instruction ?? '';
            $('#auth-instruction').classList.toggle('hidden', !req.instruction);
            box.replaceChildren(...req.questions.map((q, i) => el('label', {},
                q.trim(),
                el('input', { type: req.echos[i] ? 'text' : 'password', autocomplete: 'off', spellcheck: 'false' }),
            )));
            requestAnimationFrame(() => box.querySelector('input')?.focus());
        },
        collect: () => {
            const answers = [...box.querySelectorAll('input')].map((input) => input.value);
            box.replaceChildren(); // do not keep answers in the page
            return answers;
        },
    });
    AnswerAuthPrompt(req.id, action === 'ok' ? data : [], action === 'ok');
});

// Shows a popup in the bottom right when GitHub has a newer release. Errors are
// ignored: being offline is no reason to bother the user.
async function checkForUpdate() {
    if (!settings.checkUpdates) return;
    try {
        const info = await CheckUpdate();
        if (info.available) showUpdateToast(info, await Version());
    } catch {}
}

// With canInstall the popup updates in place: download, then restart. Otherwise
// (no checksums for this platform, or a binary folder that is not writable) it
// links to the release page.
function showUpdateToast(info, current) {
    const toast = $('#update-toast');
    const main = $('#update-toast-main');
    const notes = $('#update-toast-notes');
    const text = $('#update-toast-text');
    const hide = () => toast.classList.add('hidden');
    $('#update-toast-title').textContent = `Gophershell ${info.latest} is available`;
    text.textContent = `You have ${current}.`;
    notes.classList.toggle('hidden', !info.canInstall);
    notes.onclick = () => OpenURL(info.url);
    main.disabled = false;
    if (!info.canInstall) {
        main.textContent = 'Download';
        main.onclick = () => { OpenURL(info.url); hide(); };
    } else {
        main.textContent = 'Update now';
        main.onclick = async () => {
            main.disabled = true;
            text.textContent = 'Downloading…';
            EventsOn('update:progress', (pct) => { text.textContent = `Downloading… ${pct}%`; });
            try {
                await InstallUpdate();
                text.textContent = `${info.latest} is installed. Restart to use it.`;
                main.textContent = 'Restart now';
                main.disabled = false;
                main.onclick = restartForUpdate;
            } catch (err) {
                text.textContent = `Update failed: ${errText(err)}`;
                main.textContent = 'Download';
                main.disabled = false;
                main.onclick = () => { OpenURL(info.url); hide(); };
            } finally {
                EventsOff('update:progress');
            }
        };
    }
    toast.classList.remove('hidden');
}

async function restartForUpdate() {
    const open = [...tabs].filter((t) => t.state === 'connected').length;
    if (open && !(await confirmBox('Restart Gophershell?', `${open} open ${open === 1 ? 'tab closes' : 'tabs close'}. Saved sessions stay.`, { okLabel: 'Restart' }))) return;
    RestartApp().catch((err) => alertBox('Could not restart', `${errText(err)}\n\nThe update is installed; start Gophershell again to use it.`));
}

$('#update-toast-close').addEventListener('click', () => $('#update-toast').classList.add('hidden'));

activate(null);
loadSettings()
    .then(refreshSessions)
    .then(() => importSessions({ startup: true }))
    .then(checkForUpdate);
