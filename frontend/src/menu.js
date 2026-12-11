// Context menus.

import { $, el } from './util.js';

// showMenu(x, y, items): items are { label, action, hint?, danger?, disabled?, items? }
// or '-' for a separator. An item with `items` opens a submenu on hover.

let openMenu = null;

function closeMenu() {
    openMenu?.remove();
    openMenu = null;
}

function buildMenu(items) {
    const menu = el('div', { class: 'menu', role: 'menu' });
    for (const item of items) {
        if (item === '-') {
            menu.append(el('div', { class: 'menu-sep' }));
            continue;
        }
        const row = el('div', {
            class: `menu-item${item.danger ? ' danger' : ''}${item.disabled ? ' disabled' : ''}`,
            role: 'menuitem',
        },
            el('span', { class: 'menu-label' }, item.label),
            item.hint ? el('span', { class: 'menu-hint' }, item.hint) : '',
            item.items ? el('span', { class: 'menu-arrow' }, '›') : '',
        );
        if (item.items) {
            row.addEventListener('mouseenter', () => {
                if (row.querySelector(':scope > .menu')) return;
                const sub = buildMenu(item.items);
                sub.classList.add('submenu');
                row.append(sub);
                if (sub.getBoundingClientRect().right > window.innerWidth) sub.classList.add('left');
            });
            row.addEventListener('mouseleave', () => row.querySelector(':scope > .menu')?.remove());
        } else if (!item.disabled) {
            row.addEventListener('click', (e) => {
                e.stopPropagation();
                closeMenu();
                item.action();
            });
        }
        menu.append(row);
    }
    return menu;
}

function showMenu(x, y, items) {
    closeMenu();
    const menu = buildMenu(items);
    document.body.append(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(x, window.innerWidth - rect.width - 4)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - rect.height - 4)}px`;
    openMenu = menu;
}

// Opens a menu at the mouse for a contextmenu event, or under a button.
export function menuFromEvent(e, items) {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'contextmenu') showMenu(e.clientX, e.clientY, items);
    else {
        const r = e.currentTarget.getBoundingClientRect();
        showMenu(r.left, r.bottom + 2, items);
    }
}

document.addEventListener('mousedown', (e) => {
    if (openMenu && !openMenu.contains(e.target)) closeMenu();
}, true);
document.addEventListener('keydown', (e) => e.key === 'Escape' && closeMenu());
window.addEventListener('blur', closeMenu);
window.addEventListener('resize', closeMenu);
