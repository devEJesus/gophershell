// The SSH keys window: key pairs in ~/.ssh, creating one, and putting a public
// key on a server (what ssh-copy-id does).

import { ListKeys, GenerateKey, InstallKey, ListConnections } from '../wailsjs/go/main/App';
import { ClipboardSetText } from '../wailsjs/runtime/runtime';
import { $, el, errText } from './util.js';
import { showDialog } from './dialogs.js';

const dialog = () => $('#keys-dialog');
// The create form is a div (a form cannot sit inside the dialog's form), so fields are looked up by name.
const field = (name) => $(`#key-form [name=${name}]`);
const clearForm = () => {
    for (const name of ['name', 'comment', 'passphrase', 'confirm']) field(name).value = '';
    field('type').value = 'ed25519';
};

function setStatus(message, failed = false) {
    const box = $('#key-status');
    box.textContent = message;
    box.classList.toggle('hidden', !message);
    box.classList.toggle('failed', failed);
}

function keyRow(key, hasConnection) {
    const row = el('div', { class: 'key', 'data-name': key.name },
        el('span', { class: 'key-info' },
            el('span', { class: 'key-name' }, key.name, key.encrypted ? el('span', { class: 'key-lock', title: 'Protected by a passphrase' }, ' 🔒') : ''),
            el('span', { class: 'key-meta muted' }, `${key.type} · ${key.fingerprint}${key.comment ? ` · ${key.comment}` : ''}`),
        ),
        el('button', {
            type: 'button',
            class: 'key-copy',
            onclick: async () => {
                await ClipboardSetText(key.publicKey);
                setStatus(`Copied the public key of ${key.name}. Paste it into a server's ~/.ssh/authorized_keys, or into GitHub or GitLab.`);
            },
        }, 'Copy public key'),
        el('button', {
            type: 'button',
            class: 'key-install',
            title: hasConnection ? 'Add this key to the server chosen below' : 'Connect to a server first',
            onclick: () => install(key),
        }, 'Install on server'),
    );
    row.querySelector('.key-install').disabled = !hasConnection;
    return row;
}

async function install(key) {
    const select = $('#key-conn');
    const name = select.selectedOptions[0]?.textContent;
    setStatus(`Installing ${key.name} on ${name}…`);
    try {
        const result = await InstallKey(select.value, key.path);
        setStatus(result === 'present'
            ? `${name} already has ${key.name}. Nothing changed.`
            : `Added ${key.name} to ${name}'s authorized_keys. Set the session's authentication to Private key with ~/.ssh/${key.name}, or leave it on Automatic.`);
    } catch (err) {
        setStatus(errText(err), true);
    }
}

async function refresh() {
    const [keys, conns] = await Promise.all([ListKeys().catch(() => []), ListConnections().catch(() => [])]);
    const hasConnection = Boolean(conns?.length);
    $('#key-list').replaceChildren(...(keys ?? []).map((k) => keyRow(k, hasConnection)));
    $('#key-empty').classList.toggle('hidden', Boolean(keys?.length));
    $('#key-install-row').classList.toggle('hidden', !keys?.length);
    const select = $('#key-conn');
    const chosen = select.value;
    select.replaceChildren(...(conns ?? []).map((c) => el('option', { value: c.id }, c.name)));
    if ([...select.options].some((o) => o.value === chosen)) select.value = chosen;
    select.disabled = !hasConnection;
    select.classList.toggle('hidden', !hasConnection);
    return keys ?? [];
}

async function createKey() {
    const passphrase = field('passphrase').value;
    if (passphrase !== field('confirm').value) {
        setStatus('The two passphrases are not the same.', true);
        return;
    }
    setStatus(field('type').value === 'rsa' ? 'Creating an RSA key, this takes a few seconds…' : 'Creating the key…');
    $('#key-create').disabled = true;
    try {
        const key = await GenerateKey({
            name: field('name').value,
            type: field('type').value,
            comment: field('comment').value,
            passphrase,
        });
        clearForm();
        await refresh();
        setStatus(`Created ${key.path} and ${key.name}.pub. ${key.fingerprint}${key.encrypted ? '' : ' It has no passphrase: anyone who gets the file can use it.'}`);
    } catch (err) {
        setStatus(errText(err), true);
    } finally {
        $('#key-create').disabled = false;
    }
}
$('#key-create').addEventListener('click', createKey);
$('#key-form').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        createKey();
    }
});

export function openKeys() {
    return showDialog(dialog(), {
        setup: () => {
            setStatus('');
            clearForm();
            refresh().then((keys) => { $('#key-new').open = keys.length === 0; });
        },
    });
}

$('#open-keys').addEventListener('click', openKeys);
