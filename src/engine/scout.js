// Plans where a hands-off dive goes. Steering by what's on screen finds out too late that a place is
// empty or more of the same, so this looks ahead: it picks points near the current path that have
// detail around them at every depth, previews the zoom into each, and takes the one that is richest
// and least like what has been flown through already.
//
// The preview is a strip of rings around the point, each a little smaller than the last. Zooming in
// slides the view along that strip, so it is the coming flight, unrolled.
import { shift } from './bigfixed.js';
import { Field } from './field.js';
import { scaled } from './view.js';

const AHEAD = 11; // octaves previewed
const ANGLES = 32;
const PER_OCTAVE = 2;
const IN_VIEW = 4; // rings: samples around, how close together, octaves seen at once
const RINGS = PER_OCTAVE * (AHEAD + IN_VIEW - 1);
const CENTRES = 14;
const CLIMBS = 8; // candidates of each kind to preview
const MEMORY = 70; // octaves after which a sight counts as new again
const HORIZON = 28;
const RARELY = 14; // octaves to look ahead for small copies of the set, and to leave between them

const COS = Float64Array.from({ length: ANGLES }, (_, i) => Math.cos((2 * Math.PI * i) / ANGLES));
const SIN = Float64Array.from({ length: ANGLES }, (_, i) => Math.sin((2 * Math.PI * i) / ANGLES));

// The palettes' own scale: how far round a colour loop a count is. NaN inside the set.
const hue = (n) => (n === Infinity ? NaN : (n < 120 ? n : 120 * (1 + Math.log(n / 120))) / 50);

export class Scout {
    constructor(program, radius, random = Math.random) {
        this.program = program;
        this.radius = radius;
        this.random = random;
        this.seen = []; // {at: octave, look}
    }

    /** Runs a search to the end. */
    plan(request) {
        const search = this.search(request);
        for (;;) {
            const { done, value } = search.next();
            if (done) return value;
        }
    }

    /**
     * The next point to dive at. {x, y, P}: where the path is now, BigInts at precision P; zoom: when
     * the new point takes over; reach: how far it may be, [across, up], and extent: the middling radius
     * of the screen, both in half screen heights; stride: octaves until the choice after this one;
     * quick: settle for fewer candidates. Pauses after each candidate; send `true` to settle for those so far.
     */
    *search({ x, y, P, zoom, reach, extent = 1, stride, quick = false }) {
        const unit = -Math.floor(zoom);
        const size = 2 ** (-zoom - unit); // half a screen height, in field units
        const typical = this.typical ?? 200;
        const need = Math.ceil(zoom + AHEAD + 70);
        const at = (v) => (need > P ? shift(v, need - P) : v);
        const Q = Math.max(P, need);
        const field = new Field(
            {
                program: this.program,
                P: Q,
                cx: at(x),
                cy: at(y),
                radius: this.radius,
                maxIter: Math.round(4000 + 12 * typical),
                resolution: Math.ceil(zoom) + 40,
                log2dc: 1.5 - zoom,
            },
            unit,
        );
        const spread = (i, n) => {
            // over the reachable patch by golden angle, nearest first
            const r = Math.sqrt((i + this.random()) / n);
            const a = i * 2.39996 + this.random();
            return [reach[0] * r * Math.cos(a) * size, reach[1] * r * Math.sin(a) * size];
        };
        const spots = [];
        const near = new Map();
        const away = ([px, py]) => Math.hypot(px / size / reach[0], py / size / reach[1]);
        for (let i = 0; i < 40; i++) {
            for (const q of field.centres(...spread(i, 40), size * 0.5)) {
                const off = away([q.x, q.y]);
                // of several with one period, the nearest will do
                if (off < 1.1 && !(near.get(q.n)?.off <= off)) near.set(q.n, { off, at: [q.x, q.y], n: q.n });
            }
        }
        // the shorter the cycle the bigger the pattern around it
        const ranked = [...near.values()]
            .map((q) => ({ at: q.at, rank: q.n * (1 + q.off) * 2 ** (2 * this.random()) }))
            .sort((p, q) => p.rank - q.rank);
        const centres = ranked.slice(0, quick ? 7 : CENTRES).map((q) => q.at);
        yield;
        const climbs = quick ? 5 : CLIMBS;
        for (let i = 0; i < climbs; i++) {
            const at = this.climb(field, spread(i, climbs), (size * Math.min(...reach)) / 3);
            if (at) spots.push(at);
            if (centres.length) spots.push(centres.shift());
        }
        spots.push(...centres);
        const options = [];
        for (const spot of spots) {
            options.push(this.judge(field, spot, size * extent, away(spot), zoom, stride));
            if ((yield) && options.filter((o) => !o.empty).length > 2) break;
        }
        if (!options.some((o) => !o.empty)) return null;
        // a little chance, so that no two flights are the same
        options.forEach((o) => {
            o.score += 0.12 * this.random();
        });
        options.sort((a, b) => b.score - a.score);
        const best = options[0];
        for (let h = 0; h < stride; h++) {
            this.seen.push({ at: zoom + h, look: best.looks[h] });
            if (best.looks[h].inside > 0.04) this.lastCopy = zoom + h;
        }
        this.seen = this.seen.filter((s) => s.at > zoom - MEMORY && s.at < zoom + stride);
        this.typical = best.count;
        return {
            x: at(x) + scaled(best.spot[0], unit, Q),
            y: at(y) + scaled(best.spot[1], unit, Q),
            P: Q,
            zoom,
            best,
            options,
        };
    }

    /**
     * Closes in on a point that takes ever longer to escape, which is what having detail at every
     * depth means. How much longer per octave sets what kind of place it finds: branch tips and
     * junctions at the slow end, tight spirals and the edges of small copies of the set at the fast end.
     */
    climb(field, [x, y], h) {
        const pace = 8 * 2 ** (4.5 * this.random());
        let start = null;
        for (let depth = Math.log2(h), end = depth - AHEAD - IN_VIEW - 2; depth > end; depth -= 1.6) {
            let best = null;
            let miss = Infinity;
            const w = 2 ** depth;
            const picks = [];
            for (let i = 0; i < 16; i++) {
                const px = x + w * (((i & 3) + this.random()) / 2 - 1);
                const py = y + w * (((i >> 2) + this.random()) / 2 - 1);
                const n = field.count(px, py);
                if (n < Infinity) picks.push([n, px, py]);
            }
            if (!picks.length) return null;
            if (start === null) start = Math.max(...picks.map((p) => p[0])) + pace * depth;
            const goal = start - pace * (depth - 1.6);
            for (const p of picks) {
                const d = Math.abs(p[0] - goal) * (p[0] < goal ? 1 : 1.5);
                if (d < miss) {
                    miss = d;
                    best = p;
                }
            }
            [, x, y] = best;
            start = Math.max(start, best[0] + pace * depth);
        }
        return [x, y];
    }

    judge(field, spot, size, off, zoom, stride) {
        const counts = [];
        const strip = [];
        const looks = [];
        for (let j = 0; j < RINGS; j++) {
            const r = size * 2 ** (-j / PER_OCTAVE);
            const ring = new Float64Array(ANGLES);
            for (let i = 0; i < ANGLES; i++) ring[i] = field.count(spot[0] + r * COS[i], spot[1] + r * SIN[i]);
            if (j >= PER_OCTAVE * stride && j < PER_OCTAVE * (stride + IN_VIEW)) {
                counts.push(...ring.filter((n) => n < Infinity));
            }
            strip.push(ring);
            if (j < PER_OCTAVE * IN_VIEW - 1 || (j + 1) % PER_OCTAVE || looks.length === AHEAD) continue;
            const l = look(strip.slice(looks.length * PER_OCTAVE));
            // Nothing makes up for a place that runs out of detail: by the time it shows, there'd be no way back.
            if (l.edges < 0.08 || l.inside > 0.8) return { spot, off, empty: true, score: -Infinity };
            looks.push(l);
        }
        let worth = 0;
        let total = 0;
        // Detail finer than a pixel turns dark on screen. Pairs of points a pixel apart tell how much there is.
        looks.forEach((l, h) => {
            const r = size * 2 ** -h;
            const pixel = r / 300;
            let light = 0;
            for (let i = 0; i < 8; i++) {
                const px = spot[0] + 0.55 * r * COS[4 * i + 1];
                const py = spot[1] + 0.55 * r * SIN[4 * i + 1];
                const n = field.count(px, py);
                const slope = Math.abs(field.count(px + pixel, py + pixel) - n) / 1.4;
                light += n < Infinity ? 1 - Math.exp(-1.15 / Math.max(slope, 1e-3)) : 0.3;
            }
            l.light = light / 8;
            l.rich -= 1.6 * Math.max(0, 0.6 - l.light);
        });
        looks.forEach((l, h) => {
            const w = h < stride + 2 ? 1 : 0.5;
            let fresh = 1;
            for (const s of this.seen) {
                fresh = Math.min(fresh, differ(l, s.look) + 0.6 * ((zoom + h - s.at) / MEMORY) ** 2);
            }
            // going round in circles within one plan is no better than repeating an earlier one
            for (let g = 0; g < h - 1; g++) fresh = Math.min(fresh, differ(l, looks[g]) + 0.15);
            l.fresh = fresh;
            worth += w * (l.rich + 1.2 * fresh);
            total += w;
        });
        // Passing a small copy of the set is what truly changes the scenery, so when it has been a while,
        // points that lead to one are worth more the sooner it comes.
        let copy = Infinity;
        for (let h = 0; h < HORIZON && copy === Infinity; h++) {
            let hits = 0;
            for (let i = 0; i < ANGLES; i += 4) {
                if (
                    field.count(spot[0] + size * 2 ** (-h - 2) * COS[i], spot[1] + size * 2 ** (-h - 2) * SIN[i]) ===
                    Infinity
                ) {
                    hits++;
                }
            }
            if (hits > 1) copy = h;
        }
        const wait = Math.max(0, Math.min(1, (zoom + copy - (this.lastCopy ?? -RARELY)) / RARELY - 0.3));
        const treat = copy < Infinity ? wait * 2 ** (-copy / 10) : 0;
        // Counts grow with depth anyway, but beside a copy of the set they multiply, and so does the work.
        const count = counts.length ? counts.sort((a, b) => a - b)[counts.length >> 1] : 1e4;
        const dear = Math.max(0, Math.log2(count / (300 + 60 * Math.max(0, zoom + stride))));
        return {
            spot,
            looks,
            off,
            count,
            copy,
            empty: false,
            score: worth / total + 0.8 * treat - 0.15 * off * off - 0.5 * dear,
        };
    }
}

/** What a few neighbouring rings of counts look like, in numbers that don't depend on size or orientation. */
export function look(counts) {
    // Very deep down counts hardly differ in colour any more, but the pattern is still drawn by its dark
    // lines. What tells lines from smooth stretches there is how fast counts grow with depth.
    const means = counts
        .map((ring) => {
            let sum = 0;
            let n = 0;
            for (const v of ring) {
                if (v < Infinity) {
                    sum += v;
                    n++;
                }
            }
            return n ? sum / n : NaN;
        })
        .filter((v) => v === v);
    const growth = Math.max(1, Math.abs(means.at(-1) - means[0]) / ((counts.length - 1) / PER_OCTAVE)) || 1;
    const boost = Math.max(1, (2 * Math.max(1, means[0] / 120 || 1)) / growth);
    const rings = counts.map((ring) => ring.map((n) => hue(n) * boost));
    let edges = 0;
    let inside = 0;
    let wild = 0;
    let pairs = 0;
    let symmetry = 0;
    const sectors = new Uint8Array(8);
    const waves = new Float64Array(7);
    const flat = [];
    for (const ring of rings) {
        let sum = 0;
        let n = 0;
        let last = 0;
        for (let i = 0; i < ANGLES; i++) {
            const v = ring[i];
            if (v === v) {
                sum += v;
                n++;
            } else {
                inside++;
            }
        }
        const mean = n ? sum / n : 0;
        const clean = Float64Array.from(ring, (v) => (v === v ? Math.max(-0.5, Math.min(0.5, v - mean)) : 0.5));
        for (let i = 0; i < ANGLES; i++) {
            const d = clean[(i + 1) % ANGLES] - clean[i];
            if (Math.abs(d) > 0.025) {
                edges++;
                sectors[i >> 2]++;
                if (d * last < 0) wild++;
            }
            last = d;
            pairs++;
        }
        flat.push(clean);
        // how the ring repeats as you go around it: arms, branches, symmetry
        let all = 1e-9;
        const power = new Float64Array(7);
        const alone = new Float64Array(16);
        for (let k = 1; k < 16; k++) {
            let re = 0;
            let im = 0;
            for (let i = 0; i < ANGLES; i++) {
                const q = (i * k) % ANGLES;
                re += clean[i] * COS[q];
                im += clean[i] * SIN[q];
            }
            const e = (alone[k] = re * re + im * im);
            power[k < 5 ? k - 1 : k < 7 ? 4 : k < 10 ? 5 : 6] += e;
            all += e;
        }
        for (let b = 0; b < 7; b++) waves[b] += power[b] / all / rings.length;
        // the pattern repeats around the centre if only multiples of some number are present
        let best = 0;
        for (let k = 2; k < 9; k++) {
            let e = 0;
            for (let q = k; q < 16; q += k) e += alone[q];
            best = Math.max(best, (e / all - 1 / k) / (1 - 1 / k));
        }
        symmetry += best / rings.length;
    }
    // how far each ring is turned from the one outside it, and how alike they are: rays, spirals, or dust
    let turn = 0;
    let alike = -1;
    for (let s = -8; s <= 8; s++) {
        let dot = 0;
        let aa = 1e-9;
        let bb = 1e-9;
        for (let j = 1; j < flat.length; j++) {
            for (let i = 0; i < ANGLES; i++) {
                const a = flat[j - 1][i];
                const b = flat[j][(i + s + ANGLES) % ANGLES];
                dot += a * b;
                aa += a * a;
                bb += b * b;
            }
        }
        const c = dot / Math.sqrt(aa * bb);
        if (c > alike) {
            alike = c;
            turn = Math.abs(s) / 8;
        }
    }
    edges /= pairs;
    wild /= pairs;
    inside /= pairs;
    const around = sectors.reduce((sum, v) => sum + Math.min(1, v / rings.length / 1.2), 0) / 8; // is there something on every side?
    const rich =
        0.6 * Math.min(1, edges / 0.4) +
        0.9 * around +
        0.7 * symmetry +
        0.3 * Math.max(0, alike) -
        1.5 * Math.max(0, edges - 0.75) -
        3 * Math.max(0, inside - 0.2) -
        0.8 * wild; // a small copy of the set is a sight, a black screen isn't
    return { edges, inside, wild, waves, turn, alike, symmetry, around, rich };
}

/** How different two looks are, 0 to about 1. */
export function differ(a, b) {
    let d = 0;
    for (let i = 0; i < 7; i++) d += Math.abs(a.waves[i] - b.waves[i]);
    return Math.min(
        1,
        0.5 * d +
            0.5 * Math.abs(a.edges - b.edges) +
            0.5 * Math.abs(a.inside - b.inside) +
            0.35 * Math.abs(a.turn - b.turn) +
            0.3 * Math.abs(a.alike - b.alike) +
            0.4 * Math.abs(a.wild - b.wild) +
            0.4 * Math.abs(a.symmetry - b.symmetry) +
            0.4 * Math.abs(a.light - b.light),
    );
}
