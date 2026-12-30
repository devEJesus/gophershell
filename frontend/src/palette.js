// The command palette (Ctrl+Shift+P): one search over open tabs, saved
// sessions, actions, settings pages and snippets.

import { ListSnippets, OpenConfigFolder, OpenLogFolder, ExportBackup } from '../wailsjs/go/main/App';
import { $, el, errText } from './util.js';
import { settings, tabs, views } from './state.js';
import { alertBox, showDialog } from './dialogs.js';
import { allSessions, editSession, importSessions, newFolder } from './sessions.js';
import { openSettings, saveSettings } from './settings.js';
import { activeTab, closeShownTab, closeTab, orderedTabs, select, stepTab, zoomFont } from './tabs.js';
import { connectTab, duplicateTab, openLocalShell, openSession } from './connect.js';
import { toggleSplit } from './split.js';
import { broadcast, setBroadcast } from './broadcast.js';
import { toggleSftp } from './sftp.js';
import { togglePerf } from './perf.js';
import { openSnippets, sendSnippet } from './snippets.js';
import { openTunnels } from './tunnels.js';
import { openKeys } from './keys.js';
import { openRdp } from './rdp.js';
import { checkForUpdate } from './update.js';

const SETTINGS_PAGES = [
    ['appearance', 'Appearance', 'theme font cursor'],
    ['terminal', 'Terminal', 'paste scrollback copy'],
    ['highlight', 'Highlighting', 'colors errors warnings regex contrast'],
    ['connections', 'Connections', 'reconnect logs updates'],
    ['files', 'Files', 'editor download follow'],
    ['hosts', 'Known hosts', 'host keys fingerprints'],
    ['shortcuts', 'Shortcuts', 'keyboard keys'],
    ['backup', 'Backup', 'export restore'],
    ['data', 'Your data', 'config folder'],
    ['about', 'About', 'version'],
];

// Each item: { group, label, detail?, keys?, words?, run }. `words` are extra
// search terms that are not shown.
function paletteItems(snippets) {
    const tab = activeTab;
    const connected = tab?.state === 'connected';
    const items = [];
    for (const t of orderedTabs()) {
        if (t.header.classList.contains('active')) continue;
        const what = t.session.local ? 'local shell' : `${t.term ? '' : 'remote desktop '}${t.session.user}@${t.session.host}`;
        items.push({ group: 'Tab', label: t.label.textContent, detail: what, run: () => select(t) });
    }
    for (const s of allSessions) {
        items.push({ group: 'Connect', label: s.name, detail: s.protocol === 'rdp' ? `RDP ${s.user}@${s.host}` : `${s.user}@${s.host}${s.port === 22 ? '' : `:${s.port}`}`, words: `${s.folder} ${(s.tags ?? []).join(' ')}`, color: s.color, run: () => openSession(s) });
    }
    const action = (label, run, extra = {}) => items.push({ group: 'Action', label, run, ...extra });
    action('New session…', () => editSession(null));
    action('New folder…', () => newFolder());
    action('Local shell', openLocalShell, { keys: 'Ctrl+Shift+T', words: 'terminal powershell bash' });
    action('Import sessions…', () => importSessions(), { words: 'ssh config putty mobaxterm' });
    action('Snippets…', openSnippets, { keys: 'Ctrl+Shift+S', words: 'commands' });
    action('SSH keys…', openKeys, { words: 'key generate create ssh-keygen ssh-copy-id authorized_keys public private ed25519 rsa' });
    action('Tunnels…', openTunnels, { words: 'port forward ssh socks proxy local remote' });
    action('Remote desktop…', openRdp, { words: 'rdp windows mstsc' });
    if (tab) {
        if (!tab.session.local) action(connected ? 'Toggle files panel' : 'Files panel (connect first)', () => toggleSftp(tab), { words: 'sftp' });
        if (!tab.session.local) action(connected ? 'Toggle performance page' : 'Performance page (connect first)', () => togglePerf(tab), { words: 'cpu memory ram disk network monitor load' });
        action('Find in scrollback', () => tab.searchBar.open(), { keys: 'Ctrl+Shift+F', words: 'search' });
        action('Duplicate tab', () => duplicateTab(tab), { keys: 'Ctrl+Shift+D' });
        action(tab.split ? 'Unsplit' : 'Split view', () => toggleSplit(tab), { keys: 'Ctrl+Shift+E' });
        if (tab.state === 'closed') action('Reconnect', () => connectTab(tab));
        action('Close tab', () => closeTab(tab), { keys: 'Ctrl+Shift+W' });
    } else if (views.size) {
        action('Close tab', closeShownTab, { keys: 'Ctrl+Shift+W' });
    }
    if (tabs.size + views.size > 1) {
        action('Next tab', () => stepTab(1), { keys: 'Ctrl+Tab' });
        action('Previous tab', () => stepTab(-1), { keys: 'Ctrl+Shift+Tab' });
    }
    if (tabs.size > 1) action(broadcast ? 'Stop typing in all tabs' : 'Type in all tabs', () => setBroadcast(!broadcast), { keys: 'Ctrl+Shift+B', words: 'broadcast' });
    action(settings.highlight ? 'Turn highlighting off' : 'Turn highlighting on', () => saveSettings({ ...settings, highlight: !settings.highlight }), { words: 'colors errors' });
    action('Bigger font', () => zoomFont(1), { keys: 'Ctrl+=', words: 'zoom' });
    action('Smaller font', () => zoomFont(-1), { keys: 'Ctrl+-', words: 'zoom' });
    action('Default font size', () => zoomFont(0), { keys: 'Ctrl+0', words: 'zoom reset' });
    action('Export backup…', () => ExportBackup().catch((err) => alertBox('Could not save the backup', errText(err))));
    action('Open log folder', () => OpenLogFolder().catch((err) => alertBox('Could not open the log folder', errText(err))));
    action('Open config folder', () => OpenConfigFolder());
    action('Check for updates', () => checkForUpdate({ manual: true }));
    for (const [section, label, words] of SETTINGS_PAGES) {
        items.push({ group: 'Settings', label, words, run: () => openSettings(section) });
    }
    for (const s of snippets) {
        items.push({ group: 'Snippet', label: s.name, detail: s.command.split('\n').join(' ⏎ '), run: () => sendSnippet(s, false) });
    }
    return items;
}

// score ranks how well `item` matches the query words, or returns -1. Every
// word must appear in the item's text, as a whole or with its letters in order;
// a match at the start of the label or of a word counts most.
export function score(item, words) {
    const label = item.label.toLowerCase();
    const text = `${label} ${item.group} ${item.detail ?? ''} ${item.words ?? ''}`.toLowerCase();
    let total = 0;
    for (const w of words) {
        const at = label.indexOf(w);
        if (at === 0) total += 100;
        else if (at > 0) total += label[at - 1] === ' ' ? 80 : 60;
        else if (text.includes(w)) total += 40;
        else if (inOrder(label, w)) total += 20;
        else return -1;
    }
    return total;
}

function inOrder(text, word) {
    let i = 0;
    for (const ch of text) if (ch === word[i]) i++;
    return i === word.length;
}

async function openPalette() {
    if (document.querySelector('dialog[open]')) return;
    let snippets = [];
    try {
        snippets = (await ListSnippets()) ?? [];
    } catch {}
    const items = paletteItems(snippets);
    let chosen = null;
    await showDialog($('#palette-dialog'), {
        setup: () => setupPalette(items, (item) => {
            chosen = item;
            $('#palette-dialog').close('done');
        }),
    });
    if (chosen) chosen.run();
    else activeTab?.term.focus();
}

function setupPalette(items, choose) {
    const search = $('#palette-search');
    const listEl = $('#palette-list');
    let shown = [];
    let selected = 0;
    const render = () => {
        const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
        shown = words.length
            ? items.map((item, i) => ({ item, i, s: score(item, words) }))
                .filter((r) => r.s >= 0)
                .sort((a, b) => b.s - a.s || a.i - b.i)
                .map((r) => r.item)
            : items;
        shown = shown.slice(0, 60);
        selected = Math.min(selected, Math.max(shown.length - 1, 0));
        listEl.replaceChildren(...shown.map((item, i) => el('li', {
            class: i === selected ? 'selected' : '',
            onclick: () => choose(item),
            onmousemove: () => {
                if (selected === i) return;
                selected = i;
                for (const [j, li] of [...listEl.children].entries()) li.classList.toggle('selected', j === i);
            },
        },
            el('span', { class: 'palette-group' }, item.group),
            el('span', { class: 'palette-text' },
                el('span', { class: 'palette-label', ...(item.color ? { 'data-color': item.color } : {}) }, item.label),
                item.detail ? el('span', { class: 'palette-detail' }, item.detail) : '',
            ),
            item.keys ? el('kbd', {}, item.keys) : '',
        )));
        if (!shown.length) listEl.append(el('li', { class: 'palette-none' }, 'No match.'));
        listEl.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
    };
    search.value = '';
    search.oninput = () => { selected = 0; render(); };
    search.onkeydown = (e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            selected = Math.max(0, Math.min(shown.length - 1, selected + (e.key === 'ArrowDown' ? 1 : -1)));
            render();
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (shown[selected]) choose(shown[selected]);
        }
    };
    render();
    requestAnimationFrame(() => search.focus());
}

// Capture phase, so the shortcut also works while a terminal has the focus
// (and the terminal does not get it as typing).
document.addEventListener('keydown', (e) => {
    // Keys belong to the remote desktop while it has the keyboard.
    if (document.activeElement?.tagName === 'IRON-REMOTE-DESKTOP') return;
    if (e.ctrlKey && !e.altKey && !document.querySelector('dialog[open]')) {
        const step = e.code === 'Tab' ? (e.shiftKey ? -1 : 1) : 0;
        if (step || (e.shiftKey && e.code === 'KeyW')) {
            e.preventDefault();
            e.stopPropagation();
            if (step) stepTab(step);
            else closeShownTab();
            return;
        }
    }
    if (e.ctrlKey && e.shiftKey && !e.altKey && e.code === 'KeyP') {
        e.preventDefault();
        e.stopPropagation();
        openPalette();
    }
}, true);

$('#open-palette').addEventListener('click', openPalette);
