// Snippets: saved commands sent to one or all tabs.

import { ListSnippets, SaveSnippet, DeleteSnippet, Write } from '../wailsjs/go/main/App';
import { $, el, errText, icon } from './util.js';
import { tabs } from './state.js';
import { alertBox, confirmBox, showDialog } from './dialogs.js';
import { activeTab } from './tabs.js';
import { runAndCollect } from './results.js';

// The palette lists saved commands; Enter or a click types the chosen one into
// the active tab, or every connected tab with "Send to all open tabs". Editing
// and deleting close the palette first (dialogs open one at a time), then reopen it.
let snippetsToAll = false;
let snippetsCollect = false;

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
            collect: () => {
                snippetsToAll = $('#snippet-all').checked;
                snippetsCollect = $('#snippet-collect').checked;
            },
        });
        if (!chosen) {
            activeTab?.term.focus();
            return;
        }
        if (chosen.kind === 'send') return sendSnippet(chosen.snippet, snippetsToAll, snippetsCollect);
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
            s.run ? el('span', { class: 'snippet-run', title: 'Sent with Enter: it runs at once' }, '⏎ runs') : '',
            el('button', { type: 'button', class: 'icon', title: 'Edit', onclick: (e) => { e.stopPropagation(); choose({ kind: 'edit', snippet: s }); } }, icon('edit')),
            el('button', { type: 'button', class: 'icon', title: 'Delete', onclick: (e) => { e.stopPropagation(); choose({ kind: 'delete', snippet: s }); } }, icon('close')),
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
    const target = () => {
        const open = [...tabs].filter((t) => t.state === 'connected').length;
        const one = activeTab?.state === 'connected' ? activeTab.label.textContent : '';
        $('#snippet-target').textContent = $('#snippet-all').checked
            ? `Sends to all ${open} connected tab${open === 1 ? '' : 's'}.`
            : one ? `Sends to: ${one}` : 'No connected terminal to send to.';
    };
    $('#snippet-all').onchange = () => { target(); search.focus(); };
    $('#snippet-collect').checked = snippetsCollect;
    $('#snippet-collect').onchange = () => search.focus();
    target();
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

// Variables in a snippet: {{host}}, {{user}}, {{port}} and {{name}} come from
// each tab's session; {{?question}} or {{?question:default}} is asked once
// before sending. Anything else in braces is sent as it is.
const VARIABLE = /\{\{\s*(\?)?\s*([^{}:]*?)\s*(?::([^{}]*))?\}\}/g;

// questions lists the snippet's {{?…}} questions once each, with their defaults.
export function snippetQuestions(command) {
    const found = new Map();
    for (const [, ask, name, def] of command.matchAll(VARIABLE)) {
        if (ask && name && !found.has(name)) found.set(name, def ?? '');
    }
    return [...found];
}

export function fillSnippet(command, session, answers) {
    const values = session.local
        ? { host: 'localhost', user: '', port: '', name: session.name }
        : { host: session.host, user: session.user, port: String(session.port), name: session.name };
    return command.replace(VARIABLE, (whole, ask, name) => {
        if (ask) return answers[name] ?? whole;
        return Object.hasOwn(values, name) ? values[name] : whole;
    });
}

// askQuestions shows one field per question; it returns the answers, or null
// when cancelled.
async function askQuestions(snippet, questions) {
    const box = $('#snippet-vars');
    const preview = () => {
        const answers = Object.fromEntries([...box.querySelectorAll('input')].map((i) => [i.name, i.value]));
        $('#snippet-vars-preview').textContent = fillSnippet(snippet.command, activeTab?.session ?? {}, answers);
    };
    const { action, data } = await showDialog($('#snippet-vars-dialog'), {
        setup: () => {
            $('#snippet-vars-title').textContent = snippet.name;
            box.replaceChildren(...questions.map(([name, def]) => el('label', {},
                name,
                el('input', { name, value: def, spellcheck: 'false', autocomplete: 'off', oninput: preview }),
            )));
            preview();
            requestAnimationFrame(() => {
                const first = box.querySelector('input');
                first?.focus();
                first?.select();
            });
        },
        collect: () => Object.fromEntries([...box.querySelectorAll('input')].map((i) => [i.name, i.value])),
    });
    return action === 'ok' ? data : null;
}

// Types a snippet as if from the keyboard: each line ends with Enter, and the
// last one too when the snippet runs.
export async function sendSnippet(snippet, toAll, collect = false) {
    const targets = toAll ? [...tabs].filter((t) => t.state === 'connected') : [activeTab].filter((t) => t?.state === 'connected');
    if (!targets.length) return alertBox('No open terminal', 'Connect a session or open a local shell first.');
    const questions = snippetQuestions(snippet.command);
    let answers = {};
    if (questions.length) {
        answers = await askQuestions(snippet, questions);
        if (!answers) {
            activeTab?.term.focus();
            return;
        }
    }
    if (collect) {
        const servers = targets.filter((t) => !t.session.local);
        if (!servers.length) return alertBox('No server tab', 'Collecting output needs a connected server tab, not a local shell.');
        activeTab?.term.focus();
        return runAndCollect(snippet.name, servers.map((t) => ({
            label: t.label.textContent,
            connId: t.connId,
            command: fillSnippet(snippet.command, t.session, answers),
        })));
    }
    for (const t of targets) {
        if (t.state !== 'connected') continue;
        const command = fillSnippet(snippet.command, t.session, answers);
        Write(t.connId, command.split('\n').join('\r') + (snippet.run ? '\r' : '')).catch(() => {});
    }
    activeTab?.term.focus();
}

$('#open-snippets').addEventListener('click', openSnippets);
