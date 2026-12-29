// Remote desktop (prototype): IronRDP's web client in a tab.
// The client is large (WebAssembly), so it is loaded when first used.

import { OpenRDP } from '../wailsjs/go/main/App';
import { $, el, errText } from './util.js';
import { alertBox, showDialog } from './dialogs.js';
import { views } from './state.js';
import { closeView, showView } from './tabs.js';

let backend; // the loaded RDP module

async function loadClient() {
    if (backend) return backend;
    await import('@devolutions/iron-remote-desktop');
    const rdp = await import('@devolutions/iron-remote-desktop-rdp');
    await rdp.init('warn');
    backend = rdp;
    return rdp;
}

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
    try {
        await start(data);
    } catch (err) {
        await alertBox('Remote desktop', rdpError(err));
    }
}

// IronRDP's errors are objects with methods, not Error instances.
function rdpError(err) {
    if (typeof err?.backtrace === 'function') return err.backtrace();
    return errText(err);
}

async function start({ host, port, user, password, domain }) {
    const rdp = await loadClient();
    const ticket = await OpenRDP(host, port);

    const status = el('span', { class: 'tab-status connecting' });
    const title = el('span', { class: 'rdp-title' }, `${user}@${ticket.destination} · connecting…`);
    const view = document.createElement('iron-remote-desktop');
    view.setAttribute('scale', 'fit');
    view.setAttribute('flexcenter', 'true');
    view.setAttribute('verbose', 'false');
    let ui;
    let closed = false;
    const entry = {};
    const close = () => {
        if (closed) return;
        closed = true;
        try {
            ui?.shutdown();
        } catch {}
        closeView(entry);
    };

    // Files go through the remote clipboard: they are offered here and pasted there.
    const files = new rdp.RdpFileTransferProvider();
    const picker = el('input', { type: 'file', multiple: true, class: 'hidden' });
    const note = el('span', { class: 'rdp-note' });
    const send = el('button', { disabled: true, onclick: () => picker.click() }, 'Send files…');
    picker.addEventListener('change', () => {
        const chosen = [...picker.files];
        picker.value = '';
        if (!chosen.length) return;
        const what = chosen.length === 1 ? chosen[0].name : `${chosen.length} files`;
        note.textContent = `Paste in a folder on the remote desktop (Ctrl+V) to receive ${what}.`;
        try {
            const upload = files.uploadFiles(chosen);
            upload.completion?.then(
                () => { note.textContent = `Sent ${what}.`; },
                (err) => { note.textContent = `Not sent: ${rdpError(err)}`; },
            );
        } catch (err) {
            note.textContent = rdpError(err);
        }
    });
    files.on('error', (err) => { note.textContent = err.message; });

    entry.header = el('div', { class: 'tab', onclick: () => showView(entry), title: `${user}@${ticket.destination}` },
        status,
        el('span', { class: 'tab-label' }, host),
        el('button', { class: 'icon', title: 'Close', onclick: (e) => { e.stopPropagation(); close(); } }, '✕'),
    );
    entry.pane = el('div', { class: 'pane rdp-pane' },
        el('div', { class: 'rdp-bar' },
            title,
            note,
            send,
            el('button', { onclick: () => ui?.ctrlAltDel() }, 'Ctrl+Alt+Del'),
            el('button', { onclick: close }, 'Disconnect'),
        ),
        view,
        picker,
    );

    const ready = new Promise((resolve) => {
        view.addEventListener('ready', (e) => resolve(e.detail.irgUserInteraction), { once: true });
    });
    view.module = rdp.Backend;
    // A terminal must not keep the keyboard.
    document.activeElement?.blur();
    views.add(entry);
    $('#tabs').append(entry.header);
    $('#panes').append(entry.pane);
    showView(entry);
    try {
        ui = await ready;
        ui.enableFileTransfer(files);
        const area = view.getBoundingClientRect();
        const config = ui.configBuilder()
            // IronRDP asks for the account here, once, before it signs in.
            .withExtension(rdp.credentialsCallback(() => ({ username: user, password, domain: domain || undefined })))
            .withDestination(ticket.destination)
            .withProxyAddress(ticket.proxyUrl)
            .withAuthToken(ticket.token)
            .withDesktopSize({ width: Math.max(640, Math.floor(area.width / 2) * 2), height: Math.max(480, Math.floor(area.height)) })
            .build();
        const session = await ui.connect(config);
        ui.setVisibility(true);
        status.className = 'tab-status connected';
        send.disabled = false;
        title.textContent = `${user}@${ticket.destination}`;
        session.run().then(
            () => close(),
            (err) => {
                if (closed) return;
                close();
                alertBox('Remote desktop', rdpError(err));
            },
        );
    } catch (err) {
        close();
        throw err;
    }
}
