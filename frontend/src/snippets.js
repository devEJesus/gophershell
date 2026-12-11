// Snippets: saved commands sent to one or all tabs.

import { ListSnippets, SaveSnippet, DeleteSnippet, Write } from '../wailsjs/go/main/App';
import { $, el, errText } from './util.js';
import { tabs } from './state.js';
import { alertBox, confirmBox, showDialog } from './dialogs.js';
import { activeTab } from './tabs.js';

// The palette lists saved commands; Enter or a click types the chosen one into
// the active tab, or every connected tab with "Send to all open tabs". Editing
// and deleting close the palette first (dialogs open one at a time), then reopen it.
let snippetsToAll = false;

export async function openSnippets() {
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
export function sendSnippet(snippet, toAll) {
    const targets = toAll ? [...tabs].filter((t) => t.state === 'connected') : [activeTab].filter((t) => t?.state === 'connected');
    if (!targets.length) return alertBox('No open terminal', 'Connect a session or open a local shell first.');
    const text = snippet.command.split('\n').join('\r') + (snippet.run ? '\r' : '');
    for (const t of targets) Write(t.connId, text).catch(() => {});
    activeTab?.term.focus();
}

$('#open-snippets').addEventListener('click', openSnippets);
