import '@xterm/xterm/css/xterm.css';
import './style.css';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import {
    ListSessions, SaveSession, DeleteSession,
    ScanSSHConfig, ImportSessions,
    Connect, StartShell, Write, Resize, Disconnect, ConfirmHostKey,
    SftpHome, SftpList, SftpDownload, SftpUpload, SftpMkdir, SftpRemove,
} from '../wailsjs/go/main/App';
import { EventsOn, EventsOff, ClipboardGetText, ClipboardSetText } from '../wailsjs/runtime/runtime';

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

function b64ToBytes(b64) {
    const bin = atob(b64);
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

async function confirmBox(title, message, { okLabel = 'OK', cancel = true } = {}) {
    const { action } = await showDialog($('#confirm-dialog'), {
        setup: () => {
            $('#confirm-title').textContent = title;
            $('#confirm-message').textContent = message;
            $('#confirm-ok').textContent = okLabel;
            $('#confirm-cancel').classList.toggle('hidden', !cancel);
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
async function promptBox(title, message, { password = false } = {}) {
    const dlg = $('#prompt-dialog');
    const input = dlg.querySelector('input');
    const { action, data } = await showDialog(dlg, {
        setup: () => {
            $('#prompt-title').textContent = title;
            $('#prompt-message').textContent = message;
            input.type = password ? 'password' : 'text';
            input.value = '';
            requestAnimationFrame(() => input.focus());
        },
        collect: () => {
            const value = input.value;
            input.value = '';
            return value;
        },
    });
    return action === 'ok' ? data : null;
}

// ---------- Sessions ----------

function syncKeyField() {
    const form = $('#session-dialog form');
    form.querySelector('.key-only').classList.toggle('hidden', form.elements.authType.value !== 'key');
}
$('#session-dialog select[name=authType]').addEventListener('change', syncKeyField);

async function refreshSessions() {
    let sessions = [];
    try {
        sessions = await ListSessions();
    } catch (err) {
        await alertBox('Could not load sessions', errText(err));
    }
    const list = $('#session-list');
    list.replaceChildren(...sessions.map((s) => {
        const action = (label, title, fn) => el('button', {
            class: 'icon',
            title,
            onclick: (e) => { e.stopPropagation(); fn(); },
        }, label);
        return el('li', {
            class: 'session',
            title: `${s.user}@${s.host}:${s.port}`,
            ondblclick: () => openSession(s),
        },
            el('span', { class: 'session-name' }, s.name),
            el('span', { class: 'session-actions' },
                action('▶', 'Connect', () => openSession(s)),
                action('✎', 'Edit', () => editSession(s)),
                action('✕', 'Delete', () => deleteSession(s)),
            ),
        );
    }));
    if (sessions.length === 0) {
        list.append(el('li', { class: 'hint' }, 'No sessions yet. Click + to add one.'));
    }
    return sessions;
}

async function editSession(session) {
    const dlg = $('#session-dialog');
    const form = dlg.querySelector('form');
    const { action, data } = await showDialog(dlg, {
        setup: () => {
            form.reset();
            $('#session-dialog-title').textContent = session ? 'Edit session' : 'New session';
            if (session) {
                for (const key of ['name', 'host', 'user', 'port', 'authType', 'keyPath']) {
                    form.elements[key].value = session[key] ?? '';
                }
            }
            syncKeyField();
        },
        collect: () => Object.fromEntries(new FormData(form)),
    });
    if (action !== 'save') return;

    try {
        await SaveSession({ ...data, id: session?.id ?? '', port: Number(data.port) || 22 });
        await refreshSessions();
    } catch (err) {
        await alertBox('Could not save session', errText(err));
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

// On startup, only shows the dialog when ~/.ssh/config has hosts that are not saved yet.
async function importFromSshConfig({ startup = false } = {}) {
    let candidates;
    try {
        candidates = await ScanSSHConfig();
    } catch (err) {
        if (!startup) await alertBox('Could not read ~/.ssh/config', errText(err));
        return;
    }
    const fresh = candidates.filter((c) => !c.exists);
    if (startup && fresh.length === 0) return;
    if (candidates.length === 0) {
        await alertBox('Nothing to import', 'No hosts found in ~/.ssh/config.');
        return;
    }

    const list = $('#import-list');
    const rows = candidates.map((c, i) => {
        const s = c.session;
        const box = el('input', { type: 'checkbox', 'data-index': i });
        box.checked = !c.exists;
        box.disabled = c.exists;
        const details = [`${s.user}@${s.host}:${s.port}`, authLabels[s.authType] ?? s.authType];
        if (s.keyPath) details.push(s.keyPath);
        if (c.exists) details.push('already saved');
        if (c.note) details.push(c.note);
        return el('li', {}, el('label', {}, box,
            el('span', {}, el('b', {}, s.name), el('span', { class: 'detail' }, details.join(' · '))),
        ));
    });
    const { action, data: chosen } = await showDialog($('#import-dialog'), {
        setup: () => {
            list.replaceChildren(...rows);
            $('#import-message').textContent = fresh.length
                ? `Found ${fresh.length} new host(s). Select the ones to add as sessions.`
                : 'All hosts are already saved.';
            $('#import-ok').disabled = fresh.length === 0;
        },
        collect: () => [...list.querySelectorAll('input:checked')]
            .map((box) => candidates[Number(box.dataset.index)].session),
    });
    if (action !== 'ok' || chosen.length === 0) return;
    try {
        await ImportSessions(chosen);
    } catch (err) {
        await alertBox('Import failed', errText(err));
    }
    await refreshSessions();
}

$('#import-sessions').addEventListener('click', () => importFromSshConfig());

// ---------- Tabs ----------

const tabs = new Set();
let activeTab = null;

const termTheme = {
    background: '#1e1f22',
    foreground: '#d8dae0',
    cursor: '#d8dae0',
    selectionBackground: '#4f8cff55',
};

function createTab(session) {
    const term = new Terminal({
        cursorBlink: true,
        fontFamily: '"JetBrainsMono Nerd Font", "JetBrains Mono", "Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace',
        fontSize: 14,
        scrollback: 10000,
        theme: termTheme,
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
    tab.sftpBtn = el('button', {
        class: 'icon',
        title: 'Toggle SFTP browser',
        onclick: (e) => { e.stopPropagation(); toggleSftp(tab); },
    }, '⇅');
    tab.header = el('div', { class: 'tab', onclick: () => activate(tab), title: `${session.user}@${session.host}` },
        tab.status,
        el('span', {}, session.name),
        tab.sftpBtn,
        el('button', { class: 'icon', title: 'Close', onclick: (e) => { e.stopPropagation(); closeTab(tab); } }, '✕'),
    );
    tab.sftp = buildSftpPanel(tab);
    tab.pane = el('div', { class: 'pane' }, termEl, tab.sftp.root);

    $('#tabs').append(tab.header);
    $('#panes').append(tab.pane);
    term.open(termEl);

    term.onData((data) => {
        if (tab.state === 'connected') {
            Write(tab.connId, data).catch(() => {});
        } else if (tab.state === 'closed' && data === '\r') {
            connectTab(tab);
        }
    });
    term.onResize(({ cols, rows }) => {
        if (tab.state === 'connected') Resize(tab.connId, cols, rows).catch(() => {});
    });
    term.attachCustomKeyEventHandler((e) => {
        if (e.type !== 'keydown' || !e.ctrlKey || !e.shiftKey) return true;
        if (e.code === 'KeyC') {
            const selection = term.getSelection();
            if (selection) ClipboardSetText(selection);
            return false;
        }
        if (e.code === 'KeyV') {
            ClipboardGetText().then((text) => text && term.paste(text));
            return false;
        }
        return true;
    });
    tab.resizeObserver = new ResizeObserver(() => {
        if (activeTab === tab) fit.fit();
    });
    tab.resizeObserver.observe(termEl);

    tabs.add(tab);
    activate(tab);
    return tab;
}

function activate(tab) {
    activeTab = tab;
    for (const t of tabs) {
        t.header.classList.toggle('active', t === tab);
        t.pane.classList.toggle('hidden', t !== tab);
    }
    $('#empty').classList.toggle('hidden', tabs.size > 0);
    if (tab) {
        requestAnimationFrame(() => {
            tab.fit.fit();
            tab.term.focus();
        });
    }
}

function setState(tab, state) {
    tab.state = state;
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

function markClosed(tab, message) {
    if (tab.state === 'disposed') return;
    detach(tab);
    setState(tab, 'closed');
    tab.term.writeln(`\r\n\x1b[90m${message} Press Enter to reconnect.\x1b[0m`);
}

async function openSession(session) {
    const tab = createTab(session);
    await connectTab(tab);
}

// Connects with the given secret; prompts for a key passphrase when the backend asks for one.
async function connectWithPrompts(session, secret) {
    try {
        return await Connect(session, secret);
    } catch (err) {
        if (!errText(err).includes('passphrase required')) throw err;
        const passphrase = await promptBox('Key passphrase', session.keyPath, { password: true });
        if (passphrase === null) return null;
        return await Connect(session, passphrase);
    }
}

async function connectTab(tab) {
    const s = tab.session;
    setState(tab, 'connecting');
    tab.term.writeln(`\x1b[90mConnecting to ${s.user}@${s.host}:${s.port}...\x1b[0m`);

    let secret = '';
    if (s.authType === 'password') {
        secret = await promptBox('Password', `${s.user}@${s.host}`, { password: true });
        if (secret === null) return markClosed(tab, 'Cancelled.');
    }

    let id;
    try {
        id = await connectWithPrompts(s, secret);
    } catch (err) {
        tab.term.writeln(`\x1b[31m${errText(err)}\x1b[0m`);
        if (errText(err).includes('unable to authenticate')) {
            tab.term.writeln('\x1b[33mAuthentication failed: wrong password, or the key is not in the server\'s ~/.ssh/authorized_keys.\x1b[0m');
        }
        return markClosed(tab, 'Connection failed.');
    }
    if (id === null) return markClosed(tab, 'Cancelled.');
    if (tab.state === 'disposed') {
        Disconnect(id);
        return;
    }

    tab.connId = id;
    EventsOn(`term:data:${id}`, (b64) => tab.term.write(b64ToBytes(b64)));
    EventsOn(`term:closed:${id}`, () => markClosed(tab, 'Connection closed.'));

    try {
        tab.fit.fit();
        await StartShell(id, tab.term.cols, tab.term.rows);
    } catch (err) {
        tab.term.writeln(`\x1b[31m${errText(err)}\x1b[0m`);
        Disconnect(id);
        return markClosed(tab, 'Could not start shell.');
    }
    setState(tab, 'connected');
    tab.sftp.path = null;
    if (activeTab === tab) tab.term.focus();
}

function closeTab(tab) {
    if (tab.connId) Disconnect(tab.connId);
    detach(tab);
    tab.state = 'disposed';
    tab.resizeObserver.disconnect();
    tab.term.dispose();
    tab.header.remove();
    tab.pane.remove();
    tabs.delete(tab);
    if (activeTab === tab) activate([...tabs].at(-1) ?? null);
}

// ---------- SFTP panel ----------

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

function formatDate(unix) {
    const d = new Date(unix * 1000);
    return d.toLocaleDateString(undefined, { year: '2-digit', month: '2-digit', day: '2-digit' });
}

function buildSftpPanel(tab) {
    const pathInput = el('input', { spellcheck: 'false' });
    const tbody = el('tbody');
    const status = el('div', { class: 'sftp-status' });
    const panel = { root: null, path: null };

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

    const load = (dir) => run(async () => {
        const entries = await SftpList(tab.connId, dir);
        panel.path = dir;
        pathInput.value = dir;
        tbody.replaceChildren(...entries.map((entry) => fileRow(entry)));
        setStatus(`${entries.length} items`);
    });

    const download = (entry) => run(async () => {
        setStatus(`Downloading ${entry.name}...`);
        const local = await SftpDownload(tab.connId, joinPath(panel.path, entry.name));
        setStatus(local ? `Saved to ${local}` : '');
    });

    const remove = (entry) => run(async () => {
        const kind = entry.isDir ? 'directory' : 'file';
        if (!(await confirmBox(`Delete ${kind}`, `Delete ${joinPath(panel.path, entry.name)}?`, { okLabel: 'Delete' }))) return;
        await SftpRemove(tab.connId, joinPath(panel.path, entry.name), entry.isDir);
        await load(panel.path);
    });

    const fileRow = (entry) => {
        const actions = el('span', { class: 'row-actions' });
        if (!entry.isDir) {
            actions.append(el('button', { class: 'icon', title: 'Download', onclick: () => download(entry) }, '↓'));
        }
        actions.append(el('button', { class: 'icon', title: 'Delete', onclick: () => remove(entry) }, '✕'));
        return el('tr', {
            class: entry.isDir ? 'dir' : 'file',
            title: `${entry.mode}  ${entry.name}`,
            ondblclick: () => (entry.isDir ? load(joinPath(panel.path, entry.name)) : download(entry)),
        },
            el('td', { class: 'name' }, entry.isDir ? `${entry.name}/` : entry.name),
            el('td', { class: 'size' }, entry.isDir ? '' : formatSize(entry.size)),
            el('td', { class: 'date' }, formatDate(entry.modTime)),
            el('td', {}, actions),
        );
    };

    pathInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') load(pathInput.value.trim() || '/');
    });

    const button = (label, title, fn) => el('button', { title, onclick: fn }, label);
    panel.root = el('div', { class: 'sftp hidden' },
        el('div', { class: 'sftp-toolbar' },
            button('↑', 'Parent directory', () => load(parentPath(panel.path ?? '/'))),
            pathInput,
            button('⟳', 'Refresh', () => load(panel.path ?? '/')),
            button('⤒', 'Upload files', () => run(async () => {
                setStatus('Uploading...');
                const count = await SftpUpload(tab.connId, panel.path);
                await load(panel.path);
                setStatus(count ? `Uploaded ${count} file(s)` : '');
            })),
            button('+', 'New folder', () => run(async () => {
                const name = await promptBox('New folder', `Create in ${panel.path}`);
                if (!name) return;
                await SftpMkdir(tab.connId, joinPath(panel.path, name));
                await load(panel.path);
            })),
        ),
        el('div', { class: 'sftp-list' }, el('table', {}, tbody)),
        status,
    );

    panel.open = () => run(async () => {
        await load(panel.path ?? (await SftpHome(tab.connId)));
    });
    return panel;
}

function toggleSftp(tab) {
    if (tab.state !== 'connected') return;
    const hidden = tab.sftp.root.classList.toggle('hidden');
    tab.sftpBtn.classList.toggle('on', !hidden);
    if (!hidden) tab.sftp.open();
    requestAnimationFrame(() => tab.fit.fit());
}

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

activate(null);
refreshSessions().then(() => importFromSshConfig({ startup: true }));
