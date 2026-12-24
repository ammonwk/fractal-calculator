// Where the camera is. The centre is exact at every depth; the zoom is kept as its logarithm.
import { fromDecimal, fromNumber, shift, toDecimal } from './bigfixed.js';

export const TILE = 128;                    // samples along a tile's edge

/** x * 2^e2 as a BigInt at precision P, for fractional e2. */
export function scaled(x, e2, P) {
    const whole = Math.floor(e2);
    return fromNumber(x * 2 ** (e2 - whole), P, whole);
}

/** value of (v at precision P) * 2^e2 as a double; the result must be of ordinary size. */
export function toDouble(v, P, e2) {
    const whole = Math.floor(e2), drop = P - whole - 60;
    return (Number(shift(v, -drop)) / 2 ** 60) * 2 ** (e2 - whole);
}

export class View {
    constructor() {
        this.P = 128;
        this.x = 0n; this.y = 0n;
        this.zoom = 0;                      // log2 of the magnification; the view is 2 / magnification tall
        this.width = 1; this.height = 1;    // in device pixels
    }

    /** log2 of device pixels per unit of the plane */
    get density() { return this.zoom + Math.log2(this.height / 2); }

    get key() { return `${this.x},${this.y},${this.zoom},${this.width},${this.height}`; }

    copy() { return Object.assign(new View(), this); }

    fit() {
        const need = Math.ceil((Math.max(0, this.density) + 110) / 64) * 64;
        if (need > this.P || need < this.P - 256) {
            this.x = shift(this.x, need - this.P); this.y = shift(this.y, need - this.P);
            this.P = need;
        }
    }

    /** Move the picture by (dx, dy) device pixels, y down as on screen. */
    pan(dx, dy) {
        this.fit();
        this.x -= scaled(dx, -this.density, this.P);
        this.y += scaled(dy, -this.density, this.P);
    }

    /** Zoom by 2^amount keeping the point at (px, py), measured from the centre, y down, in place. */
    zoomAt(px, py, amount) {
        const before = this.density;
        this.zoom += amount;
        this.fit();
        this.x += scaled(px, -before, this.P) - scaled(px, -this.density, this.P);
        this.y -= scaled(py, -before, this.P) - scaled(py, -this.density, this.P);
    }

    set(x, y, zoom) {
        this.zoom = zoom;
        this.P = Math.ceil((Math.max(0, zoom + 12) + 128) / 64) * 64;
        this.x = typeof x === 'number' ? fromNumber(x, this.P) : fromDecimal(x, this.P);
        this.y = typeof y === 'number' ? fromNumber(y, this.P) : fromDecimal(y, this.P);
    }

    toStrings() {
        const digits = Math.ceil((Math.max(0, this.density) + 12) * Math.LOG10E * Math.LN2) + 1;
        return { x: toDecimal(this.x, this.P, digits), y: toDecimal(this.y, this.P, digits) };
    }

    /** Double-precision centre, for when that's enough. */
    toDoubles() { return [toDouble(this.x, this.P, 0), toDouble(this.y, this.P, 0)]; }
}

/**
 * One zoom level of the infinite sheet of tiles. Tile numbers would need hundreds of digits, so
 * they're stored relative to an origin near where the level was first visited.
 */
export class Level {
    constructor(L, view) {
        this.L = L;                         // sample spacing is 2^-L
        const at = (v) => shift(v, L - 7 - view.P);
        this.ox = at(view.x); this.oy = at(view.y);
        this.tiles = new Map();
        this.links = new WeakMap();
    }

    /** View centre in samples from this level's origin. */
    locate(view) {
        const from = (o, v) => toDouble(shift(v, 64) - shift(o * BigInt(TILE), view.P + 64 - this.L), view.P + 64, this.L);
        return [from(this.ox, view.x), from(this.oy, view.y)];
    }

    /** Offset of tile (0, 0) from a point (BigInt at precision P), in samples. */
    offsetFrom(x, y, P) {
        const from = (o, v) => toDouble(shift(o * BigInt(TILE), P + 64 - this.L) - shift(v, 64), P + 64, this.L);
        return [from(this.ox, x), from(this.oy, y)];
    }

    /** Which of this level's tiles contains `child`'s tile (x, y), and where inside it. */
    parentOf(child, x, y) {
        let link = this.links.get(child);
        if (!link) {
            const n = BigInt(child.L - this.L);
            this.links.set(child, link = { n: 2 ** (child.L - this.L), dx: Number(child.ox - (this.ox << n)), dy: Number(child.oy - (this.oy << n)) });
        }
        const px = Math.floor((x + link.dx) / link.n), py = Math.floor((y + link.dy) / link.n);
        return { x: px, y: py, n: link.n, fx: x + link.dx - px * link.n, fy: y + link.dy - py * link.n };
    }
}

export const tileKey = (x, y) => x * 67108864 + y;
