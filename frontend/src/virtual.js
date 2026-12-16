// A list that keeps only the rows on screen in the page. A folder with 100,000 files
// would otherwise be hundreds of thousands of DOM nodes.

export const ROW_HEIGHT = 24; // matches .tree-row in style.css
const OVERSCAN = 8; // rows built above and below the visible ones

// scroller is the element that scrolls; host holds the rows. build(item) returns a
// row 24 px high. Call set(items) when the list changes.
export function virtualList(scroller, host, build) {
    let items = [];
    let frame = 0;
    let first = -1;
    let last = -1;
    const top = document.createElement('div');
    const bottom = document.createElement('div');

    const draw = (force = false) => {
        frame = 0;
        const view = scroller.clientHeight || 600;
        const from = Math.max(0, Math.floor(scroller.scrollTop / ROW_HEIGHT) - OVERSCAN);
        const to = Math.min(items.length, Math.ceil((scroller.scrollTop + view) / ROW_HEIGHT) + OVERSCAN);
        if (!force && from === first && to === last) return;
        first = from;
        last = to;
        top.style.height = `${from * ROW_HEIGHT}px`;
        bottom.style.height = `${(items.length - to) * ROW_HEIGHT}px`;
        host.replaceChildren(top, ...items.slice(from, to).map(build), bottom);
    };
    const schedule = () => {
        if (!frame) frame = requestAnimationFrame(() => draw());
    };
    scroller.addEventListener('scroll', schedule, { passive: true });

    return {
        set(next) {
            items = next;
            draw(true);
        },
        // Redraws the rows on screen, for a change that does not alter the list.
        redraw: () => draw(true),
        // Takes every row out of the page, keeping the list.
        release() {
            first = last = -1;
            host.replaceChildren();
        },
        // Scrolls so row `index` is on screen.
        reveal(index) {
            const y = index * ROW_HEIGHT;
            if (y < scroller.scrollTop) scroller.scrollTop = y;
            else if (y + ROW_HEIGHT > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = y + ROW_HEIGHT - scroller.clientHeight;
        },
    };
}
