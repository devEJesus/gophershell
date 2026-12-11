// Modal dialogs, opened one at a time.

import { $ } from './util.js';

// Dialogs open one at a time. `setup` fills the dialog when its turn comes;
// `collect` reads its fields on close, before the next queued dialog reuses them.
let dialogQueue = Promise.resolve();

export function showDialog(dlg, { setup, collect } = {}) {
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
export async function confirmBox(title, message, { okLabel = 'OK', cancel = true, risky = false } = {}) {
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

export const alertBox =(title, message) => confirmBox(title, message, { cancel: false });

// Returns the entered text, or null when cancelled.
export async function promptBox(title, message, { password = false, value = '' } = {}) {
    const result = await promptDialog(title, message, { password, value });
    return result ? result.value : null;
}

// Asks for a password or passphrase with a "Remember" checkbox.
// Returns { value, remember }, or null when cancelled.
export function promptSecret(title, message, rememberDefault) {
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
