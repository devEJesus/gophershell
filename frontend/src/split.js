// Split view: two tabs side by side.

import { $, el } from './util.js';
import { tabs } from './state.js';
import { activate, activeTab } from './tabs.js';
import { duplicateTab } from './connect.js';

// Two tabs can share the view side by side. Both point at one pair object:
// { left, right, ratio }, ratio being the left pane's share of the width.
const splitDivider = el('div', { class: 'split-divider hidden', title: 'Drag to resize' });
$('#panes').append(splitDivider);

export function layoutSplit(pair) {
    for (const t of tabs) {
        if (t.split === pair && pair) continue;
        t.pane.style.left = t.pane.style.right = '';
    }
    splitDivider.classList.toggle('hidden', !pair);
    if (!pair) return;
    const pct = pair.ratio * 100;
    pair.left.pane.style.left = '0';
    pair.left.pane.style.right = `${100 - pct}%`;
    pair.right.pane.style.left = `${pct}%`;
    pair.right.pane.style.right = '0';
    splitDivider.style.left = `${pct}%`;
}

// Splits a tab with a new shell on the same connection (a duplicate), or undoes
// the split when the tab already has a partner. The partner stays open as its own tab.
export function toggleSplit(tab) {
    if (tab.split) {
        unsplit(tab.split);
        activate(tab);
        return;
    }
    duplicateTab(tab, { split: true });
}

export function pairTabs(left, right) {
    const pair = { left, right, ratio: 0.5 };
    left.split = right.split = pair;
    left.header.after(right.header);
    for (const t of [left, right]) {
        t.splitBtn.classList.add('on');
        t.splitBtn.title = 'Unsplit (Ctrl+Shift+E)';
    }
}

export function unsplit(pair) {
    for (const t of [pair.left, pair.right]) {
        t.split = null;
        t.header.classList.remove('split-shown');
        t.pane.classList.remove('focused');
        t.splitBtn.classList.remove('on');
        t.splitBtn.title = 'Split: open a second shell side by side (Ctrl+Shift+E)';
    }
}

splitDivider.addEventListener('pointerdown', (e) => {
    const pair = activeTab?.split;
    if (!pair) return;
    e.preventDefault();
    splitDivider.setPointerCapture(e.pointerId);
    splitDivider.classList.add('dragging');
    let frame = 0;
    const move = (ev) => {
        const rect = $('#panes').getBoundingClientRect();
        pair.ratio = Math.min(Math.max((ev.clientX - rect.left) / rect.width, 0.2), 0.8);
        layoutSplit(pair);
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => { pair.left.fit.fit(); pair.right.fit.fit(); });
    };
    const up = () => {
        splitDivider.classList.remove('dragging');
        splitDivider.removeEventListener('pointermove', move);
        activeTab?.term.focus();
    };
    splitDivider.addEventListener('pointermove', move);
    splitDivider.addEventListener('pointerup', up, { once: true });
});
