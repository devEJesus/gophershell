// The tunnels window: every port forward of the open connections, with
// start, stop and remove, and a form to add one to a live connection.

import { ListTunnels, ListConnections, AddTunnel, StartTunnel, StopTunnel, RemoveTunnel } from '../wailsjs/go/main/App';
import { EventsOn } from '../wailsjs/runtime/runtime';
import { $, el, errText, icon } from './util.js';
import { showDialog } from './dialogs.js';

const dialog = () => $('#tunnels-dialog');

// What a tunnel does, as a short line.
function describe(t) {
    if (t.type === 'dynamic') return `SOCKS proxy on localhost:${t.listenPort}`;
    if (t.type === 'remote') return `server port ${t.listenPort} → ${t.host}:${t.port} on this computer`;
    return `localhost:${t.listenPort} → ${t.host}:${t.port} through the server`;
}

function showError(message) {
    const box = $('#tunnel-error');
    box.textContent = message;
    box.classList.toggle('hidden', !message);
}

// Runs a button's action, shows its failure in the window, and redraws.
async function act(fn) {
    showError('');
    try {
        await fn();
    } catch (err) {
        showError(errText(err));
    }
    await refresh();
}

function tunnelRow(t) {
    const state = t.running ? 'on' : t.error ? 'failed' : 'off';
    return el('div', { class: `tunnel ${state}`, 'data-id': t.id },
        el('span', { class: 'tunnel-dot', title: t.running ? 'Listening' : t.error ? 'Could not start' : 'Stopped' }),
        el('span', { class: 'tunnel-info' },
            el('span', { class: 'tunnel-what' }, describe(t)),
            el('span', { class: 'tunnel-conn muted' }, t.connection),
            t.error ? el('span', { class: 'tunnel-err' }, t.error) : '',
        ),
        el('button', { type: 'button', class: 'tunnel-toggle', onclick: () => act(() => (t.running ? StopTunnel(t.id) : StartTunnel(t.id))) }, t.running ? 'Stop' : 'Start'),
        el('button', { type: 'button', class: 'icon tunnel-remove', title: 'Remove from this list (the saved session keeps its forwards)', onclick: () => act(() => RemoveTunnel(t.id)) }, icon('close')),
    );
}

// Redraws the list and the connections the add form can use.
async function refresh() {
    const [tunnels, conns] = await Promise.all([ListTunnels().catch(() => []), ListConnections().catch(() => [])]);
    const list = $('#tunnel-list');
    list.replaceChildren(...(tunnels ?? []).map(tunnelRow));
    $('#tunnel-empty').textContent = conns?.length ? 'No tunnels yet. Add one below, or in a session under Port forwards.' : 'Connect to a server first: tunnels belong to open connections.';
    $('#tunnel-empty').classList.toggle('hidden', Boolean(tunnels?.length));

    const select = $('#tunnel-conn');
    const chosen = select.value;
    select.replaceChildren(...(conns ?? []).map((c) => el('option', { value: c.id }, c.name)));
    if ([...select.options].some((o) => o.value === chosen)) select.value = chosen;
    $('#tunnel-add').classList.toggle('hidden', !conns?.length);
    for (const control of $('#tunnel-add').querySelectorAll('select, input, button')) control.disabled = !conns?.length;
}

function syncType() {
    $('#tunnel-add').classList.toggle('socks', $('#tunnel-type').value === 'dynamic');
}
$('#tunnel-type').addEventListener('change', syncType);

async function addTunnel() {
    const type = $('#tunnel-type').value;
    const f = {
        type,
        listenPort: Number($('#tunnel-listen').value) || 0,
        host: $('#tunnel-host').value.trim() || 'localhost',
        port: Number($('#tunnel-target').value) || 0,
    };
    await act(async () => {
        await AddTunnel($('#tunnel-conn').value, f);
        $('#tunnel-listen').value = '';
        $('#tunnel-target').value = '';
    });
}
$('#tunnel-add-btn').addEventListener('click', addTunnel);
$('#tunnel-add').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        addTunnel();
    }
});

// The backend says when a tunnel starts, stops or goes away with its connection.
EventsOn('tunnels:changed', () => {
    if (dialog().open) refresh();
});

export function openTunnels() {
    return showDialog(dialog(), {
        setup: () => {
            showError('');
            syncType();
            refresh();
        },
    });
}

$('#open-tunnels').addEventListener('click', openTunnels);
