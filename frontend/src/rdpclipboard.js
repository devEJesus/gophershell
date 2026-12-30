// The clipboard for remote desktops. The RDP client uses the browser's clipboard
// API, which the app's webviews either do not offer or guard with a prompt on
// every read, so it is pointed at the app's own clipboard. Text only.

import { ClipboardGetText, ClipboardSetText } from '../wailsjs/runtime/runtime';

const READ_EVERY_MS = 500; // the client asks ten times a second

let installed = false;
let shared = () => false; // whether the desktop on screen may use the clipboard
let text = '';
let readAt = 0;

async function current() {
    if (!shared()) return '';
    if (Date.now() - readAt >= READ_EVERY_MS) {
        readAt = Date.now();
        text = (await ClipboardGetText().catch(() => '')) || '';
    }
    return text;
}

function set(value) {
    // A desktop that is not on screen must not replace what is on the clipboard.
    if (!shared()) return Promise.resolve(false);
    text = value;
    readAt = Date.now();
    return ClipboardSetText(value);
}

export function installClipboard(isShared) {
    shared = isShared;
    if (installed) return;
    installed = true;
    const clipboard = {
        async read() {
            const value = await current();
            if (!value) return [];
            return [{ types: ['text/plain'], getType: async () => new Blob([value], { type: 'text/plain' }) }];
        },
        async write(items) {
            const item = items.find((i) => i.types.includes('text/plain'));
            if (item) await set(await (await item.getType('text/plain')).text());
        },
        readText: current,
        writeText: set,
    };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, get: () => clipboard });
    // The client asks for permission to read before it syncs on its own.
    const query = navigator.permissions?.query.bind(navigator.permissions);
    const permissions = {
        query: (what) => (what.name === 'clipboard-read'
            ? Promise.resolve({ state: 'granted', addEventListener() {}, removeEventListener() {} })
            : query(what)),
    };
    Object.defineProperty(navigator, 'permissions', { configurable: true, get: () => permissions });
}
