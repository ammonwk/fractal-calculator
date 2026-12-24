// Which part of the picture isn't behind a panel, and how the camera makes use of it.

// What the whole fractal takes up: centre, then half its width and height with some air around it
const WHOLE = [-0.7, 0, 1.42, 1.3], WHOLE_JULIA = [0, 0, 1.95, 1.3];
const EASE = 220;                // ms

const EDGES = {
    left: (sides, p) => { sides.left = Math.max(sides.left, p.offsetLeft + p.offsetWidth); },
    right: (sides, p) => { sides.right = Math.min(sides.right, p.offsetLeft); },
    bottom: (sides, p) => { sides.bottom = Math.min(sides.bottom, p.offsetTop); },
};

/**
 * Measures the part of the canvas in plain sight, in canvas pixels from its middle: {x, y} is the
 * centre, {w, h} half the size. Panels say which edge they cover with data-covers. Offsets are used
 * rather than bounding boxes so that a panel still sliding in counts as being there.
 */
export function plainSight(canvas) {
    const width = canvas.clientWidth || 1, height = canvas.clientHeight || 1, k = canvas.width / width;
    const sides = { left: 0, right: width, top: 0, bottom: height };
    document.querySelectorAll('[data-covers]').forEach((panel) => EDGES[panel.dataset.covers]?.(sides, panel));
    const { left, right, top, bottom } = sides;
    return { x: ((left + right - width) / 2) * k, y: ((top + bottom - height) / 2) * k, w: (Math.max(80, right - left) / 2) * k, h: (Math.max(80, bottom - top) / 2) * k };
}

/** The same, but gliding from one answer to the next as panels come and go. For steering by. */
export function easedSight(canvas) {
    let goal = null, shown = null, checked = -Infinity, last = 0;
    return () => {
        const now = performance.now();
        if (now - checked > 200) { checked = now; goal = plainSight(canvas); }
        const k = 1 - Math.exp(-(now - last) / EASE);
        shown = shown ? Object.fromEntries(Object.entries(goal).map(([side, v]) => [side, shown[side] + (v - shown[side]) * k])) : goal;
        last = now;
        return shown;
    };
}

/** The view that fits the whole fractal into plain sight, whatever the shape of the screen. */
export function wholeView(canvas, julia = false) {
    const { x, y, w, h } = plainSight(canvas), [cx, cy, across, up] = julia ? WHOLE_JULIA : WHOLE;
    const density = Math.min(w / across, h / up);           // pixels per unit
    return { x: cx - x / density, y: cy + y / density, zoom: Math.log2(density / (canvas.height / 2)) };
}
