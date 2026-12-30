// Uploading files dropped on a files panel.

import { SftpRemove, UploadChunk, FinishUpload, SftpMkdirAll } from '../wailsjs/go/main/App';
import { OnFileDrop, CanResolveFilePaths } from '../wailsjs/runtime/runtime';
import { $, errText, joinPath } from './util.js';
import { tabs } from './state.js';

// Files dropped on a files panel are uploaded into the folder under the pointer.
// Three ways in, depending on the webview:
//  1. Windows (WebView2): Wails resolves real paths and calls OnFileDrop.
//  2. A text/uri-list with file:// URIs: real paths, handled in our drop listener.
//  3. Otherwise (WebKitGTK, whose native drop Wails cannot always read): the page
//     reads the files' contents and uploads them in chunks (uploadFromPage).

function tabForPanel(target) {
    const panelEl = target?.closest?.('.sftp');
    const tab = [...tabs].find((t) => t.sftp.root === panelEl);
    return tab && tab.state === 'connected' ? tab : null;
}

let lastPageDrop = 0;

OnFileDrop((x, y, paths) => {
    if (Date.now() - lastPageDrop < 2000) return; // already handled by the page listener
    const target = document.elementFromPoint(x, y);
    const tab = tabForPanel(target);
    if (tab && paths?.length) tab.sftp.uploadPaths(tab.sftp.dropDir(target), paths);
}, true);

const isFileDrag = (e) => [...(e.dataTransfer?.types ?? [])].some((t) => t === 'Files' || t === 'text/uri-list');

// Never let the webview open a dropped file as a page.
window.addEventListener('dragover', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = tabForPanel(e.target) ? 'copy' : 'none';
}, true);

window.addEventListener('drop', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    if (CanResolveFilePaths()) return; // Windows: Wails resolves the paths (way 1)

    const tab = tabForPanel(e.target);
    if (!tab) return;
    lastPageDrop = Date.now();
    const dir = tab.sftp.dropDir(e.target);

    const paths = (e.dataTransfer.getData('text/uri-list') || '')
        .split(/\r?\n/)
        .filter((line) => line.startsWith('file://'))
        .map(fileUriToPath)
        .filter(Boolean);
    if (paths.length) {
        tab.sftp.uploadPaths(dir, paths);
        return;
    }
    // Entries must be taken now: the DataTransfer is emptied after this handler returns.
    const entries = [...(e.dataTransfer.items ?? [])].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
    const files = entries.length ? entries : [...e.dataTransfer.files];
    if (files.length) tab.sftp.uploadDropped(dir, files);
}, true);

function fileUriToPath(uri) {
    try {
        const url = new URL(uri);
        const p = decodeURIComponent(url.pathname);
        return /^\/[A-Za-z]:\//.test(p) ? p.slice(1).replaceAll('/', '\\') : p; // file:///C:/x -> C:\x
    } catch {
        return null;
    }
}

// Lists the files under dropped FileSystemEntry objects (or plain File objects)
// as { file, rel } plus the folders to create, with "/"-separated relative paths.
async function collectDropped(items) {
    const files = [];
    const dirs = [];
    const fileOf = (entry) => new Promise((resolve, reject) => entry.file(resolve, reject));
    const readAll = async (reader) => {
        const out = [];
        for (;;) {
            const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
            if (!batch.length) return out;
            out.push(...batch);
        }
    };
    const walk = async (entry, rel) => {
        if (entry.isDirectory) {
            dirs.push(rel);
            for (const child of await readAll(entry.createReader())) await walk(child, `${rel}/${child.name}`);
        } else if (entry.isFile) {
            files.push({ file: await fileOf(entry), rel });
        }
    };
    for (const item of items) {
        if (item instanceof File) files.push({ file: item, rel: item.name });
        else await walk(item, item.name);
    }
    return { files, dirs };
}

function bufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
}

// Uploads from the page are reported through the same transfer rows as backend ones.
export const pageTransfers = new Map(); // id -> { cancelled }
const UPLOAD_CHUNK = 1 << 20;

export async function uploadFromPage(tab, dir, items) {
    const connId = tab.connId;
    const id = `page-${Date.now()}`;
    const state = { cancelled: false };
    pageTransfers.set(id, state);
    const info = {
        id, connId, kind: 'upload', dest: dir, total: -1, done: 0, files: 0, state: 'running', error: '',
        name: items.length > 1 ? `${items[0].name} and ${items.length - 1} more` : items[0].name,
    };
    const report = () => tab.sftp.onTransfer({ ...info });
    report();

    let current = null;
    try {
        const { files, dirs } = await collectDropped(items);
        info.total = files.reduce((sum, f) => sum + f.file.size, 0);
        info.files = files.length;
        report();
        for (const rel of dirs) await SftpMkdirAll(connId, joinPath(dir, rel));

        let lastReport = 0;
        for (const { file, rel } of files) {
            // Written under another name: the old file stays until this one is complete.
            const target = joinPath(dir, rel);
            current = `${target}.${id}.gophershell-part`;
            let offset = 0;
            do {
                if (state.cancelled) throw new Error('cancelled');
                const chunk = await file.slice(offset, offset + UPLOAD_CHUNK).arrayBuffer();
                await UploadChunk(connId, current, offset, bufferToBase64(chunk));
                offset += chunk.byteLength;
                info.done += chunk.byteLength;
                if (performance.now() - lastReport > 150) {
                    lastReport = performance.now();
                    report();
                }
            } while (offset < file.size);
            await FinishUpload(connId, current, target);
            current = null;
        }
        info.state = 'done';
    } catch (err) {
        info.state = state.cancelled ? 'cancelled' : 'error';
        info.error = errText(err);
        if (current) SftpRemove(connId, current, false).catch(() => {}); // drop the partial file
    } finally {
        pageTransfers.delete(id);
        report();
    }
}
