// What is known about the tiles: how many iterations their samples take, how much is still undecided,
// where there's detail. Finished tiles are asked, and the answers used to guess about finer ones.
import { Program, drawInto, drawQuad, framebuffer, texture } from './gl.js';
import { PROBE_FRAGMENT, STATS_BITS, STATS_FRAGMENT, answers, ask, unpackStats } from './probes.js';
import { QUAD_VERTEX } from './shaders.js';
import { TILE } from './view.js';

const BATCH = 32; // tiles asked about their statistics at once
const MOST = 64; // room for in STATS_FRAGMENT
const OUTLASTED = 8; // times as many iterations as usual that make up for not knowing

export class Survey {
    constructor(gl, tiles, detail) {
        this.gl = gl;
        this.tiles = tiles;
        this.detail = detail; // a DetailProbe
        this.stats = new Program(gl, QUAD_VERTEX, STATS_FRAGMENT);
        this.probe = new Program(gl, QUAD_VERTEX, PROBE_FRAGMENT);
        this.table = texture(gl, 'rgba32ui', MOST, 1);
        this.tableFbo = framebuffer(gl, [{ tex: this.table }]);
        this.waiting = []; // finished tiles to be asked for their statistics
        this.asked = []; // {tiles, queries} on their way
        this.details = []; // {tile, parts, queries} on their way
        this.age = 0; // the frame statistics last came in
    }

    get busy() {
        return this.asked.length > 0;
    }

    /** Takes in what has come back, and asks on. Returns whether there are new statistics. */
    collect() {
        this.readDetail();
        const news = this.readStats();
        this.askStats();
        return news;
    }

    // ---- statistics ----

    readStats() {
        let news = false;
        while (this.asked.length) {
            const { tiles, queries } = this.asked[0];
            const bits = answers(this.gl, queries);
            if (!bits) break;
            this.asked.shift();
            this.age = this.tiles.frame;
            news = true;
            tiles.forEach((t, i) => {
                const { mean, open, late, solid } = unpackStats(bits.slice(i * STATS_BITS, (i + 1) * STATS_BITS));
                const hint = this.hint(t);
                Object.assign(t, { mean, late, solid, hard: open });
                t.common = open < 0.9 ? mean : (hint?.common ?? Infinity);
                if (open > 0 || t.unfinished) t.stale = true; // what its undecided samples look like may change
                t.unfinished = open > 0;
                // Undecided samples in or beside solid black are nearly always more of it, and so are those that
                // have outlasted all others many times over. Elsewhere they're a gap.
                t.gap = solid || hint?.solid || t.cap > OUTLASTED * t.common ? 0 : open;
            });
        }
        return news;
    }

    askStats() {
        const { gl, tiles, stats, probe } = this;
        if (this.asked.length > 2 || !stats.ready() || !probe.ready()) return;
        const batch = this.waiting.splice(0, BATCH).filter((t) => t.slot >= 0);
        if (!batch.length) return;
        const at = new Int32Array(4 * MOST);
        batch.forEach((t, i) => {
            const s = tiles.slotOf(t);
            at.set([s.x + 1, s.y + 1, s.layer, t.cap], 4 * i);
        });
        drawInto(gl, this.tableFbo, MOST, 1);
        stats.use({ u_values: tiles.values, u_at: at, u_rect: [-1, -1, (2 * batch.length) / MOST, 2] });
        drawQuad(gl);
        drawInto(gl, this.detail.fbo, 1, 1);
        probe.use({ u_stats: this.table, u_rect: [-1, -1, 2, 2] });
        const queries = ask(gl, batch.length * STATS_BITS, (k) =>
            probe.set({ u_index: Math.floor(k / STATS_BITS), u_bit: k % STATS_BITS }),
        );
        this.asked.push({ tiles: batch, queries });
    }

    // ---- detail ----

    /** Asks which pieces of a tile hold detail finer than its samples. */
    askDetail(tile, parts) {
        if (tile.asking || !this.detail.ready() || this.details.length > 64) return;
        const { x, y, layer } = this.tiles.slotOf(tile);
        const size = TILE / parts;
        const corners = Array.from({ length: parts * parts }, (_, k) => [
            x + 1 + (k % parts) * size,
            y + 1 + Math.floor(k / parts) * size,
            layer,
        ]);
        tile.asking = true;
        this.details.push({ tile, parts, queries: this.detail.ask(this.tiles.values, size, corners) });
    }

    readDetail() {
        while (this.details.length) {
            const { tile, parts, queries } = this.details[0];
            const rough = answers(this.gl, queries);
            if (!rough) return;
            this.details.shift();
            tile.asking = false;
            tile.smooth = { parts, map: rough.map((r) => !r) };
        }
    }

    /**
     * Whether the place of tile (x, y) is known to be smooth in `rough`, a coarser level: true or
     * false, or null if that isn't known yet, in which case it has been asked.
     */
    smoothAt(rough, level, x, y) {
        const at = rough.parentOf(level, x, y);
        const parent = rough.get(at.x, at.y);
        if (parent?.skip && parent.slot < 0) return true;
        if (!parent || parent.slot < 0) return null;
        if (parent.unfinished || parent.block) return false;
        const parts = Math.min(4, at.n); // pieces along the parent's edge as large as this tile, or larger
        if (!parent.smooth || parent.smooth.parts < parts) {
            this.askDetail(parent, parts);
            return null;
        }
        const { parts: n, map } = parent.smooth;
        const across = n / parts; // it may have been asked about smaller ones before
        const i = Math.floor((at.fx * n) / at.n);
        const j = Math.floor((at.fy * n) / at.n);
        for (let v = 0; v < across; v++) for (let u = 0; u < across; u++) if (!map[(j + v) * n + i + u]) return false;
        return true;
    }

    /** See Engine.detailMap. */
    detailMap(L) {
        const { tiles } = this;
        for (const level of [L - 1, L - 2, L - 3].map((l) => tiles.levels.get(l))) {
            if (!level || !tiles.near(level)) continue;
            const map = new Map();
            const { cx, cy, r, x0, x1, y0, y1 } = tiles.range(level);
            for (let y = y0; y <= y1; y++) {
                for (let x = x0; x <= x1; x++) {
                    const t = level.get(x, y);
                    const n = t?.smooth?.parts || (t?.skip ? 2 : 0);
                    for (let k = 0; k < n * n; k++) {
                        const i = k % n;
                        const j = Math.floor(k / n);
                        const px = ((x + (i + 0.5) / n) * TILE - cx) / r;
                        const py = ((y + (j + 0.5) / n) * TILE - cy) / r;
                        map.set(((x - x0) * n + i + 1) * 65536 + (y - y0) * n + j + 1, {
                            x: px,
                            y: -py,
                            rough: !t.skip && !t.smooth.map[k],
                        });
                    }
                }
            }
            if (map.size > 12) return map;
        }
        return null;
    }

    // ---- guessing ----

    /** The nearest rougher tile above this one whose statistics are known. */
    hint(t) {
        if (t.hint?.slot >= 0 && t.hintAge === this.age) return t.hint;
        t.hint = null;
        t.hintAge = this.age;
        for (const level of this.tiles.byDetail()) {
            if (level.L >= t.level.L) continue;
            const parent = level.parentAt(t.level, t.x, t.y);
            if (parent?.slot >= 0 && parent.mean !== undefined) {
                t.hint = parent;
                break;
            }
        }
        return t.hint;
    }

    /** Where a tile's statistics come from: itself once it has been through its first run, else a rougher one. */
    known(t) {
        return t.cap && t.hard !== undefined ? t : this.hint(t);
    }

    /** Iterations after which most of a tile's samples should be done. Infinity when there's nothing to go by. */
    usual(t) {
        const known = this.known(t);
        return known ? known.mean * 1.3 + 30 : Infinity;
    }

    /** How many iterations to allow a tile's samples at first. `inside` is about what it takes to know one for being inside. */
    allowance(t, typical, inside) {
        const p = this.hint(t);
        if (!p) return Math.max(600, 3 * typical) | 0;
        // where most samples ran out, the average only speaks for the easy ones
        return Math.max(600, 4 * p.mean, p.gap > 0.3 ? Math.max(2.5 * p.cap, inside) : 0) | 0;
    }

    /**
     * What share of a tile's samples may still be running, however wrong the guesses are. Only a tile that
     * has been through a run can tell, and from no more than a hundred of its samples.
     */
    atMost(t) {
        return t.cap && t.hard !== undefined ? Math.min(1, 2 * t.hard + 0.05) : 1;
    }

    /**
     * Steps an average sample of a tile takes between two points of its run: most samples are done
     * soon after the usual count, a few go all the way.
     */
    expect(t, from, to) {
        const known = this.known(t);
        if (!known) return to - from;
        const hard = Math.min(1, known.hard * 1.3 + 0.03);
        const easy = known === t ? 0 : Math.max(0, Math.min(to, this.usual(t)) - from);
        return (to - from) * hard + easy * (1 - hard);
    }
}
