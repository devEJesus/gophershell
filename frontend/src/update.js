// The update popup: check, install and restart.

import { Version, OpenURL, CheckUpdate, InstallUpdate, RestartApp } from '../wailsjs/go/main/App';
import { EventsOn, EventsOff } from '../wailsjs/runtime/runtime';
import { $, errText } from './util.js';
import { settings, tabs, views } from './state.js';
import { alertBox, confirmBox } from './dialogs.js';

// Shows a popup in the bottom right when GitHub has a newer release. Errors are
// ignored: being offline is no reason to bother the user.
// With `manual` (asked for from the command palette) it always answers, also
// when there is no update or GitHub cannot be reached.
export async function checkForUpdate({ manual = false } = {}) {
    if (!settings.checkUpdates && !manual) return;
    try {
        const info = await CheckUpdate();
        if (info.available) showUpdateToast(info, await Version());
        else if (manual) await alertBox('No update', `Gophershell ${await Version()} is the latest version.`);
    } catch (err) {
        if (manual) await alertBox('Could not check for updates', errText(err));
    }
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
    const open = [...tabs, ...views].filter((t) => t.state === 'connected').length;
    if (open && !(await confirmBox('Restart Gophershell?', `${open} open ${open === 1 ? 'tab closes' : 'tabs close'}. Saved sessions stay.`, { okLabel: 'Restart' }))) return;
    RestartApp().catch((err) => alertBox('Could not restart', `${errText(err)}\n\nThe update is installed; start Gophershell again to use it.`));
}

$('#update-toast-close').addEventListener('click', () => $('#update-toast').classList.add('hidden'));
