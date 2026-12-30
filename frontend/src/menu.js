// Context menus.

import { $, el } from './util.js';

// showMenu(x, y, items): items are { label, action, hint?, danger?, disabled?, items? }
// or '-' for a separator. An item with `items` opens a submenu on hover.

let openMenu = null;

let returnFocus = null;

function closeMenu() {
    if (!openMenu) return;
    const hadFocus = openMenu.contains(document.activeElement);
    openMenu.remove();
    openMenu = null;
    if (hadFocus) returnFocus?.focus();
}

// Arrows move, Enter or Right chooses, Left leaves a submenu.
function menuKeys(e) {
    const menu = e.target.closest('.menu');
    if (!menu || !e.target.classList.contains('menu-item')) return;
    const items = [...menu.children].filter((n) => n.classList.contains('menu-item') && !n.classList.contains('disabled'));
    const at = items.indexOf(e.target);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    } else if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') {
        if (e.target.querySelector(':scope > .menu-arrow')) {
            e.target.dispatchEvent(new Event('mouseenter'));
            e.target.querySelector('.menu .menu-item:not(.disabled)')?.focus();
        } else if (e.key !== 'ArrowRight') {
            e.target.click();
        }
    } else if (e.key === 'ArrowLeft' && menu.classList.contains('submenu')) {
        const parent = menu.parentElement;
        menu.remove();
        parent.focus();
    } else {
        return;
    }
    e.preventDefault();
    e.stopPropagation();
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
            tabindex: '-1',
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
    returnFocus = document.activeElement;
    const menu = buildMenu(items);
    menu.addEventListener('keydown', menuKeys);
    document.body.append(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(x, window.innerWidth - rect.width - 4)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - rect.height - 4)}px`;
    openMenu = menu;
    menu.querySelector('.menu-item:not(.disabled)')?.focus({ preventScroll: true });
}

// Opens a menu at the mouse for a contextmenu event, or under a button.
export function menuFromEvent(e, items) {
    e.preventDefault();
    e.stopPropagation();
    // A menu key has no pointer position, so the menu opens under the element.
    if (e.type === 'contextmenu' && (e.clientX || e.clientY)) showMenu(e.clientX, e.clientY, items);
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
