// The settings window, themes and the font picker.

import { THEMES, resolveTheme, applyUiTheme, onSystemThemeChange } from './themes.js';
import { Version, ConfigFolder, OpenConfigFolder, OpenURL, GetSettings, SaveSettings, DefaultSettings, ListFonts, OpenLogFolder, ListKnownHosts, RemoveKnownHost, ExportBackup, OpenBackup, RestoreBackup } from '../wailsjs/go/main/App';
import { $, el, errText, icon } from './util.js';
import { settings, tabs } from './state.js';
import { alertBox, showDialog } from './dialogs.js';
import { refreshSessions } from './sessions.js';
import { paneShown, syncRenderer } from './tabs.js';
import { PRESETS, compileRules, colorValue, findMatches, refreshHighlights } from './highlight.js';

export async function loadSettings() {
    try {
        Object.assign(settings, await GetSettings());
    } catch (err) {
        await alertBox('Could not load settings', `${errText(err)}\n\nUsing defaults.`);
    }
    applyTheme(settings.theme);
}

// Applies a theme to the app and every terminal. `id` may be "system".
function applyTheme(id) {
    const theme = resolveTheme(id);
    applyUiTheme(theme);
    for (const tab of tabs) tab.term.options.theme = theme.term;
}

onSystemThemeChange(() => settings.theme === 'system' && applyTheme('system'));

// Applies settings to every open tab without reconnecting.
function applySettings() {
    applyTheme(settings.theme);
    for (const tab of tabs) {
        tab.term.options.cursorStyle = settings.cursorStyle;
        tab.term.options.cursorBlink = settings.cursorBlink;
        tab.term.options.fontFamily = settings.fontFamily;
        tab.term.options.fontSize = settings.fontSize;
        tab.term.options.scrollback = settings.scrollback;
        tab.term.options.minimumContrastRatio = settings.minContrast || 1;
        syncRenderer(tab);
        tab.sftp.syncFollow();
        tab.perf.sync();
        if (paneShown(tab)) requestAnimationFrame(() => tab.fit.fit());
    }
    refreshHighlights();
}

const VALUE_FIELDS = ['theme', 'cursorStyle', 'renderer', 'fontFamily', 'fontSize', 'scrollback', 'minContrast', 'fileOpen', 'editorCommand', 'localEditor', 'logFolder'];
const CHECK_FIELDS = ['cursorBlink', 'filesOnConnect', 'copyOnSelect', 'followTerminal', 'tabStats', 'ctrlVPaste', 'confirmMultilinePaste', 'checkUpdates', 'restoreTabs', 'autoReconnect', 'logSessions', 'highlight', 'hardwareAcceleration'];

function fillSettingsForm(form, values) {
    for (const key of VALUE_FIELDS) form.elements[key].value = values[key];
    for (const key of CHECK_FIELDS) form.elements[key].checked = values[key];
    renderThemeGrid(values.theme);
    syncFontPicker();
    renderHighlightForm(values);
    syncScrollbackHint();
}

// ---------- Highlighting ----------

const HIGHLIGHT_COLORS = ['red', 'yellow', 'green', 'cyan', 'blue', 'magenta', 'gray'];

function renderHighlightForm(values) {
    $('#highlight-presets').replaceChildren(...PRESETS.map((p) => {
        const box = el('input', { type: 'checkbox', 'data-preset': p.id });
        box.checked = (values.highlightPresets ?? []).includes(p.id);
        return el('label', { class: 'check' }, box, el('span', { class: 'swatch-dot', style: `background:${colorValue(p.color)}` }), p.name,
            el('span', { class: 'muted preset-sample' }, p.sample));
    }));
    $('#highlight-rules').replaceChildren(...(values.highlightRules ?? []).map(ruleRow));
    renderHighlightPreview();
}

function ruleRow(rule = { name: '', pattern: '', color: 'red', ignoreCase: false }) {
    const color = el('select', { class: 'rule-color', title: 'Colour' },
        ...HIGHLIGHT_COLORS.map((c) => el('option', { value: c }, c)),
        ...(HIGHLIGHT_COLORS.includes(rule.color) ? [] : [el('option', { value: rule.color }, rule.color)]));
    color.value = rule.color;
    const pattern = el('input', { class: 'rule-pattern', placeholder: 'regular expression', spellcheck: 'false', title: 'Pattern' });
    pattern.value = rule.pattern;
    const ignoreCase = el('input', { type: 'checkbox', class: 'rule-ignore' });
    ignoreCase.checked = Boolean(rule.ignoreCase);
    const row = el('div', { class: 'forward-row rule-row' },
        pattern, color,
        el('label', { class: 'check', title: 'Ignore upper and lower case' }, ignoreCase, 'Aa'),
        el('button', { type: 'button', class: 'icon', title: 'Remove', onclick: () => { row.remove(); onSettingsEdited(); } }, icon('close')),
    );
    pattern.addEventListener('input', () => {
        try {
            new RegExp(pattern.value);
            pattern.classList.remove('invalid');
        } catch {
            pattern.classList.add('invalid');
        }
    });
    return row;
}

$('#add-highlight-rule').addEventListener('click', () => {
    const row = ruleRow();
    $('#highlight-rules').append(row);
    row.querySelector('.rule-pattern').focus();
});

// What the form's rules would colour; rules with a pattern that does not compile are left out.
function readHighlightForm() {
    const form = $('#settings-dialog form');
    return {
        highlightPresets: [...document.querySelectorAll('#highlight-presets input:checked')].map((b) => b.dataset.preset),
        highlightRules: [...document.querySelectorAll('#highlight-rules .rule-row')].map((row) => ({
            name: '',
            pattern: row.querySelector('.rule-pattern').value.trim(),
            color: row.querySelector('.rule-color').value,
            ignoreCase: row.querySelector('.rule-ignore').checked,
        })).filter((r) => r.pattern),
        highlight: form.elements.highlight.checked,
    };
}

function renderHighlightPreview() {
    const form = $('#settings-dialog form');
    const t = resolveTheme(form.elements.theme.value).term;
    const box = $('#highlight-preview');
    box.style.fontFamily = form.elements.fontFamily.value || defaultFontStack;
    box.style.fontSize = `${Number(form.elements.fontSize.value) || 14}px`;
    box.style.background = t.background;
    box.style.color = t.foreground;
    const saved = { highlightPresets: settings.highlightPresets, highlightRules: settings.highlightRules };
    Object.assign(settings, readHighlightForm());
    const rules = form.elements.highlight.checked ? compileRules() : [];
    Object.assign(settings, saved);
    const lines = [
        '2026-12-16 09:41:07 INFO  listening on 10.0.2.15:8080',
        '2026-12-16 09:41:09 WARN  request timed out, retrying',
        '2026-12-16 09:41:10 ERROR connection refused: db.example',
        'tests passed. See https://example.com/docs and /var/log/app/app.log',
    ];
    box.replaceChildren(...lines.flatMap((text) => {
        const parts = [];
        let at = 0;
        for (const m of findMatches(text, rules)) {
            parts.push(text.slice(at, m.start), el('span', { style: `color:${resolveColor(m.color, t)}` }, text.slice(m.start, m.end)));
            at = m.end;
        }
        parts.push(`${text.slice(at)}\n`);
        return parts;
    }));
}

// colorValue reads the saved theme; the preview follows the theme chosen in the form.
const PREVIEW_ANSI = { red: 'red', green: 'green', yellow: 'yellow', blue: 'blue', magenta: 'magenta', cyan: 'cyan', gray: 'brightBlack' };
const resolveColor = (name, term) => (name.startsWith('#') ? name : term[PREVIEW_ANSI[name]] ?? term.foreground);

// xterm.js keeps about 2 KB per scrollback line, in every open tab.
function syncScrollbackHint() {
    const lines = Number($('#settings-dialog form').elements.scrollback.value) || 0;
    $('#scrollback-hint').textContent = `About ${Math.max(1, Math.round(lines * 2 / 1024))} MB of memory per tab when full. Applies to open tabs at once.`;
}

function onSettingsEdited() {
    syncScrollbackHint();
    renderHighlightPreview();
    updateSettingsDirty();
}

// ---------- Font picker ----------

// The picker lists the monospace fonts installed on this computer, each drawn
// in its own face. Picking one stores `"Name", monospace` in the font list
// field; "Default" stores the built-in list.
let defaultFontStack = '';
let monoFonts = null; // cached after the first look

// monospaceFonts keeps the installed fonts whose letters all have one width.
// A font is installed when text in it measures the same with a sans-serif and
// a serif fallback behind it (so neither fallback was used).
function monospaceFonts(names) {
    const ctx = document.createElement('canvas').getContext('2d');
    const width = (font, text) => {
        ctx.font = `20px ${font}`;
        return ctx.measureText(text).width;
    };
    const sample = 'mmmmmmmmmmlli10OW';
    return names.filter((name) => {
        const face = `"${name.replace(/"/g, '')}"`;
        if (Math.abs(width(`${face}, sans-serif`, sample) - width(`${face}, serif`, sample)) > 0.5) return false;
        return Math.abs(width(`${face}, serif`, 'iiiiiiiiii') - width(`${face}, serif`, 'MMMMMMMMMM')) < 0.5;
    });
}

async function loadFonts() {
    if (!defaultFontStack) defaultFontStack = (await DefaultSettings()).fontFamily;
    if (!monoFonts) {
        try {
            monoFonts = monospaceFonts(await ListFonts() ?? []);
        } catch {
            monoFonts = [];
        }
    }
}

const fontStackFor = (name) => (name === null ? defaultFontStack : `"${name}", monospace`);

// firstFont names the font a stack starts with, or null for the default stack.
function firstFont(stack) {
    if (!stack || stack === defaultFontStack) return null;
    return stack.split(',')[0].trim().replace(/^["']|["']$/g, '');
}

function syncFontPicker() {
    const form = $('#settings-dialog form');
    const stack = form.elements.fontFamily.value;
    const name = firstFont(stack);
    const label = $('#font-picker-name');
    label.textContent = name === null ? 'Default (JetBrains Mono and fallbacks)' : name;
    label.style.fontFamily = stack || defaultFontStack;
    // A list the picker cannot show as one font stays visible in the custom field.
    const custom = name !== null && stack !== fontStackFor(name);
    if (custom) $('#font-custom').open = true;
    renderFontPreview();
}

function renderFontPreview() {
    const form = $('#settings-dialog form');
    const t = resolveTheme(form.elements.theme.value).term;
    const box = $('#font-preview');
    box.style.fontFamily = form.elements.fontFamily.value || defaultFontStack;
    box.style.fontSize = `${Number(form.elements.fontSize.value) || 14}px`;
    box.style.background = t.background;
    box.style.color = t.foreground;
    box.replaceChildren(
        el('span', { style: `color:${t.green ?? '#0dbc79'}` }, 'deploy@web-01'), ':~$ ls -la\n',
        'drwxr-xr-x  6 deploy  4096 ', el('span', { style: `color:${t.blue ?? '#2472c8'}` }, 'app'), '\n',
        '0O 1lI |{}[]() => != <= ~ @#%&\n',
        'The quick brown fox jumps over the lazy dog',
    );
}

function setFont(name) {
    const form = $('#settings-dialog form');
    form.elements.fontFamily.value = fontStackFor(name);
    closeFontMenu();
    syncFontPicker();
    updateSettingsDirty();
}

function renderFontList() {
    const q = $('#font-search').value.trim().toLowerCase();
    const current = firstFont($('#settings-dialog form').elements.fontFamily.value);
    const options = [null, ...monoFonts].filter((n) => !q || (n ?? 'default').toLowerCase().includes(q));
    const list = $('#font-list');
    list.replaceChildren(...options.map((name) => el('button', {
        type: 'button',
        role: 'option',
        class: `font-option${name === current ? ' selected' : ''}`,
        style: `font-family:${fontStackFor(name)}`,
        onclick: () => setFont(name),
    }, name ?? 'Default', name === null ? el('small', {}, 'JetBrains Mono and fallbacks') : '')));
    if (!options.length) list.append(el('p', { class: 'muted' }, monoFonts.length ? 'No font matches.' : 'No monospace fonts found.'));
    list.querySelector('.font-option')?.classList.add('cursor');
}

async function openFontMenu() {
    await loadFonts();
    $('#font-menu').classList.remove('hidden');
    $('#font-search').value = '';
    renderFontList();
    $('#font-list .selected')?.scrollIntoView({ block: 'nearest' });
    $('#font-search').focus();
}

function closeFontMenu() {
    $('#font-menu').classList.add('hidden');
}

const fontMenuOpen = () => !$('#font-menu').classList.contains('hidden');

$('#font-picker').addEventListener('click', () => (fontMenuOpen() ? closeFontMenu() : openFontMenu()));
$('#font-search').addEventListener('input', renderFontList);
$('#font-search').addEventListener('keydown', (e) => {
    const items = [...document.querySelectorAll('#font-list .font-option')];
    const at = items.findIndex((i) => i.classList.contains('cursor'));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = items[Math.max(0, Math.min(items.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))];
        items.forEach((i) => i.classList.toggle('cursor', i === next));
        next?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
        e.preventDefault();
        items[at]?.click();
    } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeFontMenu();
        $('#font-picker').focus();
    }
});
// Esc in the menu closes only the menu, not the settings window.
$('#settings-dialog').addEventListener('cancel', (e) => {
    if (fontMenuOpen()) {
        e.preventDefault();
        closeFontMenu();
    }
});
document.addEventListener('mousedown', (e) => {
    if (fontMenuOpen() && !e.target.closest('.font-field')) closeFontMenu();
});
$('#settings-dialog form').elements.fontSize.addEventListener('input', renderFontPreview);
$('#settings-dialog form').elements.fontFamily.addEventListener('input', syncFontPicker);

// Theme cards with a small preview: app background, panel, accent and terminal colours.
// Clicking one previews it live; Cancel restores the saved theme.
function renderThemeGrid(selected) {
    const form = $('#settings-dialog form');
    const card = (id, theme, label) => {
        const t = theme.term;
        const swatches = [t.background, theme.ui.bg2, theme.ui.accent, t.red ?? '#cd3131', t.green ?? '#0dbc79', t.blue ?? '#2472c8', t.foreground];
        return el('button', {
            type: 'button',
            class: `theme-card${id === selected ? ' selected' : ''}`,
            title: label,
            onclick: () => {
                form.elements.theme.value = id;
                applyTheme(id);
                renderThemeGrid(id);
                renderFontPreview();
                updateSettingsDirty();
            },
        },
            el('span', { class: 'theme-preview', style: `background:${t.background};color:${t.foreground}` },
                el('span', { class: 'theme-prompt' }, el('span', { style: `color:${t.green ?? '#0dbc79'}` }, 'user@host'), ':~$ ls'),
                el('span', { class: 'theme-swatches' }, ...swatches.map((c) => el('span', { style: `background:${c}` }))),
            ),
            el('span', { class: 'theme-name' }, label),
        );
    };
    const cards = [card('system', resolveTheme('system'), 'System (light/dark)')];
    for (const [id, theme] of Object.entries(THEMES)) cards.push(card(id, theme, theme.name));
    $('#theme-grid').replaceChildren(...cards);
}

// Left-hand navigation between the settings sections.
for (const btn of document.querySelectorAll('.settings-nav [data-section]')) {
    btn.addEventListener('click', () => showSettingsSection(btn.dataset.section));
}

function showSettingsSection(name) {
    for (const b of document.querySelectorAll('.settings-nav [data-section]')) b.classList.toggle('active', b.dataset.section === name);
    for (const sec of document.querySelectorAll('.settings-body section')) sec.classList.toggle('hidden', sec.dataset.section !== name);
    $('.settings-body').scrollTop = 0;
    if (name === 'hosts') renderKnownHosts();
}

// Search: hides sections without a match, opens the first one that has one when
// the open section has none, and highlights the matching settings.
function filterSettings() {
    const q = $('#settings-search').value.trim().toLowerCase();
    let first = null;
    for (const btn of document.querySelectorAll('.settings-nav [data-section]')) {
        const sec = document.querySelector(`.settings-body section[data-section="${btn.dataset.section}"]`);
        let hit = !q || btn.textContent.toLowerCase().includes(q);
        for (const item of sec.querySelectorAll('label, p, .shortcut, .theme-card, h3')) {
            const match = Boolean(q) && item.textContent.toLowerCase().includes(q);
            item.classList.toggle('match', match && item.tagName !== 'H3');
            hit ||= match;
        }
        btn.classList.toggle('hidden', !hit);
        if (hit && !first) first = btn.dataset.section;
    }
    $('#settings-no-match').classList.toggle('hidden', Boolean(first));
    const active = document.querySelector('.settings-nav [data-section].active');
    if (first && (!active || active.classList.contains('hidden'))) showSettingsSection(first);
}
$('#settings-search').addEventListener('input', filterSettings);
$('#settings-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') e.preventDefault(); // do not submit the settings form
});

// The keyboard shortcuts, shown in Settings.
const SHORTCUTS = [
    ['Ctrl+Shift+C / Ctrl+Shift+V', 'Copy / paste'],
    ['Ctrl+V', 'Paste, when "Ctrl+V pastes" is on'],
    ['Ctrl+Shift+F', 'Find in scrollback'],
    ['Ctrl+Shift+D', 'Duplicate the tab on the same connection'],
    ['Ctrl+Shift+E', 'Split: a second shell side by side'],
    ['Ctrl+Shift+T', 'New local shell tab'],
    ['Ctrl+Shift+P', 'Command palette: sessions, tabs, actions, settings'],
    ['Ctrl+Shift+S', 'Snippets'],
    ['Ctrl+Shift+B', 'Type in all tabs at once'],
    ['Ctrl+Tab / Ctrl+Shift+Tab', 'Next / previous tab'],
    ['Ctrl+Shift+W', 'Close the tab'],
    ['Ctrl+= / Ctrl+- / Ctrl+0', 'Bigger / smaller / default font'],
    ['Ctrl + mouse wheel', 'Bigger / smaller font'],
    ['Enter (closed tab)', 'Reconnect'],
    ['Esc (reconnecting tab)', 'Stop reconnecting'],
    ['Double-click a tab', 'Rename it'],
];
$('#shortcut-list').replaceChildren(...SHORTCUTS.map(([keys, what]) => el('div', { class: 'shortcut' }, el('kbd', {}, keys), el('span', {}, what))));

// Trusted host keys from ~/.ssh/known_hosts (read only) and Gophershell's own
// file, where entries can be removed so the next connection asks again.
async function renderKnownHosts() {
    const listEl = $('#known-hosts');
    let list;
    try {
        list = await ListKnownHosts();
    } catch (err) {
        listEl.replaceChildren(el('p', { class: 'muted' }, errText(err)));
        return;
    }
    if (!list.length) {
        listEl.replaceChildren(el('p', { class: 'muted' }, 'No trusted hosts yet. A host is added here the first time you accept its key.'));
        return;
    }
    listEl.replaceChildren(...list.map((h) => el('div', { class: 'known-host' },
        el('span', { class: 'known-host-text' },
            el('span', { class: 'known-host-name' }, h.hosts),
            el('span', { class: 'known-host-key' }, `${h.keyType} ${h.fingerprint}`),
        ),
        h.removable
            ? el('button', {
                type: 'button',
                title: 'Forget this key; the next connection asks again',
                onclick: async () => {
                    try {
                        await RemoveKnownHost(h.line, h.fingerprint);
                    } catch (err) {
                        $('#known-hosts-status').textContent = errText(err);
                    }
                    renderKnownHosts();
                },
            }, 'Remove')
            : el('span', { class: 'muted known-host-source', title: h.file }, '~/.ssh, read only'),
    )));
}

$('#settings-open-folder').addEventListener('click', () => OpenConfigFolder());
$('#open-log-folder').addEventListener('click', () => OpenLogFolder().catch((err) => alertBox('Could not open the log folder', errText(err))));

$('#backup-export').addEventListener('click', async () => {
    const status = $('#backup-status');
    try {
        const path = await ExportBackup();
        if (path) status.textContent = `Saved to ${path}`;
    } catch (err) {
        status.textContent = `Could not save the backup: ${errText(err)}`;
    }
});

// Restoring needs its own dialog, and dialogs open one at a time, so the
// settings dialog closes first (unsaved changes there are dropped, like Cancel).
$('#backup-restore').addEventListener('click', async () => {
    let backup;
    try {
        backup = await OpenBackup();
    } catch (err) {
        $('#backup-status').textContent = errText(err);
        return;
    }
    if (!backup?.format) return;
    $('#settings-dialog').close('cancel');
    const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const { action } = await showDialog($('#restore-dialog'), {
        setup: () => {
            const made = backup.created ? ` from ${new Date(backup.created).toLocaleString()}` : '';
            $('#restore-summary').textContent = `Backup${made}: ${count(backup.sessions?.length ?? 0, 'session')}, ` +
                `${count(backup.snippets?.length ?? 0, 'snippet')}, ${count(backup.folders?.length ?? 0, 'folder')}.`;
            $('#restore-settings').checked = false;
        },
    });
    if (action !== 'ok') return;
    try {
        const withSettings = $('#restore-settings').checked;
        const res = await RestoreBackup(backup, withSettings);
        if (withSettings) await loadSettings().then(applySettings);
        await refreshSessions();
        const skipped = res.skipped ? ` ${count(res.skipped, 'session')} you already had ${res.skipped === 1 ? 'was' : 'were'} skipped.` : '';
        await alertBox('Backup restored', `Added ${count(res.sessions, 'session')}, ${count(res.snippets, 'snippet')} and ${count(res.folders, 'folder')}.${skipped}`);
    } catch (err) {
        await alertBox('Could not restore the backup', errText(err));
    }
});
$('#settings-github').addEventListener('click', (e) => {
    e.preventDefault();
    OpenURL('https://github.com/devEJesus/gophershell');
});

$('#settings-reset').addEventListener('click', async () => {
    const defaults = await DefaultSettings();
    fillSettingsForm($('#settings-dialog form'), defaults);
    applyTheme(defaults.theme);
    updateSettingsDirty();
});

export async function saveSettings(next) {
    Object.assign(settings, await SaveSettings(next));
    applySettings();
}

// readSettingsForm returns the settings as the form shows them.
function readSettingsForm() {
    const form = $('#settings-dialog form');
    return {
        theme: form.elements.theme.value,
        cursorStyle: form.elements.cursorStyle.value,
        cursorBlink: form.elements.cursorBlink.checked,
        renderer: form.elements.renderer.value,
        fontFamily: form.elements.fontFamily.value,
        fontSize: Number(form.elements.fontSize.value) || 0,
        scrollback: Number(form.elements.scrollback.value) || 0,
        filesOnConnect: form.elements.filesOnConnect.checked,
        copyOnSelect: form.elements.copyOnSelect.checked,
        followTerminal: form.elements.followTerminal.checked,
        tabStats: form.elements.tabStats.checked,
        fileOpen: form.elements.fileOpen.value,
        editorCommand: form.elements.editorCommand.value,
        localEditor: form.elements.localEditor.value,
        ctrlVPaste: form.elements.ctrlVPaste.checked,
        confirmMultilinePaste: form.elements.confirmMultilinePaste.checked,
        checkUpdates: form.elements.checkUpdates.checked,
        restoreTabs: form.elements.restoreTabs.checked,
        autoReconnect: form.elements.autoReconnect.checked,
        logSessions: form.elements.logSessions.checked,
        logFolder: form.elements.logFolder.value,
        minContrast: Number(form.elements.minContrast.value) || 1,
        ...readHighlightForm(),
    };
}

// "Unsaved changes" shows while the form differs from the saved settings.
function updateSettingsDirty() {
    const shown = readSettingsForm();
    const dirty = Object.keys(shown).some((k) => JSON.stringify(shown[k]) !== JSON.stringify(settings[k]));
    $('#settings-dirty').classList.toggle('hidden', !dirty);
}
$('#settings-dialog form').addEventListener('input', onSettingsEdited);
$('#settings-dialog form').addEventListener('change', onSettingsEdited);

// Opens the settings window at `section` (a data-section name).
export async function openSettings(section = 'appearance') {
    const { action, data } = await showDialog($('#settings-dialog'), {
        setup: async () => {
            await loadFonts();
            closeFontMenu();
            $('#font-custom').open = false;
            fillSettingsForm($('#settings-dialog form'), settings);
            $('#settings-search').value = '';
            filterSettings();
            showSettingsSection(section);
            updateSettingsDirty();
            $('#settings-version').textContent = `Gophershell ${await Version()}`;
            $('#settings-config-folder').textContent = await ConfigFolder();
            $('#backup-status').textContent = '';
        },
        collect: readSettingsForm,
    });
    if (action !== 'save') {
        applyTheme(settings.theme); // undo a previewed theme
        return;
    }
    try {
        await saveSettings(data);
    } catch (err) {
        applyTheme(settings.theme);
        await alertBox('Could not save settings', errText(err));
    }
}

$('#open-settings').addEventListener('click', () => openSettings());
