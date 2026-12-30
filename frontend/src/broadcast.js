// Typing into all tabs at once.

import { Write } from '../wailsjs/go/main/App';
import { $ } from './util.js';
import { tabs } from './state.js';
import { activeTab } from './tabs.js';

// While on, what is typed or pasted in one tab also goes to every other
// connected tab. Only the user's own input is copied: data the terminal sends
// by itself (answers to the program's queries) stays in its tab.
export let broadcast = false;

export function setBroadcast(on) {
    broadcast = on;
    const btn = $('#broadcast');
    btn.classList.toggle('on', on);
    btn.querySelector('.label').textContent = on ? 'All tabs: on' : 'All tabs';
    document.body.classList.toggle('broadcasting', on);
    activeTab?.term.focus();
}

export function broadcastInput(from, data) {
    if (!broadcast || performance.now() - (from.lastInputAt ?? 0) > 100) return;
    for (const t of tabs) {
        if (t !== from && t.state === 'connected') Write(t.connId, data).catch(() => {});
    }
}

$('#broadcast').addEventListener('click', () => setBroadcast(!broadcast));
