// Terminal tabs: creating, showing, closing and reconnecting them.

import { resolveTheme } from './themes.js';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { DefaultSettings, Write, Resize, Disconnect, SaveOpenTabs } from '../wailsjs/go/main/App';
import { EventsOff, ClipboardGetText, ClipboardSetText, BrowserOpenURL } from '../wailsjs/runtime/runtime';
import { $, el, icon } from './util.js';
import { settings, tabs, views } from './state.js';
import { menuFromEvent } from './menu.js';
import { confirmBox } from './dialogs.js';
import { editSession, renderSessions } from './sessions.js';
import { saveSettings } from './settings.js';
import { layoutSplit, toggleSplit, unsplit } from './split.js';
import { broadcast, broadcastInput, setBroadcast } from './broadcast.js';
import { connectTab, duplicateTab, openLocalShell } from './connect.js';
import { parseOsc7 } from './follow.js';
import { attachHighlighter, detachHighlighter, highlightShown } from './highlight.js';
import { buildSftpPanel, toggleSftp } from './sftp.js';
import { buildPerfPanel, togglePerf } from './perf.js';
import { openSnippets } from './snippets.js';

export let activeTab = null;

// ---------- Open tabs, kept for the next start ----------

// Saving waits until the tabs of the last run have been reopened (or skipped);
// before that the list would be overwritten with an empty one.
let savingTabs = false;
let saveTimer = null;

export function startSavingTabs() {
    savingTabs = true;
    noteTabsChanged();
}

// Saves the saved-session and local tabs, in order, soon after the last change.
export function noteTabsChanged() {
    if (!savingTabs) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        const list = [];
        for (const t of orderedTabs()) {
            if (t.state === 'disposed' || (!t.session.local && !t.session.id)) continue;
            const label = t.label.textContent;
            list.push({
                sessionId: t.session.local ? '' : t.session.id,
                local: Boolean(t.session.local),
                label: label !== t.session.name ? label : '',
                active: t.header.classList.contains('active'),
            });
        }
        SaveOpenTabs(list).catch(() => {});
    }, 500);
}

// Terminal and desktop tabs as they stand in the tab bar.
export function orderedTabs() {
    const all = [...tabs, ...views];
    return [...$('#tabs').children].map((header) => all.find((t) => t.header === header)).filter(Boolean);
}

// Shows the tab `step` places to the right of the one on screen, wrapping round.
export function stepTab(step) {
    const list = orderedTabs();
    const at = list.findIndex((t) => t.header.classList.contains('active'));
    if (list.length < 2) return;
    select(list[(at + step + list.length) % list.length]);
}

export const select = (t) => (t.term ? activate(t) : showView(t));

export const closeAny = (t) => (t.term ? closeTab(t) : t.close());

export function closeShownTab() {
    const shown = orderedTabs().find((t) => t.header.classList.contains('active'));
    if (shown) closeAny(shown);
}

export function renameShownTab(t) {
    renameTab(t);
}

// What every tab header can do: focus and Enter, a menu, and dragging to reorder.
const TAB_DRAG = 'application/x-gophershell-tab';
let dragged = null;

function headerBehaviour(tab) {
    const header = tab.header;
    header.tabIndex = 0;
    header.setAttribute('role', 'tab');
    header.draggable = true;
    header.addEventListener('keydown', (e) => {
        if (e.target !== header) return;
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            select(tab);
        } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
            menuFromEvent(e, tabMenu(tab));
        }
    });
    header.addEventListener('contextmenu', (e) => menuFromEvent(e, tabMenu(tab)));
    header.addEventListener('auxclick', (e) => { if (e.button === 1) closeAny(tab); });
    header.addEventListener('dragstart', (e) => {
        dragged = header;
        e.dataTransfer.setData(TAB_DRAG, '1');
        e.dataTransfer.effectAllowed = 'move';
    });
    header.addEventListener('dragover', (e) => {
        if (dragged && dragged !== header) e.preventDefault();
    });
    header.addEventListener('drop', (e) => {
        if (!dragged || dragged === header) return;
        e.preventDefault();
        const after = e.clientX > header.getBoundingClientRect().left + header.offsetWidth / 2;
        header[after ? 'after' : 'before'](dragged);
        noteTabsChanged();
    });
    header.addEventListener('dragend', () => { dragged = null; });
}

function tabMenu(tab) {
    const others = () => orderedTabs().filter((t) => t !== tab).forEach(closeAny);
    const close = [
        '-',
        { label: 'Close', hint: 'Ctrl+Shift+W', action: () => closeAny(tab) },
        { label: 'Close other tabs', disabled: tabs.size + views.size < 2, action: others },
    ];
    if (!tab.term) {
        return [
            { label: 'Rename…', action: () => renameTab(tab) },
            { label: 'Reconnect', action: () => tab.reconnect() },
            ...close,
        ];
    }
    const connected = tab.state === 'connected';
    const server = !tab.session.local;
    return [
        { label: 'Rename…', action: () => renameTab(tab) },
        { label: 'Duplicate', hint: 'Ctrl+Shift+D', action: () => duplicateTab(tab) },
        { label: tab.split ? 'Unsplit' : 'Split view', hint: 'Ctrl+Shift+E', action: () => toggleSplit(tab) },
        ...(server ? [
            { label: 'Files panel', disabled: !connected, action: () => { activate(tab); toggleSftp(tab); } },
            { label: 'Performance', disabled: !connected, action: () => { activate(tab); togglePerf(tab); } },
        ] : []),
        ...(server && !tab.session.id ? [{ label: 'Save as session…', action: () => saveTabSession(tab) }] : []),
        ...close,
    ];
}

// A tab that is not a terminal, such as a remote desktop.
export function addViewTab(view) {
    views.add(view);
    $('#tabs').append(view.header);
    $('#panes').append(view.pane);
    headerBehaviour(view);
    view.header.addEventListener('click', () => showView(view));
    view.label.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        renameTab(view);
    });
    showView(view);
    noteTabsChanged();
}

// Pastes into a tab's terminal. Several lines pasted into a shell without bracketed
// paste mode run as commands straight away, so that case asks first.
async function pasteText(tab, text) {
    if (!text) return;
    const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
    if (settings.confirmMultilinePaste && lines.length > 1 && !tab.term.modes.bracketedPasteMode) {
        const preview = lines.slice(0, 8).map((l) => (l.length > 80 ? `${l.slice(0, 80)}…` : l)).join('\n');
        const more = lines.length > 8 ? `\n… and ${lines.length - 8} more lines` : '';
        const ok = await confirmBox(
            `Paste ${lines.length} lines?`,
            `The shell may run each line as a command.\n\n${preview}${more}`,
            { okLabel: 'Paste' },
        );
        tab.term.focus();
        if (!ok) return;
    }
    tab.lastInputAt = performance.now();
    tab.term.paste(text);
}

export function createTab(session) {
    const term = new Terminal({
        cursorBlink: settings.cursorBlink,
        cursorStyle: settings.cursorStyle,
        fontFamily: settings.fontFamily,
        fontSize: settings.fontSize,
        scrollback: settings.scrollback,
        theme: resolveTheme(settings.theme).term,
        minimumContrastRatio: settings.minContrast || 1,
        allowProposedApi: true, // needed by the unicode11 and search decoration APIs
    });
    const fit = new FitAddon();
    term.loadAddon(fit);

    const termEl = el('div', { class: 'term' });
    const tab = {
        session,
        term,
        fit,
        connId: null,
        state: 'new',
        termEl,
        sftp: null,
    };

    tab.status = el('span', { class: 'tab-status' });
    // Local shell tabs have no files panel and nothing to save.
    tab.sftpBtn = el('button', {
        class: `icon${session.local ? ' hidden' : ''}`,
        title: 'Files panel',
        'aria-label': 'Files panel',
        onclick: (e) => { e.stopPropagation(); toggleSftp(tab); },
    }, icon('folder'));
    tab.label = el('span', { class: 'tab-label', title: 'Double-click to rename' }, session.name);
    tab.statsChip = el('span', { class: 'tab-stats hidden' });
    tab.label.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        renameTab(tab);
    });
    // Quick-connect tabs have no saved session yet; offer to save one.
    tab.saveBtn = el('button', {
        class: `icon${session.id || session.local ? ' hidden' : ''}`,
        title: 'Save as session',
        onclick: (e) => { e.stopPropagation(); saveTabSession(tab); },
    }, icon('star'));
    const tabTitle = session.local ? 'Shell on this computer' : `${session.user}@${session.host}`;
    tab.perfBtn = el('button', {
        class: `icon${session.local ? ' hidden' : ''}`,
        title: 'Performance: CPU, memory, disks and network of the server',
        onclick: (e) => { e.stopPropagation(); togglePerf(tab); },
    }, '▤');
    // The rest is in the tab's menu; these buttons stay off screen but keep their state.
    tab.splitBtn = el('button', {});
    tab.header = el('div', { class: 'tab', onclick: () => activate(tab), title: tabTitle },
        tab.status,
        tab.label,
        tab.statsChip,
        tab.saveBtn,
        tab.sftpBtn,
        el('button', { class: 'icon', title: 'More actions', 'aria-label': 'Tab actions', onclick: (e) => menuFromEvent(e, tabMenu(tab)) }, icon('more')),
        el('button', { class: 'icon', title: 'Close (Ctrl+Shift+W)', 'aria-label': 'Close tab', onclick: (e) => { e.stopPropagation(); closeTab(tab); } }, icon('close')),
    );
    tab.sftp = buildSftpPanel(tab);
    tab.perf = buildPerfPanel(tab);
    tab.search = new SearchAddon();
    tab.searchBar = buildSearchBar(tab);
    tab.zoomHint = el('div', { class: 'zoom-hint' });
    tab.pane = el('div', { class: 'pane' },
        el('div', { class: 'term-wrap' }, termEl, tab.searchBar.root, tab.zoomHint, tab.perf.root),
        tab.sftp.root,
    );

    setTabColor(tab, session.color);
    $('#tabs').append(tab.header);
    $('#panes').append(tab.pane);
    headerBehaviour(tab);
    // In a split, clicking or typing in a pane makes its tab the active one.
    tab.pane.addEventListener('focusin', () => {
        if (tab.split && activeTab !== tab) activate(tab, { focus: false });
    });
    term.open(termEl);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    term.loadAddon(new WebLinksAddon((_event, uri) => BrowserOpenURL(uri)));
    term.loadAddon(tab.search);
    // OSC 7 reports the shell's folder: "file://host/path" or, from our own setup, a plain path.
    term.parser.registerOscHandler(7, (data) => {
        const dir = parseOsc7(data);
        if (dir) {
            tab.cwd = dir;
            tab.sftp.follow(dir);
        }
        return true;
    });
    attachHighlighter(tab);
    term.onSelectionChange(() => {
        const selection = term.getSelection();
        if (settings.copyOnSelect && selection) ClipboardSetText(selection);
    });

    term.onData((data) => {
        if (tab.state === 'connected') {
            Write(tab.connId, data).catch(() => {});
            broadcastInput(tab, data);
        } else if (tab.state === 'closed' && data === '\r') {
            cancelReconnect(tab);
            connectTab(tab);
        } else if (tab.state === 'closed' && data === '\x1b' && tab.reconnectTimer) {
            cancelReconnect(tab);
            term.writeln('\x1b[90mStopped reconnecting. Press Enter to reconnect.\x1b[0m');
        }
    });
    // Ctrl + mouse wheel zooms, like in a browser.
    termEl.addEventListener('wheel', (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        zoomFont(e.deltaY < 0 ? 1 : -1);
    }, { passive: false });
    term.onResize(({ cols, rows }) => {
        if (tab.state === 'connected') Resize(tab.connId, cols, rows).catch(() => {});
    });
    let pasteShortcutAt = 0; // when a paste shortcut last fired, see the paste listener below
    term.attachCustomKeyEventHandler((e) => {
        if (e.type === 'keydown') tab.lastInputAt = performance.now();
        // Ctrl+= / Ctrl+- / Ctrl+0 zoom the terminal font for every tab.
        const zoom = e.type === 'keydown' && e.ctrlKey && !e.shiftKey && !e.altKey &&
            { Equal: 1, NumpadAdd: 1, Minus: -1, NumpadSubtract: -1, Digit0: 0, Numpad0: 0 }[e.code];
        if (zoom !== false && zoom !== undefined) {
            e.preventDefault();
            zoomFont(zoom);
            return false;
        }
        if (e.type === 'keydown' && e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyV' && settings.ctrlVPaste) {
            e.preventDefault();
            pasteShortcutAt = performance.now();
            ClipboardGetText().then((text) => pasteText(tab, text));
            return false;
        }
        if (e.type !== 'keydown' || !e.ctrlKey || !e.shiftKey) return true;
        if (e.code === 'KeyC') {
            const selection = term.getSelection();
            if (selection) ClipboardSetText(selection);
            return false;
        }
        if (e.code === 'KeyT') {
            openLocalShell();
            return false;
        }
        if (e.code === 'KeyD') {
            duplicateTab(tab);
            return false;
        }
        if (e.code === 'KeyE') {
            toggleSplit(tab);
            return false;
        }
        if (e.code === 'KeyF') {
            tab.searchBar.open();
            return false;
        }
        if (e.code === 'KeyS') {
            openSnippets();
            return false;
        }
        if (e.code === 'KeyB') {
            setBroadcast(!broadcast);
            return false;
        }
        if (e.code === 'KeyV') {
            // Stop the webview's own paste event too, or the text arrives twice.
            e.preventDefault();
            pasteShortcutAt = performance.now();
            ClipboardGetText().then((text) => pasteText(tab, text));
            return false;
        }
        return true;
    });
    // Every native paste (middle click, menus) also goes through pasteText, so it
    // gets the multi-line check. Some webviews fire one after Ctrl+Shift+V despite
    // preventDefault; that one is dropped, since the shortcut already pasted.
    termEl.addEventListener('paste', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (performance.now() - pasteShortcutAt < 500) return;
        pasteText(tab, e.clipboardData?.getData('text/plain') ?? '');
    }, true);
    tab.resizeObserver = new ResizeObserver(() => {
        if (paneShown(tab)) fit.fit();
    });
    tab.resizeObserver.observe(termEl);

    tabs.add(tab);
    activate(tab);
    return tab;
}

// The session's colour marks its tab and terminal.
export function setTabColor(tab, color) {
    tab.session = { ...tab.session, color };
    for (const node of [tab.header, tab.pane]) {
        if (color) node.dataset.color = color;
        else delete node.dataset.color;
    }
}

// "webgl" draws on the GPU; "dom" is xterm's default renderer. WebGL falls back
// to DOM when it is unavailable or its GPU context is lost. The addon is loaded on
// first use, and only a tab that is shown keeps a context (see syncRenderer).
export async function setRenderer(tab, renderer) {
    if (renderer === 'webgl' && !tab.webgl && !tab.webglLoading) {
        tab.webglLoading = true;
        try {
            const { WebglAddon } = await import('@xterm/addon-webgl');
            // The tab may have been closed or hidden while the module loaded.
            if (tab.state === 'disposed' || !paneShown(tab) || settings.renderer !== 'webgl') return;
            const webgl = new WebglAddon();
            webgl.onContextLoss(() => setRenderer(tab, 'dom'));
            tab.term.loadAddon(webgl);
            tab.webgl = webgl;
        } catch (err) {
            console.warn('WebGL renderer unavailable, using DOM renderer:', err);
        } finally {
            tab.webglLoading = false;
        }
    } else if (renderer !== 'webgl' && tab.webgl) {
        tab.webgl.dispose();
        tab.webgl = null;
    }
}

// The setting says "webgl": give a context to the tabs on screen, free it in the others.
export function syncRenderer(tab) {
    return setRenderer(tab, settings.renderer === 'webgl' && paneShown(tab) ? 'webgl' : 'dom');
}

const searchDecorations = {
    matchBackground: '#5c4b1c',
    matchOverviewRuler: '#d29922',
    activeMatchBackground: '#b8860b',
    activeMatchColorOverviewRuler: '#ffd75f',
};

// Find bar over the terminal: Ctrl+Shift+F opens, Enter / Shift+Enter step, Esc closes.
function buildSearchBar(tab) {
    const input = el('input', { placeholder: 'Find in scrollback', spellcheck: 'false' });
    const count = el('span', { class: 'search-count' });
    const options = { decorations: searchDecorations };

    const find = (backwards = false) => {
        if (!input.value) return;
        if (backwards) tab.search.findPrevious(input.value, options);
        else tab.search.findNext(input.value, options);
    };
    const close = () => {
        root.classList.add('hidden');
        tab.search.clearDecorations();
        count.textContent = '';
        tab.term.focus();
    };

    input.addEventListener('input', () => {
        if (input.value) tab.search.findNext(input.value, { ...options, incremental: true });
        else {
            tab.search.clearDecorations();
            count.textContent = '';
        }
    });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            find(e.shiftKey);
        } else if (e.key === 'Escape') {
            close();
        }
    });
    tab.search.onDidChangeResults(({ resultIndex, resultCount }) => {
        if (!input.value) count.textContent = '';
        else if (resultCount === 0) count.textContent = 'No results';
        else count.textContent = resultIndex >= 0 ? `${resultIndex + 1}/${resultCount}` : `${resultCount}+`;
    });

    const button = (label, title, fn) => el('button', { class: 'icon', title, onclick: fn }, label);
    const root = el('div', { class: 'search-bar hidden' },
        input,
        count,
        button(icon('up'), 'Previous (Shift+Enter)', () => find(true)),
        button(icon('down'), 'Next (Enter)', () => find(false)),
        button(icon('close'), 'Close (Esc)', close),
    );

    return {
        root,
        open() {
            const selection = tab.term.getSelection();
            if (selection && !selection.includes('\n')) input.value = selection;
            root.classList.remove('hidden');
            input.focus();
            input.select();
            find();
        },
    };
}

function renameTab(tab) {
    const input = el('input', { class: 'tab-rename', value: tab.label.textContent, spellcheck: 'false' });
    const finish = (save) => {
        if (save && input.value.trim()) {
            tab.label.textContent = input.value.trim();
            noteTabsChanged();
        }
        input.replaceWith(tab.label);
        tab.term?.focus();
    };
    input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => input.isConnected && finish(true));
    input.addEventListener('click', (e) => e.stopPropagation());
    tab.label.replaceWith(input);
    input.focus();
    input.select();
}

async function saveTabSession(tab) {
    const saved = await editSession({ ...tab.session, id: '' });
    if (!saved) return;
    tab.session = saved;
    setTabColor(tab, saved.color);
    tab.saveBtn.classList.add('hidden');
    tab.label.textContent = saved.name;
}

// Shows a tab, together with its split partner if it has one. `focus: false`
// keeps keyboard focus where it is (used when a click already moved it).
export function activate(tab, { focus = true, view = null } = {}) {
    // With no terminal to show, a remaining remote desktop takes its place.
    if (!tab && !view) view = [...views].at(-1) ?? null;
    activeTab = tab;
    noteTabsChanged();
    const pair = tab?.split ?? null;
    for (const t of tabs) {
        const shown = t === tab || (pair !== null && t.split === pair);
        t.header.classList.toggle('active', t === tab);
        t.header.classList.toggle('split-shown', shown && t !== tab);
        t.pane.classList.toggle('hidden', !shown);
        t.pane.classList.toggle('focused', pair !== null && t === tab);
        syncRenderer(t);
        t.perf.sync();
        if (shown) highlightShown(t);
    }
    layoutSplit(pair);
    for (const v of views) {
        v.header.classList.toggle('active', v === view);
        v.pane.classList.toggle('hidden', v !== view);
        v.shown?.();
    }
    (view ?? tab)?.header.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    $('#empty').classList.toggle('hidden', tabs.size + views.size > 0);
    $('#broadcast').classList.toggle('hidden', tabs.size < 2);
    if (tabs.size < 2 && broadcast) setBroadcast(false);
    if (tab) {
        requestAnimationFrame(() => {
            for (const t of tabs) if (paneShown(t)) t.fit.fit();
            if (focus) tab.term.focus();
        });
    }
}

export const showView = (view) => activate(null, { view });

export function closeView(view) {
    const shown = !view.pane.classList.contains('hidden');
    view.header.remove();
    view.pane.remove();
    views.delete(view);
    noteTabsChanged();
    if (shown) activate([...tabs].at(-1) ?? null);
}

export const paneShown = (tab) => !tab.pane.classList.contains('hidden');

export function setState(tab, state) {
    tab.state = state;
    if (tab.session.id) renderSessions(); // live dot in the sidebar
    tab.status.className = `tab-status ${state}`;
    if (state !== 'connected') {
        tab.sftp.root.classList.add('hidden');
        tab.sftpBtn.classList.remove('on');
        tab.perf.stop();
        tab.perf.root.classList.add('hidden');
        tab.perfBtn.classList.remove('on');
    }
    tab.perf.sync();
}

function detach(tab) {
    if (!tab.connId) return;
    EventsOff(`term:data:${tab.connId}`);
    EventsOff(`term:closed:${tab.connId}`);
    tab.connId = null;
}

// With `reconnect`, a broken connection is retried on its own (if the setting is on).
export function markClosed(tab, message, { reconnect = false } = {}) {
    if (tab.state === 'disposed') return;
    detach(tab);
    setState(tab, 'closed');
    tab.term.writeln(`\r\n\x1b[90m${message} Press Enter to reconnect.\x1b[0m`);
    if (reconnect && settings.autoReconnect && !tab.session.local) scheduleReconnect(tab);
    else tab.reconnectAttempt = 0;
}

// Retries after 2, 5, 10, 20 and 30 seconds, then gives up until Enter.
const RECONNECT_DELAYS = [2, 5, 10, 20, 30];

function scheduleReconnect(tab) {
    const attempt = tab.reconnectAttempt ?? 0;
    if (attempt >= RECONNECT_DELAYS.length) {
        tab.reconnectAttempt = 0;
        tab.term.writeln('\x1b[90mStopped trying to reconnect.\x1b[0m');
        return;
    }
    const delay = RECONNECT_DELAYS[attempt];
    tab.reconnectAttempt = attempt + 1;
    tab.term.writeln(`\x1b[90mReconnecting in ${delay} s (attempt ${attempt + 1} of ${RECONNECT_DELAYS.length}). Press Esc to stop.\x1b[0m`);
    tab.reconnectTimer = setTimeout(() => {
        tab.reconnectTimer = null;
        if (tab.state === 'closed') connectTab(tab);
    }, delay * 1000);
}

function cancelReconnect(tab) {
    clearTimeout(tab.reconnectTimer);
    tab.reconnectTimer = null;
    tab.reconnectAttempt = 0;
}

// ---------- Font zoom ----------

// Changes the terminal font size for every tab and saves it; 0 resets it.
export async function zoomFont(step) {
    const size = step === 0 ? (await DefaultSettings()).fontSize : Math.min(32, Math.max(8, settings.fontSize + step));
    if (size !== settings.fontSize) {
        try {
            await saveSettings({ ...settings, fontSize: size });
        } catch {}
    }
    const hint = activeTab?.zoomHint;
    if (!hint) return;
    hint.textContent = `${settings.fontSize} px`;
    hint.classList.add('show');
    clearTimeout(hint.timer);
    hint.timer = setTimeout(() => hint.classList.remove('show'), 700);
}

export function closeTab(tab) {
    cancelReconnect(tab);
    tab.perf.stop();
    if (tab.connId) Disconnect(tab.connId);
    detach(tab);
    tab.state = 'disposed';
    tab.resizeObserver.disconnect();
    clearTimeout(tab.followIdle);
    detachHighlighter(tab);
    tab.term.dispose();
    const partner = tab.split && (tab.split.left === tab ? tab.split.right : tab.split.left);
    if (tab.split) unsplit(tab.split);
    tab.header.remove();
    tab.pane.remove();
    tabs.delete(tab);
    noteTabsChanged();
    if (activeTab === tab) activate(partner || ([...tabs].at(-1) ?? null));
    else if (partner) activate(activeTab);
}
