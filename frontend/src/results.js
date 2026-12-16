// Results of a snippet run on several servers at once, collected without typing into the terminals.

import { RunCommand } from '../wailsjs/go/main/App';
import { ClipboardSetText } from '../wailsjs/runtime/runtime';
import { $, el, errText } from './util.js';
import { showDialog } from './dialogs.js';

const outputOf = (r) => [r.stdout, r.stderr].filter(Boolean).join(r.stdout && r.stderr && !r.stdout.endsWith('\n') ? '\n' : '');

// jobs: [{ label, connId, command }]. Opens the dialog at once and fills each row as its server answers.
export async function runAndCollect(snippetName, jobs) {
    const rows = jobs.map((job) => {
        const status = el('span', { class: 'result-status' }, 'running…');
        const out = el('pre', { class: 'result-output' });
        const box = el('details', { class: 'result running' },
            el('summary', {}, el('span', { class: 'result-name' }, job.label), status),
            out,
        );
        return { job, box, status, out, result: null };
    });
    const summary = el('p', { class: 'muted' });
    const updateSummary = () => {
        const done = rows.filter((r) => r.result);
        const ok = done.filter((r) => r.result.exit === 0 && !r.result.error).length;
        summary.textContent = done.length < rows.length
            ? `${done.length} of ${rows.length} finished…`
            : `${ok} of ${rows.length} succeeded${ok < rows.length ? `, ${rows.length - ok} failed` : ''}.`;
    };

    const finish = (row, result) => {
        row.result = { exit: result.exit, error: result.error }; // the text lives only in the page
        const failed = result.exit !== 0 || result.error;
        const text = outputOf(result);
        row.box.classList.remove('running');
        row.box.classList.toggle('failed', Boolean(failed));
        row.status.textContent = result.error ? result.error : `exit ${result.exit} · ${(result.millis / 1000).toFixed(1)} s`;
        row.out.textContent = (text || '(no output)') + (result.truncated ? '\n… output cut at 256 KB' : '');
        row.box.open = Boolean(failed) || rows.length === 1;
        updateSummary();
    };

    const text = () => rows.map((r) => `=== ${r.job.label}${r.result ? ` (exit ${r.result.exit}${r.result.error ? `: ${r.result.error}` : ''})` : ' (running)'} ===\n${r.result ? r.out.textContent : ''}`).join('\n\n');

    const shown = showDialog($('#results-dialog'), {
        setup: () => {
            $('#results-title').textContent = snippetName;
            $('#results-command').textContent = jobs[0].command.split('\n').join(' ⏎ ');
            $('#results-list').replaceChildren(summary, ...rows.map((r) => r.box));
            updateSummary();
            $('#results-copy').onclick = () => ClipboardSetText(text());
        },
    });
    // A few servers at a time: each answer can be up to 256 KB, in Go and in the page.
    const queue = [...rows];
    const worker = async () => {
        for (let row; (row = queue.shift());) {
            try {
                finish(row, await RunCommand(row.job.connId, row.job.command));
            } catch (err) {
                finish(row, { stdout: '', stderr: '', exit: -1, error: errText(err), millis: 0, truncated: false });
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(4, rows.length) }, worker));
    await shown;
    // Closed: let go of the output.
    $('#results-list').replaceChildren();
    $('#results-copy').onclick = null;
}
