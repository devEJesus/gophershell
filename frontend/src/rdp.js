// Remote desktop (prototype): IronRDP's web client in a layer over the window.
// The client is large (WebAssembly), so it is loaded when first used.

import { OpenRDP } from '../wailsjs/go/main/App';
import { $, el, errText } from './util.js';
import { alertBox, showDialog } from './dialogs.js';

let backend; // the loaded RDP module
let open = false;

async function loadClient() {
    if (backend) return backend;
    await import('@devolutions/iron-remote-desktop');
    const rdp = await import('@devolutions/iron-remote-desktop-rdp');
    await rdp.init('warn');
    backend = rdp;
    return rdp;
}

export async function openRdp() {
    if (open) return;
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

    const title = el('span', { class: 'rdp-title' }, `${user}@${ticket.destination} · connecting…`);
    const view = document.createElement('iron-remote-desktop');
    view.setAttribute('scale', 'fit');
    view.setAttribute('flexcenter', 'true');
    view.setAttribute('verbose', 'false');
    let ui;
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        open = false;
        try {
            ui?.shutdown();
        } catch {}
        layer.remove();
    };
    const layer = el('div', { class: 'rdp-layer' },
        el('div', { class: 'rdp-bar' },
            title,
            el('button', { onclick: () => ui?.ctrlAltDel() }, 'Ctrl+Alt+Del'),
            el('button', { onclick: close }, 'Disconnect'),
        ),
        view,
    );
    // A terminal behind this layer must not keep the keyboard.
    document.activeElement?.blur();
    open = true;

    const ready = new Promise((resolve) => {
        view.addEventListener('ready', (e) => resolve(e.detail.irgUserInteraction), { once: true });
    });
    view.module = rdp.Backend;
    document.body.append(layer);
    try {
        ui = await ready;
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
