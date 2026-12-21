// Performance page: a view over a tab's terminal that shows how busy the server is.
// It asks the server every few seconds, but only while the page is open.

import { ServerStats } from '../wailsjs/go/main/App';
import { el, errText, formatSize } from './util.js';

const INTERVAL = 2000;
const HISTORY = 60; // readings kept for the graphs

const SVG = 'http://www.w3.org/2000/svg';

function spark() {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', `0 0 ${HISTORY - 1} 100`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.classList.add('perf-spark');
    const line = document.createElementNS(SVG, 'polyline');
    svg.append(line);
    return { svg, line };
}

function drawSpark(s, values, max) {
    const top = max > 0 ? max : 1;
    const start = HISTORY - values.length;
    s.line.setAttribute('points', values.map((v, i) => `${start + i - 1},${(100 - Math.min(Math.max(v, 0) / top, 1) * 100).toFixed(1)}`).join(' '));
}

function card(title, ...body) {
    return el('section', { class: 'perf-card' }, el('h4', {}, title), ...body);
}

function bar() {
    const fill = el('div', { class: 'perf-fill' });
    return { root: el('div', { class: 'perf-bar' }, fill), fill };
}

function setBar(b, percent) {
    b.fill.style.width = `${Math.min(Math.max(percent, 0), 100)}%`;
    b.fill.dataset.level = percent >= 90 ? 'high' : percent >= 70 ? 'mid' : 'ok';
}

function formatUptime(seconds) {
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}

const rate = (n) => (n < 0 ? '–' : `${formatSize(n)}/s`);

export function buildPerfPanel(tab) {
    const cpuCards = { value: el('div', { class: 'perf-big' }, '–'), sub: el('div', { class: 'perf-sub' }), spark: spark() };
    const mem = { value: el('div', { class: 'perf-big' }, '–'), sub: el('div', { class: 'perf-sub' }), bar: bar(), swap: el('div', { class: 'perf-sub' }), spark: spark() };
    const net = { down: el('div', { class: 'perf-big' }, '–'), up: el('div', { class: 'perf-sub' }), spark: spark() };
    const disks = el('div', { class: 'perf-disks' });
    const procs = el('tbody');
    const title = el('span', { class: 'perf-title' }, 'Performance');
    const info = el('span', { class: 'perf-info muted' });
    const error = el('div', { class: 'perf-error hidden' });
    const closeBtn = el('button', { class: 'icon', title: 'Back to the terminal', onclick: () => showPerf(tab, false) }, 'Back to terminal');

    const body = el('div', { class: 'perf-body' },
        el('div', { class: 'perf-grid' },
            card('CPU', cpuCards.value, cpuCards.sub, cpuCards.spark.svg),
            card('Memory', mem.value, mem.bar.root, mem.sub, mem.swap, mem.spark.svg),
            card('Network', net.down, net.up, net.spark.svg),
        ),
        card('Disks', disks),
        card('Busiest processes', el('table', { class: 'perf-procs' },
            el('thead', {}, el('tr', {}, el('th', {}, 'PID'), el('th', {}, 'Name'), el('th', {}, 'CPU %'), el('th', {}, 'Memory %'))),
            procs,
        ), el('div', { class: 'perf-sub' }, 'CPU is the average since each process started.')),
    );
    const root = el('div', { class: 'perf hidden' },
        el('div', { class: 'perf-head' }, title, info, closeBtn),
        error,
        body,
    );

    const history = { cpu: [], mem: [], rx: [], tx: [] };
    const push = (list, v) => {
        list.push(v);
        if (list.length > HISTORY) list.shift();
    };
    let timer = null;
    let busy = false;
    let gen = 0; // bumps on every stop, so a late answer from an earlier run is dropped

    function render(st) {
        if (!st.supported) {
            body.classList.add('hidden');
            error.classList.remove('hidden');
            error.textContent = `Performance numbers need a Linux server. This one reports ${st.os || 'an unknown system'}.`;
            return;
        }
        error.classList.add('hidden');
        body.classList.remove('hidden');
        info.textContent = `${st.host || ''} · ${st.os} · up ${formatUptime(st.uptime)} · ${st.cores} cores`;

        cpuCards.value.textContent = st.cpu < 0 ? '–' : `${st.cpu.toFixed(0)}%`;
        cpuCards.sub.textContent = `Load ${st.load.map((n) => n.toFixed(2)).join('  ')}`;
        if (st.cpu >= 0) push(history.cpu, st.cpu);
        drawSpark(cpuCards.spark, history.cpu, 100);

        const memPct = st.memTotal > 0 ? (st.memUsed * 100) / st.memTotal : 0;
        mem.value.textContent = `${memPct.toFixed(0)}%`;
        mem.sub.textContent = `${formatSize(st.memUsed)} of ${formatSize(st.memTotal)}`;
        mem.swap.textContent = st.swapTotal > 0 ? `Swap ${formatSize(st.swapUsed)} of ${formatSize(st.swapTotal)}` : 'No swap';
        setBar(mem.bar, memPct);
        push(history.mem, memPct);
        drawSpark(mem.spark, history.mem, 100);

        net.down.textContent = `↓ ${rate(st.netRx)}`;
        net.up.textContent = `↑ ${rate(st.netTx)}`;
        if (st.netRx >= 0) {
            push(history.rx, st.netRx);
            push(history.tx, st.netTx);
        }
        const peak = Math.max(1024, ...history.rx, ...history.tx);
        drawSpark(net.spark, history.rx.map((v, i) => v + history.tx[i]), peak * 2);

        disks.replaceChildren(...st.disks.map((d) => {
            const b = bar();
            setBar(b, d.percent);
            return el('div', { class: 'perf-disk' },
                el('span', { class: 'perf-disk-name', title: d.device }, d.mount),
                b.root,
                el('span', { class: 'perf-disk-size' }, `${formatSize(d.used)} of ${formatSize(d.total)}`),
            );
        }));
        if (st.disks.length === 0) disks.textContent = 'No disks reported.';

        procs.replaceChildren(...st.procs.map((p) => el('tr', {},
            el('td', {}, String(p.pid)), el('td', {}, p.name), el('td', {}, p.cpu.toFixed(1)), el('td', {}, p.mem.toFixed(1)),
        )));
    }

    async function poll() {
        if (busy || tab.state !== 'connected' || document.hidden) return;
        busy = true;
        const mine = gen;
        try {
            const st = await ServerStats(tab.connId);
            if (mine === gen) render(st);
        } catch (err) {
            if (mine === gen) {
                body.classList.add('hidden');
                error.classList.remove('hidden');
                error.textContent = `Could not read the server: ${errText(err)}`;
            }
        } finally {
            busy = false;
        }
    }

    return {
        root,
        start() {
            if (timer) return;
            history.cpu.length = history.mem.length = history.rx.length = history.tx.length = 0;
            poll();
            timer = setInterval(poll, INTERVAL);
        },
        stop() {
            clearInterval(timer);
            timer = null;
            gen++;
        },
    };
}

export function showPerf(tab, show) {
    if (show && tab.state !== 'connected') return;
    tab.perf.root.classList.toggle('hidden', !show);
    tab.perfBtn.classList.toggle('on', show);
    if (show) tab.perf.start();
    else {
        tab.perf.stop();
        tab.term.focus();
    }
}

export function togglePerf(tab) {
    showPerf(tab, tab.perf.root.classList.contains('hidden'));
}
