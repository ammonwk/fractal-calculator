// The infinite sheet of tiles: which there are, and the finished ones' place in GPU memory.
import { framebuffer, texture } from './gl.js';
import { Level, TILE } from './view.js';

export const STORED = TILE + 2; // a tile in the cache carries a 1-sample border for filtering
const SHEET = 2048; // width of a layer of the cache

/** One square of samples, 2^-L apart. */
class Tile {
    constructor(level, x, y) {
        Object.assign(this, { level, x, y });
        this.slot = -1; // where its samples are kept, once there are any
        this.birth = 0; // when that was, for fading in
        this.stale = false; // whether it has to be coloured again
        this.seen = 0; // the frame it was last on screen
        this.keep = false; // part of the sparse trail of coarse tiles that zooming out will want

        this.wanted = 0; // the frame it was last asked for
        this.priority = 0; // lowest first
        this.skip = false; // nothing here that rougher tiles don't show
        this.block = null; // where it's being worked on
        this.goal = 0; // iterations it may take this time
        this.cap = 0; // and took last time

        // what surveys have found
        this.unfinished = false; // some samples were still undecided at `cap`
        this.mean = undefined; // iterations its decided samples took on average
        this.common = undefined; // the same, or what's usual around here if hardly any are decided
        this.hard = undefined; // share of undecided samples
        this.gap = undefined; // the same, unless they're most likely inside the set
        this.late = undefined; // share that escaped only just before the limit
        this.solid = false; // whether part of it is inside the set
        this.smooth = null; // {parts, map}: which of its parts x parts pieces hold no detail
        this.asking = false; // whether that question is out
        this.hint = null; // see Survey.hint
        this.hintAge = -1;
    }
}

export class Tiles {
    constructor(gl, view, small) {
        this.view = view;
        this.frame = 0; // counts frames, to tell when tiles were last wanted
        this.shown = 0; // the last one that put the picture together
        this.levels = new Map();
        this.sorted = null; // levels, finest first
        this.all = new Set();

        this.sheet = SHEET;
        this.perRow = Math.floor(SHEET / STORED);
        const layers = small ? 3 : 5;
        this.values = texture(gl, 'rg32ui', SHEET, SHEET, { layers }); // raw samples
        this.colors = texture(gl, 'rgb10', SHEET, SHEET, { layers, linear: true }); // the same tiles, coloured
        const eachLayer = (tex) => Array.from({ length: layers }, (_, layer) => framebuffer(gl, [{ tex, layer }]));
        this.valueFbo = eachLayer(this.values);
        this.colorFbo = eachLayer(this.colors);
        this.capacity = layers * this.perRow ** 2;
        this.free = Array.from({ length: this.capacity }, (_, i) => this.capacity - 1 - i);
    }

    // ---- finding them ----

    level(L) {
        let level = this.levels.get(L);
        // too far from where it began to count from there
        if (level?.locate(this.view).some((v) => Math.abs(v) > 2 ** 31)) {
            level.tiles.forEach((t) => this.drop(t));
            level = null;
        }
        if (!level) {
            level = new Level(L, this.view);
            this.levels.set(L, level);
            this.sorted = null;
        }
        return level;
    }

    /** All levels, finest first. */
    byDetail() {
        return (this.sorted ??= [...this.levels.values()].sort((a, b) => b.L - a.L));
    }

    /** Whether a level is close enough to the view's scale to list the tiles covering it. */
    near(level) {
        return level.L - this.view.density < 6;
    }

    /**
     * Tile coordinates covering the view at a level, grown by `margin` tiles, with the view's centre
     * (cx, cy) in samples and r, the number of samples per pixel.
     */
    range(level, margin = 0) {
        const { view } = this;
        if (!this.near(level)) throw new Error(`level ${level.L} is far too fine for a view at ${view.density}`);
        const [cx, cy] = level.locate(view);
        const r = 2 ** (level.L - view.density);
        const hw = (view.width / 2) * r;
        const hh = (view.height / 2) * r;
        return {
            cx,
            cy,
            r,
            x0: Math.floor((cx - hw) / TILE) - margin,
            x1: Math.floor((cx + hw) / TILE) + margin,
            y0: Math.floor((cy - hh) / TILE) - margin,
            y1: Math.floor((cy + hh) / TILE) + margin,
        };
    }

    /** The tile at (x, y) of a level, made if there isn't one yet. */
    at(level, x, y) {
        let t = level.get(x, y);
        if (!t) {
            t = new Tile(level, x, y);
            level.add(t);
            this.all.add(t);
        }
        return t;
    }

    // ---- keeping them ----

    slotOf(t) {
        const perLayer = this.perRow ** 2;
        const i = t.slot % perLayer;
        return {
            layer: Math.floor(t.slot / perLayer),
            x: (i % this.perRow) * STORED,
            y: Math.floor(i / this.perRow) * STORED,
        };
    }

    /** Finds a tile a place in the cache. Returns whether it has one. */
    store(t, now) {
        if (t.slot >= 0) return true;
        if (!this.free.length) this.evict();
        if (!this.free.length) return false;
        t.slot = this.free.pop();
        t.birth = now;
        t.seen = this.frame;
        return true;
    }

    evict() {
        const idle = [...this.all].filter(
            (t) => t.slot >= 0 && !t.block && t.seen < Math.min(this.frame - 1, this.shown),
        );
        const byAge = (a, b) => a.seen - b.seen;
        const trail = new Set(
            idle
                .filter((t) => t.keep)
                .sort(byAge)
                .slice(-(this.capacity >> 2)),
        );
        idle.filter((t) => !trail.has(t))
            .sort(byAge)
            .slice(0, 64)
            .forEach((t) => this.drop(t));
        for (const [L, level] of this.levels) {
            if (level.tiles.size || Math.abs(L - this.view.density) <= 9) continue;
            this.levels.delete(L);
            this.sorted = null;
        }
    }

    drop(t) {
        t.block?.release();
        if (t.slot >= 0) this.free.push(t.slot);
        t.slot = -1;
        t.level.remove(t);
        this.all.delete(t);
    }

    /** Forgets what was asked for but never made. */
    tidy() {
        for (const t of this.all) if (t.slot < 0 && !t.block && t.wanted < this.frame - 60) this.drop(t);
    }

    clear() {
        this.all.forEach((t) => this.drop(t));
        this.levels.clear();
        this.sorted = null;
    }
}
