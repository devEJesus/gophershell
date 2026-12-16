// Follow terminal folder: OSC 7 from the shell moves the files panel.

import { Write, AckOutput } from '../wailsjs/go/main/App';
import { binToBytes } from './util.js';
import { settings } from './state.js';

// One line that makes bash and zsh report their folder with OSC 7 before every prompt.
// It is typed into the shell once per connection. The leading space keeps it out of
// history (HISTCONTROL=ignorespace); "if [ -n" and ": gtend" let writeOutput hide its echo.
const FOLLOW_SETUP = ' if [ -n "$ZSH_VERSION" ]; then _gt7(){ printf \'\\e]7;%s\\a\' "$PWD"; }; ' +
    'precmd_functions+=(_gt7); else PROMPT_COMMAND=\'printf "\\e]7;%s\\a" "$PWD";\'"$PROMPT_COMMAND"; fi; : gtend\r';
const FOLLOW_ECHO_START = 'if [ -n "$ZSH_VERSION" ]';
const FOLLOW_ECHO_END = ': gtend';

export function parseOsc7(data) {
    if (!data.startsWith('file://')) return data.startsWith('/') ? data : null;
    const rest = data.slice('file://'.length);
    const slash = rest.indexOf('/');
    if (slash < 0) return null;
    try {
        return decodeURIComponent(rest.slice(slash));
    } catch {
        return rest.slice(slash);
    }
}

// Sends the setup once the login output has been quiet for 500ms, so it lands at the
// first prompt. Only at the start of a connection: later a full-screen program
// (vim, top) could be running and would receive the text instead of the shell.
export function scheduleFollowSetup(tab) {
    if (!settings.followTerminal || tab.followInjected || tab.state !== 'connected') return;
    clearTimeout(tab.followIdle);
    tab.followIdle = setTimeout(() => {
        if (tab.followInjected || tab.state !== 'connected' || tab.cwd) {
            tab.followInjected = true; // the shell already reports OSC 7 itself
            return;
        }
        tab.followInjected = true;
        tab.followFilter = { buf: '', timer: setTimeout(() => flushFollowFilter(tab), 2000) };
        Write(tab.connId, FOLLOW_SETUP).catch(() => flushFollowFilter(tab));
    }, 500);
}

// Writes shell output (a binary string) to the terminal. While the setup line is in
// flight, output is held back until its echo can be cut out; after 2s it is shown as is.
//
// Every chunk is acknowledged to the backend once xterm.js has parsed it, which
// keeps a flood (cat of a big file) from piling up (see AckOutput in ssh.go).
export function writeOutput(tab, bin) {
    const filter = tab.followFilter;
    const id = tab.connId;
    if (!filter) {
        tab.term.write(binToBytes(bin), () => AckOutput(id, bin.length).catch(() => {}));
        return;
    }
    // Held back for a moment: nothing to wait for, so credit it at once.
    AckOutput(id, bin.length).catch(() => {});
    filter.buf += bin;
    const start = filter.buf.indexOf(FOLLOW_ECHO_START);
    const end = start >= 0 ? filter.buf.indexOf(FOLLOW_ECHO_END, start) : -1;
    const lineEnd = end >= 0 ? filter.buf.indexOf('\n', end) : -1;
    if (lineEnd < 0) return;

    // Drop the whole echoed line, including the prompt in front of it.
    const lineStart = filter.buf.lastIndexOf('\n', start) + 1;
    const before = lineStart > 0 ? filter.buf.slice(0, lineStart) : '\r\x1b[2K'; // prompt already on screen
    flushFollowFilter(tab, before + filter.buf.slice(lineEnd + 1));
}

function flushFollowFilter(tab, out) {
    const filter = tab.followFilter;
    if (!filter) return;
    clearTimeout(filter.timer);
    tab.followFilter = null;
    const text = out ?? filter.buf;
    if (text) tab.term.write(binToBytes(text));
}
