// Highlighting: colours words such as ERROR or an IP address in terminal output.
// The text itself is never changed. xterm.js decorations paint over the cells
// after the output is written, so copy, search and session logs see the original.

import { settings, tabs } from './state.js';
import { resolveTheme } from './themes.js';

// Built-in rules. `default` ones are on until the user turns them off; the
// settings keep the IDs of the enabled ones. A pattern with a group colours the group only.
export const PRESETS = [
    { id: 'errors', name: 'Errors', color: 'red', flags: 'i',
      pattern: String.raw`\b(?:errors?|fatal|critical|failed|failures?|panic|exceptions?|denied|refused|segfault|traceback|cannot|unable to|not found|no such file or directory)\b`,
      sample: 'ERROR connection refused, permission denied, command not found' },
    { id: 'warnings', name: 'Warnings', color: 'yellow', flags: 'i',
      pattern: String.raw`\b(?:warn(?:ing)?s?|deprecated|timed? ?out|retrying)\b`,
      sample: 'WARN disk almost full, request timed out' },
    { id: 'success', name: 'Success', color: 'green', flags: 'i',
      pattern: String.raw`\b(?:success(?:ful(?:ly)?)?|succeeded|passed|healthy|active \(running\))\b`,
      sample: 'tests passed, Active: active (running)' },
    { id: 'levels', name: 'Log levels (INFO, DEBUG, TRACE)', color: 'cyan', flags: '',
      pattern: String.raw`\b(?:INFO|DEBUG|TRACE|NOTICE)\b`, sample: '[INFO] listening on :8080' },
    { id: 'timestamps', name: 'Dates and times', color: 'gray', flags: '',
      pattern: String.raw`\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?|\b\d{2}:\d{2}:\d{2}\b`,
      sample: '2026-12-16 09:41:07 started' },
    { id: 'ips', name: 'IP addresses', color: 'blue', flags: '',
      pattern: String.raw`\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b`, sample: 'from 10.0.2.15:5432' },
    { id: 'urls', name: 'Web addresses', color: 'blue', flags: 'i',
      pattern: String.raw`https?://[^\s"'<>)\]]+`, sample: 'see https://example.com/docs' },
    { id: 'paths', name: 'Absolute paths', color: 'magenta', flags: '',
      pattern: String.raw`(?:^|[\s=:(])(\/(?:[\w.@%+~-]+\/)*[\w.@%+~-]+)`, sample: 'wrote /var/log/app/app.log' },
];

const NAMED = { red: 'red', green: 'green', yellow: 'yellow', blue: 'blue', magenta: 'magenta', cyan: 'cyan', gray: 'brightBlack' };

// The ANSI colour of the current theme, or the colour typed as #rrggbb.
export function colorValue(name) {
    if (name.startsWith('#')) return name;
    return resolveTheme(settings.theme).term[NAMED[name] ?? 'white'] ?? '#888888';
}

// The rules in force: the user's first, then the enabled presets. Invalid patterns are left out.
// Compiling is not free, so the scanner uses cachedRules(), which refreshHighlights() resets.
export function compileRules() {
    const rules = [];
    const add = (pattern, flags, color) => {
        try {
            rules.push({ re: new RegExp(pattern, `g${flags}`), color });
        } catch {}
    };
    for (const r of settings.highlightRules ?? []) add(r.pattern, r.ignoreCase ? 'i' : '', r.color);
    for (const p of PRESETS) {
        if ((settings.highlightPresets ?? []).includes(p.id)) add(p.pattern, p.flags, p.color);
    }
    return rules;
}

let rulesCache = null;
const cachedRules = () => (rulesCache ??= compileRules());

const MAX_MATCHES_PER_LINE = 30;

// Finds the coloured ranges of one line of text: [{ start, end, color }], where the
// first rule to claim a character wins. Pure, so the settings preview uses it too.
export function findMatches(text, rules) {
    const taken = new Uint8Array(text.length);
    const found = [];
    for (const rule of rules) {
        rule.re.lastIndex = 0;
        for (let m; found.length < MAX_MATCHES_PER_LINE && (m = rule.re.exec(text));) {
            if (m[0] === '') {
                rule.re.lastIndex++;
                continue;
            }
            // A group colours only itself, so a rule can ask for context in front of a word.
            const group = m[1] !== undefined ? m[1] : m[0];
            const start = m[1] !== undefined ? m.index + m[0].indexOf(m[1]) : m.index;
            const end = start + group.length;
            if (taken.subarray(start, end).some(Boolean)) continue;
            taken.fill(1, start, end);
            found.push({ start, end, color: rule.color });
        }
    }
    return found.sort((a, b) => a.start - b.start);
}

// ---- terminal side ----

// tab.hl.entries: one per coloured line, { marker, text, decorations }.
export function attachHighlighter(tab) {
    tab.hl = { entries: [], frame: 0 };
    const schedule = () => scheduleScan(tab);
    tab.term.onWriteParsed(schedule);
    tab.term.onScroll(schedule);
    tab.term.onResize(schedule);
    tab.term.buffer.onBufferChange(() => {
        clearHighlights(tab);
        schedule();
    });
}

// Called when a tab closes: no scan may run for it afterwards.
export function detachHighlighter(tab) {
    cancelAnimationFrame(tab.hl.frame);
    tab.hl.frame = 0;
    tab.hl.closed = true;
    clearHighlights(tab);
}

// Called when a tab's pane becomes visible: lines that arrived meanwhile get their colours.
export function highlightShown(tab) {
    scheduleScan(tab);
}

export function clearHighlights(tab) {
    for (const e of tab.hl.entries) disposeEntry(e);
    tab.hl.entries = [];
}

function disposeEntry(e) {
    for (const d of e.decorations) d.dispose();
    e.marker.dispose();
}

// Called when the rules, the setting or the theme changed.
export function refreshHighlights() {
    rulesCache = null;
    for (const tab of tabs) {
        clearHighlights(tab);
        scheduleScan(tab);
    }
}

function scheduleScan(tab) {
    if (tab.hl.frame || tab.hl.closed) return;
    tab.hl.frame = requestAnimationFrame(() => {
        tab.hl.frame = 0;
        scan(tab);
    });
}

// Reads a buffer line cell by cell: its text, the column each character starts in, how many
// columns it covers, and whether the program gave it a colour of its own.
function readLine(line, cols) {
    const cell = line.getCell(0);
    if (!cell) return null;
    let text = '';
    const col = [];
    const width = [];
    const custom = [];
    for (let x = 0; x < cols; x++) {
        const c = line.getCell(x, cell);
        if (!c || c.getWidth() === 0) continue;
        const chars = c.getChars() || ' ';
        for (let i = 0; i < chars.length; i++) {
            col.push(x);
            width.push(c.getWidth());
            custom.push(!c.isFgDefault());
        }
        text += chars;
    }
    return { text: text.trimEnd(), col, width, custom };
}

function scan(tab) {
    // A hidden tab is scanned when it is shown again (highlightShown).
    if (tab.pane.classList.contains('hidden')) return;
    const { term } = tab;
    const buf = term.buffer.active;
    // Full-screen programs (vim, htop, less) draw their own colours.
    if (!settings.highlight || buf.type === 'alternate') {
        clearHighlights(tab);
        return;
    }
    const rules = cachedRules();
    const live = new Map();
    const kept = [];
    for (const e of tab.hl.entries) {
        if (e.marker.isDisposed) continue;
        live.set(e.marker.line, e);
        kept.push(e);
    }
    const cursorLine = buf.baseY + buf.cursorY;
    for (let row = 0; row < term.rows; row++) {
        const lineNo = buf.viewportY + row;
        const line = buf.getLine(lineNo);
        if (!line) continue;
        const old = live.get(lineNo);
        const text = line.translateToString(true);
        if (!text) {
            if (old) {
                disposeEntry(old);
                kept.splice(kept.indexOf(old), 1);
            }
            continue;
        }
        if (old && old.text === text) continue;
        // Most lines have no match: the cell by cell read is only done for those that do.
        let matches = findMatches(text, rules);
        let data = null;
        if (matches.length) {
            data = readLine(line, term.cols);
            if (!data) continue;
            matches = matches.filter((m) => !data.custom.slice(m.start, m.end).some(Boolean));
        }
        if (old) disposeEntry(old);
        if (!matches.length) {
            if (old) kept.splice(kept.indexOf(old), 1);
            continue;
        }
        const marker = term.registerMarker(lineNo - cursorLine);
        if (!marker) continue;
        const decorations = [];
        for (const m of matches) {
            const x = data.col[m.start];
            const last = m.end - 1;
            const decoration = term.registerDecoration({
                marker,
                x,
                width: data.col[last] + data.width[last] - x,
                foregroundColor: colorValue(m.color),
            });
            if (decoration) decorations.push(decoration);
        }
        const entry = { marker, text, decorations };
        if (old) kept.splice(kept.indexOf(old), 1, entry);
        else kept.push(entry);
    }
    tab.hl.entries = kept;
}
