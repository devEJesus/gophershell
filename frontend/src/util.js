// Small helpers shared by every module: DOM building, paths, sizes and icons.

export const $ = (sel) => document.querySelector(sel);

export function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (key === 'class') node.className = value;
        else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
}

export function binToBytes(bin) {
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
}

export function errText(err) {
    return String(err?.message ?? err);
}

// Quotes a path for a POSIX shell: 'it'\''s' style.
export function shellQuote(text) {
    return `'${text.replaceAll("'", "'\\''")}'`;
}

export function joinPath(dir, name) {
    return dir.endsWith('/') ? dir + name : `${dir}/${name}`;
}

export function parentPath(dir) {
    const trimmed = dir.replace(/\/+$/, '');
    const idx = trimmed.lastIndexOf('/');
    return idx <= 0 ? '/' : trimmed.slice(0, idx);
}

export function formatSize(bytes) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (bytes >= 1024 && i < units.length - 1) {
        bytes /= 1024;
        i++;
    }
    return `${i === 0 ? bytes : bytes.toFixed(1)} ${units[i]}`;
}

const icons = {
    folder: '<svg viewBox="0 0 16 16"><path d="M1.5 3h4.2l1.5 1.5h7.3v8.5h-13z" fill="currentColor"/></svg>',
    folderOpen: '<svg viewBox="0 0 16 16"><path d="M1.5 3h4.2l1.5 1.5h6.3V6H4L1.5 13z" fill="currentColor" opacity=".55"/><path d="M4 6.5h11l-2.5 6.5h-11z" fill="currentColor"/></svg>',
    file: '<svg viewBox="0 0 16 16"><path d="M3.5 1.5h6l3 3v10h-9z M9.5 1.5v3h3" fill="none" stroke="currentColor"/></svg>',
    server: '<svg viewBox="0 0 16 16"><rect x="2" y="2.5" width="12" height="4.5" rx="1" fill="none" stroke="currentColor"/><rect x="2" y="9" width="12" height="4.5" rx="1" fill="none" stroke="currentColor"/><circle cx="4.5" cy="4.75" r=".8" fill="currentColor"/><circle cx="4.5" cy="11.25" r=".8" fill="currentColor"/></svg>',
    refresh: '<svg viewBox="0 0 16 16"><path d="M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    upload: '<svg viewBox="0 0 16 16"><path d="M8 11V2.5M4.5 6 8 2.5 11.5 6M2.5 13.5h11" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    newFolder: '<svg viewBox="0 0 16 16"><path d="M1.5 3h4.2l1.5 1.5h7.3v8.5h-13z M8 7v4M6 9h4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
    close: '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
    uploadFolder: '<svg viewBox="0 0 16 16"><path d="M1.5 3h4.2l1.5 1.5h7.3v8.5h-13z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M8 11.5V7M6 9l2-2 2 2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    local: '<svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="8" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.5 13.5h5M8 11v2.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
    up: '<svg viewBox="0 0 16 16"><path d="M8 13V3M4 7l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

export function icon(name) {
    const span = el('span', { class: `tree-icon ${name}` });
    span.innerHTML = icons[name];
    return span;
}
