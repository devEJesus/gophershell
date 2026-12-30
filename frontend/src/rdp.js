// Remote desktop: IronRDP's web client in a tab.
// The client is large (WebAssembly), so it is loaded when first used.

import { OpenRDP, RDPError, SessionSecret, SetResolution, SetJumpSecret, TrustRDPCertificate } from '../wailsjs/go/main/App';
import { $, el, errText, icon } from './util.js';
import { alertBox, promptSecret, showDialog } from './dialogs.js';
import { views } from './state.js';
import { offerNewHostKey, updateSavedSecret } from './connect.js';
import { editSession, noteSessionUsed, refreshSessions, renderSessions } from './sessions.js';
import { addViewTab, closeView, noteTabsChanged, setTabColor } from './tabs.js';
import { installClipboard } from './rdpclipboard.js';

// Desktop sizes offered besides "Fit window".
const RESOLUTIONS = ['1280x720', '1366x768', '1600x900', '1920x1080', '2560x1440'];

// IronErrorKind values that mean the account was refused.
const WRONG_LOGIN = new Set([1, 2]);

let backend; // the loaded RDP module

const onScreen = (entry) => !entry.pane.classList.contains('hidden');

async function loadClient() {
    // Before the component, which looks for the clipboard when it is created.
    installClipboard(() => [...views].some((v) => onScreen(v) && v.shareClipboard));
    if (backend) return backend;
    await import('@devolutions/iron-remote-desktop');
    const rdp = await import('@devolutions/iron-remote-desktop-rdp');
    await rdp.init('warn');
    backend = rdp;
    return rdp;
}

// Quick connection from the command palette.
export async function openRdp() {
    const password = $('#rdp-password');
    const { action, data } = await showDialog($('#rdp-dialog'), {
        collect: () => {
            const values = {
                host: $('#rdp-host').value.trim(),
                port: Number($('#rdp-port').value),
                user: $('#rdp-user').value,
                password: password.value,
                domain: $('#rdp-domain').value.trim(),
            };
            password.value = '';
            return values;
        },
    });
    if (action !== 'ok') return;
    const { password: typed, ...target } = data;
    // Without an id the session is not saved yet.
    openDesktop({ ...target, id: '', name: target.host, protocol: 'rdp' }, typed);
}

// Sessions whose keyring password did not get them in: ask again.
const rejected = new Set();

// Opens a saved remote desktop session.
export const openRdpSession = (session) => openDesktop(session, '');

// What to say about a failed connection. IronRDP's errors are objects with
// methods, not Error instances; the proxy knows more when it was the problem.
function explain(err, failure) {
    if (failure?.message) return failure.message;
    if (WRONG_LOGIN.has(err?.kind?.())) return 'Wrong user name or password.';
    if (typeof err?.backtrace === 'function') return err.backtrace().split('\n')[0];
    return errText(err);
}

// A ticket for the proxy, asking for whatever the jump host needs first.
// Returns null when the user cancels.
async function openTicket(session) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await OpenRDP(session.host, session.port, session.jumpHost ?? '');
        } catch (err) {
            const msg = errText(err);
            if (attempt >= 3) throw err;
            if (msg.includes('HOST KEY CHANGED') && await offerNewHostKey(msg)) continue;
            const jump = msg.match(/^jump host (password|passphrase) (required|wrong): (\S+)$/);
            if (!jump) throw err;
            const [, kind, , hop] = jump;
            const typed = await promptSecret(kind === 'passphrase' ? 'Jump host key passphrase' : 'Jump host password', hop, undefined);
            if (!typed) return null;
            await SetJumpSecret(hop, typed.value);
        }
    }
}

// Desktop size to ask the server for; "Fit window" follows the view.
function desktopSize(resolution, area) {
    if (resolution) {
        const [width, height] = resolution.split('x').map(Number);
        return { width, height };
    }
    const rect = area.getBoundingClientRect();
    return { width: Math.max(640, Math.floor(rect.width / 2) * 2), height: Math.max(480, Math.floor(rect.height)) };
}

function openDesktop(session, password) {
    const entry = { session, state: 'connecting', shareClipboard: true };
    let attempt = 0;
    let live = null; // what the current attempt has to take down
    let noteTimer;

    const status = el('span', { class: 'tab-status connecting' });
    const label = el('span', { class: 'tab-label' }, session.name);
    const title = el('span', { class: 'rdp-title' });
    const note = el('span', { class: 'rdp-note', role: 'status' });
    const say = (text) => {
        note.textContent = note.title = text;
        clearTimeout(noteTimer);
        noteTimer = setTimeout(() => { note.textContent = note.title = ''; }, 20000);
    };
    const area = el('div', { class: 'rdp-area' });
    const notice = el('div', { class: 'rdp-notice hidden' });
    const picker = el('input', { type: 'file', multiple: true, class: 'hidden' });
    const send = el('button', {
        disabled: true,
        title: 'Puts files on the remote clipboard: paste them in a folder there with Ctrl+V. Files cannot be copied back yet.',
        onclick: () => picker.click(),
    }, 'Copy files…');
    const resolution = el('select', { class: 'rdp-resolution', title: 'Resolution of the remote desktop', 'aria-label': 'Resolution' },
        el('option', { value: '' }, 'Fit window'),
        ...RESOLUTIONS.map((r) => el('option', { value: r }, r.replace('x', ' × '))),
    );
    resolution.value = session.resolution ?? '';
    const share = el('input', { type: 'checkbox' });
    share.checked = true;

    const saveBtn = el('button', {
        class: `icon${session.id ? ' hidden' : ''}`,
        title: 'Save as session',
        onclick: async (e) => {
            e.stopPropagation();
            const { name, host, port, user, domain } = entry.session;
            const saved = await editSession({ id: '', protocol: 'rdp', name, host, port, user, domain, resolution: resolution.value });
            if (!saved) return;
            entry.session = saved;
            setTabColor(entry, saved.color);
            label.textContent = saved.name;
            saveBtn.classList.add('hidden');
            noteTabsChanged();
            renderSessions();
        },
    }, icon('star'));

    const setState = (state) => {
        entry.state = state;
        status.className = `tab-status ${state}`;
        status.title = state;
        send.disabled = state !== 'connected';
        const to = `${entry.session.user}@${entry.session.host}:${entry.session.port}`;
        title.textContent = state === 'connecting' ? `${to} · connecting…` : to;
        renderSessions();
    };

    // The client keeps sending the clipboard while its tab is hidden; its own
    // pause for uploads stops that.
    const syncClipboard = () => {
        if (!live?.files || entry.state !== 'connected') return;
        if (onScreen(entry) && entry.shareClipboard) live.files.onUploadFinished?.();
        else live.files.onUploadStarted?.();
    };
    const applySize = () => {
        // A hidden tab has no size to fit.
        if (entry.state !== 'connected' || !onScreen(entry)) return;
        const next = desktopSize(resolution.value, area);
        if (next.width === live.size.width && next.height === live.size.height) return;
        live.size = next;
        live.ui.resize(next.width, next.height);
    };

    const tearDown = () => {
        attempt++;
        if (!live) return;
        clearTimeout(live.resizeTimer);
        live.observer?.disconnect();
        try {
            live.ui?.shutdown();
        } catch {}
        live.view.remove();
        live = null;
    };

    // The tab stays when a connection ends, so it can be opened again.
    const ended = (message, failure) => {
        tearDown();
        setState('closed');
        const trust = failure?.changed
            ? el('button', {
                class: 'danger',
                title: 'Only if you know why the certificate changed, for example a reinstalled server',
                onclick: async () => {
                    try {
                        await TrustRDPCertificate(failure.changed);
                        connect();
                    } catch (err) {
                        say(errText(err));
                    }
                },
            }, 'Trust new certificate')
            : '';
        notice.replaceChildren(
            el('p', {}, message.charAt(0).toUpperCase() + message.slice(1)),
            failure?.changed ? el('p', { class: 'muted' }, 'This is expected after the server was reinstalled. It can also mean someone is intercepting the connection.') : '',
            el('div', { class: 'row' },
                el('button', { class: 'primary', onclick: () => connect() }, 'Reconnect'),
                trust,
                el('button', { onclick: () => entry.close() }, 'Close tab'),
            ),
        );
        notice.classList.remove('hidden');
    };

    // Returns the password to use, or null when the user cancels.
    const askPassword = async () => {
        if (password) return { value: password };
        const s = entry.session;
        if (s.savePassword && !rejected.has(s.id)) {
            const value = await SessionSecret(s.id);
            if (value) return { value };
        }
        const typed = await promptSecret('Password', `${s.user}@${s.host}`, s.id ? Boolean(s.savePassword) : undefined);
        return typed && { ...typed, typed: true };
    };

    async function connect() {
        tearDown();
        const mine = attempt;
        const stale = () => mine !== attempt;
        notice.classList.add('hidden');
        setState('connecting');
        let ticket;
        let secret;
        try {
            secret = await askPassword();
            if (stale()) return;
            if (!secret) return ended('Cancelled.');
            const rdp = await loadClient();
            ticket = await openTicket(entry.session);
            if (stale()) return;
            if (!ticket) return ended('Cancelled.');

            const view = document.createElement('iron-remote-desktop');
            view.setAttribute('scale', 'fit');
            view.setAttribute('flexcenter', 'true');
            view.setAttribute('verbose', 'false');
            // The component takes the keyboard when the pointer passes over it;
            // here only a click does, so typing elsewhere is not captured.
            view.addEventListener('mousedown', () => view.shadowRoot?.querySelector('canvas')?.focus(), true);
            const files = new rdp.RdpFileTransferProvider();
            files.on('error', (err) => say(err.message));
            const ready = new Promise((resolve) => {
                view.addEventListener('ready', (e) => resolve(e.detail.irgUserInteraction), { once: true });
            });
            view.module = rdp.Backend;
            const current = { view, files };
            live = current;
            area.append(view);
            current.ui = await ready;
            if (stale()) return;
            // mouseenter stays inside the shadow root, so it is stopped there.
            view.shadowRoot?.addEventListener('mouseenter', (e) => e.stopPropagation(), true);
            current.ui.enableFileTransfer(files);
            current.size = desktopSize(resolution.value, area);
            const { user, domain } = entry.session;
            const config = current.ui.configBuilder()
                // IronRDP asks for the account here, once, before it signs in.
                .withExtension(rdp.credentialsCallback(() => ({ username: user, password: secret.value, domain: domain || undefined })))
                .withDestination(ticket.destination)
                .withProxyAddress(ticket.proxyUrl)
                .withAuthToken(ticket.token)
                .withDesktopSize(current.size)
                .withExtension(rdp.displayControl(true)) // lets the size change later
                .build();
            const rdpSession = await current.ui.connect(config);
            if (stale()) {
                // Closed while connecting: log out instead of leaving a hidden session.
                rdpSession.run().catch(() => {});
                current.ui.shutdown();
                return;
            }
            current.ui.setVisibility(true);
            password = secret.value; // for Reconnect
            setState('connected');
            syncClipboard();
            current.observer = new ResizeObserver(() => {
                clearTimeout(current.resizeTimer);
                current.resizeTimer = setTimeout(applySize, 500);
            });
            current.observer.observe(area);
            rdpSession.run().then(
                () => { if (!stale()) ended('Disconnected.'); },
                (err) => { if (!stale()) ended(`Connection lost: ${explain(err)}`); },
            );
            if (entry.session.id) {
                rejected.delete(entry.session.id);
                noteSessionUsed(entry.session.id);
                if (secret.typed) await updateSavedSecret(entry.session, secret);
            }
        } catch (err) {
            const failure = ticket ? await RDPError(ticket.token).catch(() => null) : null;
            if (stale()) return;
            if (!failure?.message && WRONG_LOGIN.has(err?.kind?.())) {
                password = '';
                if (entry.session.id) rejected.add(entry.session.id);
            }
            ended(explain(err, failure), failure);
        }
    }

    picker.addEventListener('change', () => {
        const chosen = [...picker.files];
        picker.value = '';
        if (!chosen.length || !live) return;
        const what = chosen.length === 1 ? chosen[0].name : `${chosen.length} files`;
        say(`Paste in a folder on the remote desktop (Ctrl+V) to receive ${what}.`);
        try {
            live.files.uploadFiles(chosen).completion?.then(
                () => { say(`Sent ${what}.`); syncClipboard(); },
                (err) => { say(`Not sent: ${explain(err)}`); syncClipboard(); },
            );
        } catch (err) {
            say(explain(err));
        }
    });
    share.addEventListener('change', () => {
        entry.shareClipboard = share.checked;
        syncClipboard();
    });
    resolution.addEventListener('change', async () => {
        applySize();
        resolution.blur();
        const { id } = entry.session;
        if (!id) return;
        try {
            await SetResolution(id, resolution.value);
            entry.session = { ...entry.session, resolution: resolution.value };
            await refreshSessions();
        } catch (err) {
            say(`Resolution not saved: ${errText(err)}`);
        }
    });

    entry.close = () => {
        tearDown();
        clearTimeout(noteTimer);
        closeView(entry);
        renderSessions();
    };
    entry.reconnect = connect;
    entry.shown = () => {
        syncClipboard();
        applySize();
    };
    entry.label = label;
    entry.header = el('div', { class: 'tab', title: `Remote desktop ${session.user}@${session.host}` },
        status,
        label,
        saveBtn,
        el('button', { class: 'icon', title: 'Close (Ctrl+Shift+W)', 'aria-label': 'Close tab', onclick: (e) => { e.stopPropagation(); entry.close(); } }, icon('close')),
    );
    entry.pane = el('div', { class: 'pane rdp-pane' },
        el('div', { class: 'rdp-bar' },
            title,
            note,
            el('label', { class: 'check rdp-share', title: 'Copy and paste text between this computer and the remote desktop' }, share, 'Clipboard'),
            resolution,
            send,
            el('button', { onclick: () => live?.ui?.ctrlAltDel() }, 'Ctrl+Alt+Del'),
            el('button', { onclick: () => entry.close() }, 'Disconnect'),
        ),
        area,
        notice,
        picker,
    );

    // A terminal must not keep the keyboard.
    document.activeElement?.blur();
    addViewTab(entry);
    setTabColor(entry, session.color);
    connect().catch((err) => alertBox('Remote desktop', errText(err)));
    return entry;
}
