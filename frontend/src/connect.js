// Connecting tabs: logins, local shells, host keys and login questions.

import { Write, SaveSession, Duplicate, LoadOpenTabs, RememberSecret, StartLocalShell, StartLog, TakeNotices, SetJumpSecret, AnswerAuthPrompt, TrustChangedHostKey, Connect, StartShell, Disconnect, ConfirmHostKey } from '../wailsjs/go/main/App';
import { EventsOn } from '../wailsjs/runtime/runtime';
import { $, el, errText } from './util.js';
import { settings } from './state.js';
import { alertBox, confirmBox, promptSecret, showDialog } from './dialogs.js';
import { allSessions, refreshSessions, noteSessionUsed } from './sessions.js';
import { activate, activeTab, createTab, select, markClosed, setState, startSavingTabs } from './tabs.js';
import { pairTabs } from './split.js';
import { scheduleFollowSetup, writeOutput } from './follow.js';
import { showSftp } from './sftp.js';
import { openRdpSession } from './rdp.js';

// Session logs start before the shell, so the log has its first output too.
async function startTabLog(tab, id) {
    if (!settings.logSessions) return;
    try {
        const path = await StartLog(id, tab.label.textContent);
        tab.term.writeln(`\x1b[90mLogging to ${path}\x1b[0m`);
    } catch (err) {
        tab.term.writeln(`\x1b[33mCould not start the session log: ${errText(err)}\x1b[0m`);
    }
}

export async function openSession(session) {
    if (session.protocol === 'rdp') return openRdpSession(session);
    const tab = createTab(session);
    await connectTab(tab);
}

// Opens a connection. The secret comes from, in order: this tab's earlier login
// (so reconnect needs no typing), the keyring (empty secret = "use saved"), or a
// prompt. Returns the connection ID, or null when the user cancels.
async function connectWithPrompts(tab) {
    const s = tab.session;
    let secret = tab.secret ?? '';
    let prompted = null;
    let jumpPrompts = 0;
    for (let attempt = 0; ; attempt++) {
        try {
            const id = await Connect(s, secret);
            if (secret) tab.secret = secret;
            if (s.id) noteSessionUsed(s.id);
            if (prompted && s.id) await updateSavedSecret(s, prompted);
            return id;
        } catch (err) {
            const msg = errText(err);
            // A jump host asks for its own password, kept in memory by the backend.
            const jump = msg.match(/^jump host (password|passphrase) (required|wrong): (\S+)$/);
            if (jump) {
                if (++jumpPrompts > 3) throw err;
                attempt--;
                const [, kind, state, hop] = jump;
                if (state === 'wrong') tab.term.writeln(`\x1b[33mWrong ${kind} for jump host ${hop}.\x1b[0m`);
                const typed = await promptSecret(kind === 'passphrase' ? 'Jump host key passphrase' : 'Jump host password', hop, undefined);
                if (!typed) return null;
                await SetJumpSecret(hop, typed.value);
                continue;
            }
            const usesPassword = s.authType === 'password' || s.authType === 'auto';
            const wrongPassword = usesPassword && msg.includes('unable to authenticate');
            const wrongPassphrase = msg.includes('wrong passphrase');
            const needSecret = msg.includes('password required') || msg.includes('passphrase required') || wrongPassword || wrongPassphrase;
            if (!needSecret || attempt >= 3) throw err;
            if (wrongPassword && secret) tab.term.writeln('\x1b[33mWrong password.\x1b[0m');
            if (wrongPassphrase) tab.term.writeln('\x1b[33mWrong passphrase.\x1b[0m');
            tab.secret = null;
            const isKey = s.authType === 'key';
            // Unsaved (quick-connect) sessions have nowhere to store a secret: no checkbox.
            const rememberDefault = s.id ? Boolean(s.savePassword) : undefined;
            prompted = await promptSecret(isKey ? 'Key passphrase' : 'Password', isKey ? s.keyPath : `${s.user}@${s.host}`, rememberDefault);
            if (!prompted) return null;
            secret = prompted.value;
        }
    }
}

// Stores or drops the keyring entry after a login typed at the prompt.
export async function updateSavedSecret(session, { value, remember }) {
    try {
        if (remember) await RememberSecret(session.id, value);
        if (remember !== Boolean(session.savePassword)) {
            // SaveSession also deletes the keyring entry when savePassword is false.
            Object.assign(session, await SaveSession({ ...session, savePassword: remember }));
            refreshSessions();
        }
    } catch (err) {
        await alertBox('Could not save the password', `${errText(err)}\n\nOn Linux this needs a running keyring service such as GNOME Keyring or KWallet.`);
    }
}

// Opens a second tab on the same connection: no new login. A local shell gets a
// new local shell. With `split` the new tab opens side by side with the source.
export async function duplicateTab(source, { split = false } = {}) {
    const local = source.session.local;
    const tab = createTab(local ? { ...LOCAL_SESSION } : source.session);
    if (split) {
        pairTabs(source, tab);
        activate(tab);
    }
    if (local) return connectTab(tab);
    tab.secret = source.secret;
    await connectTab(tab, source.state === 'connected' ? source.connId : null);
}

// ---------- Local shell ----------

const LOCAL_SESSION = { id: '', name: 'Local shell', local: true, folder: '', user: '', host: '', port: 0 };

export function openLocalShell() {
    connectTab(createTab({ ...LOCAL_SESSION }));
}

$('#open-local').addEventListener('click', openLocalShell);

// Reopens the tabs that were open when the app last closed (Settings, Connections).
// The tabs open in their old order and connect at the same time; logins that need
// a password, a second factor or a host key confirmation ask one after another.
export async function restoreTabs() {
    try {
        if (!settings.restoreTabs) return;
        const saved = (await LoadOpenTabs().catch(() => null)) ?? [];
        let front = null;
        for (const entry of saved) {
            const session = entry.local ? { ...LOCAL_SESSION } : allSessions.find((s) => s.id === entry.sessionId);
            if (!session) continue; // deleted since
            if (session.protocol === 'rdp') {
                const desktop = openRdpSession(session);
                if (entry.label) desktop.label.textContent = entry.label;
                if (entry.active) front = desktop;
                continue;
            }
            const tab = createTab(session);
            if (entry.label) tab.label.textContent = entry.label;
            if (entry.active) front = tab;
            connectTab(tab).catch(() => {});
        }
        if (front) select(front);
    } finally {
        startSavingTabs();
    }
}

// Starts (or restarts, from a closed tab) a shell on this computer.
async function startLocalTab(tab) {
    setState(tab, 'connecting');
    const id = `local-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    tab.connId = id;
    tab.cwd = null;
    tab.followInjected = true; // no files panel to follow
    EventsOn(`term:data:${id}`, (b64) => writeOutput(tab, atob(b64)));
    EventsOn(`term:closed:${id}`, () => markClosed(tab, 'Shell exited.'));
    await startTabLog(tab, id);
    try {
        tab.fit.fit();
        await StartLocalShell(id, tab.term.cols, tab.term.rows);
    } catch (err) {
        tab.term.writeln(`\x1b[31m${errText(err)}\x1b[0m`);
        return markClosed(tab, 'Could not start the shell.');
    }
    setState(tab, 'connected');
    if (activeTab === tab) tab.term.focus();
}

export async function connectTab(tab, duplicateOf = null) {
    const s = tab.session;
    if (s.local) return startLocalTab(tab);
    setState(tab, 'connecting');
    const via = s.jumpHost && !duplicateOf ? ` via ${s.jumpHost}` : '';
    tab.term.writeln(`\x1b[90m${duplicateOf ? 'Opening a new shell on' : 'Connecting to'} ${s.user}@${s.host}:${s.port}${via}...\x1b[0m`);

    let id;
    try {
        id = duplicateOf ? await Duplicate(duplicateOf).catch(() => connectWithPrompts(tab)) : await connectWithPrompts(tab);
    } catch (err) {
        tab.term.writeln(`\x1b[31m${errText(err)}\x1b[0m`);
        if (errText(err).includes('unable to authenticate')) {
            tab.term.writeln('\x1b[33mAuthentication failed: wrong password, or the key is not in the server\'s ~/.ssh/authorized_keys.\x1b[0m');
        }
        markClosed(tab, 'Connection failed.', { reconnect: tab.reconnectAttempt > 0 && !errText(err).includes('HOST KEY CHANGED') });
        if (errText(err).includes('HOST KEY CHANGED') && await offerNewHostKey(errText(err))) connectTab(tab);
        return;
    }
    if (id === null) return markClosed(tab, 'Cancelled.');
    tab.reconnectAttempt = 0;
    if (tab.state === 'disposed') {
        Disconnect(id);
        return;
    }

    if (!duplicateOf) {
        for (const line of (await TakeNotices(id).catch(() => null)) ?? []) {
            tab.term.writeln(line.startsWith('!') ? `\x1b[33m${line.slice(2)}\x1b[0m` : `\x1b[90m${line}\x1b[0m`);
        }
    }
    tab.connId = id;
    tab.cwd = null;
    tab.followInjected = false;
    EventsOn(`term:data:${id}`, (b64) => {
        writeOutput(tab, atob(b64));
        scheduleFollowSetup(tab);
    });
    EventsOn(`term:closed:${id}`, (reason) => markClosed(tab, reason === 'lost' ? 'Connection lost.' : 'Connection closed.', { reconnect: reason === 'lost' }));
    await startTabLog(tab, id);

    try {
        tab.fit.fit();
        await StartShell(id, tab.term.cols, tab.term.rows);
    } catch (err) {
        tab.term.writeln(`\x1b[31m${errText(err)}\x1b[0m`);
        Disconnect(id);
        return markClosed(tab, 'Could not start shell.');
    }
    setState(tab, 'connected');
    if (s.startCommand && !duplicateOf) Write(id, `${s.startCommand}\r`).catch(() => {});
    scheduleFollowSetup(tab);
    tab.sftp.reset();
    if (settings.filesOnConnect) showSftp(tab, true);
    if (activeTab === tab) tab.term.focus();
}

// ---------- Host key confirmation ----------

EventsOn('hostkey:confirm', async (req) => {
    const ok = await confirmBox(
        'Unknown host',
        `The authenticity of host ${req.host} can't be established.\n\n` +
        `${req.keyType} key fingerprint:\n${req.fingerprint}\n\n` +
        'Trust this host and remember its key?',
        { okLabel: 'Trust' },
    );
    ConfirmHostKey(req.id, ok);
});

// A refused changed host key can be replaced, after a clear warning: it is
// expected after a server reinstall, and a sign of an attack otherwise.
export async function offerNewHostKey(msg) {
    const m = msg.match(/HOST KEY CHANGED for (\S+) \(was (\S+), now (\S+)\)/);
    if (!m) return false;
    const [, host, was, now] = m;
    const ok = await confirmBox(
        'Host key changed',
        `The key of ${host} is not the one Gophershell knows.\n\n` +
        `Known key:\n${was}\n\nNew key:\n${now}\n\n` +
        'This happens when the server was reinstalled or its keys were regenerated. It can also mean someone ' +
        'is intercepting the connection. Only trust the new key if you know why it changed, ideally after ' +
        'comparing the fingerprint with the server\'s administrator.',
        { okLabel: 'Trust new key', risky: true },
    );
    if (!ok) return false;
    try {
        await TrustChangedHostKey(host);
        return true;
    } catch (err) {
        await alertBox('Could not save the new key', errText(err));
        return false;
    }
}

// ---------- Login questions ----------

// The server asks questions during login (keyboard-interactive): one-time codes,
// second factors, or a password it asks for itself. One field per question;
// hidden ones are password fields.
EventsOn('auth:prompt', async (req) => {
    const box = $('#auth-questions');
    const { action, data } = await showDialog($('#auth-dialog'), {
        setup: () => {
            $('#auth-host').textContent = req.host;
            $('#auth-instruction').textContent = req.instruction ?? '';
            $('#auth-instruction').classList.toggle('hidden', !req.instruction);
            box.replaceChildren(...req.questions.map((q, i) => el('label', {},
                q.trim(),
                el('input', { type: req.echos[i] ? 'text' : 'password', autocomplete: 'off', spellcheck: 'false' }),
            )));
            requestAnimationFrame(() => box.querySelector('input')?.focus());
        },
        collect: () => {
            const answers = [...box.querySelectorAll('input')].map((input) => input.value);
            box.replaceChildren(); // do not keep answers in the page
            return answers;
        },
    });
    AnswerAuthPrompt(req.id, action === 'ok' ? data : [], action === 'ok');
});
