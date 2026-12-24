// Builds everything the GPU needs to draw a neighbourhood of one point at any depth: the exact orbit
// of that point (rounded to floats), the formula's derivatives along it, and a table of "bilinear
// approximations" that lets nearby pixels jump many iterations at once.
import { BigContext, Escaped, bigDerivative, bigEvaluator, toFloatExp, toNumber } from './bigfixed.js';
import { jet } from './jets.js';

export const FIRST_LEVEL = 2;            // smallest jump in the table is 2^FIRST_LEVEL iterations
const LOG2_EPS = -19;                    // relative error allowed per jump
const NEVER = -1e30;                     // radius of a jump that is never allowed
const NO_EXPONENT = -1e7;                // exponent of an exact zero

const lg = (a) => { const m = Math.hypot(a[0], a[1]); return m === 0 ? -Infinity : Math.log2(m); };

/**
 * Resumable orbit computation. `run(ms)` works for about that long and returns true when finished,
 * so the worker stays responsive to newer requests.
 */
export class OrbitBuilder {
    /** job: {program, P, cx, cy, maxIter, radius, resolution, log2dc}; cx, cy are BigInt at precision P */
    constructor(job) {
        this.job = job;
        this.ctx = new BigContext(job.P);
        const start = [job.cx, job.cy], zero = [0n, 0n];
        // Julia sets need two orbits: the pixel's own, and the one from 0 that pixels re-anchor to
        this.parts = job.program.julia
            ? [this.part(zero, zero), this.part(start, start)]
            : [this.part(zero, start)];
        this.current = 0;
    }

    part(z, c) {
        return { z, c, x: [toNumber(z[0], this.job.P)], y: [toNumber(z[1], this.job.P)], tiny: new Map(), step: null, saved: z, power: 1, lam: 0, escaped: false, loop: -1, done: false };
    }

    get length() { return this.parts.reduce((s, p) => s + p.x.length, 0); }

    run(ms) {
        const until = performance.now() + ms;
        while (this.current < this.parts.length) {
            const p = this.parts[this.current];
            while (!p.done) {
                this.advance(p, 64);
                if (performance.now() > until && !p.done) return false;
            }
            this.current++;
        }
        return true;
    }

    advance(p, count) {
        const { P, maxIter, radius, resolution } = this.job, { ctx } = this;
        if (!p.step) { try { p.step = bigEvaluator(this.job.program, ctx, p.c); } catch (e) { if (!(e instanceof Escaped)) throw e; p.escaped = p.done = true; return; } }
        const r2 = radius * radius, tolerance = 1n << BigInt(Math.max(0, P - resolution));
        for (let i = 0; i < count; i++) {
            const n = p.x.length;
            if (n > maxIter) { p.done = true; return; }
            try { p.z = p.step(p.z); } catch (e) { if (!(e instanceof Escaped)) throw e; p.escaped = p.done = true; return; }
            const x = toNumber(p.z[0], P), y = toNumber(p.z[1], P);
            p.x.push(x); p.y.push(y);
            if (Math.abs(x) < 1e-18 && Math.abs(y) < 1e-18) p.tiny.set(n, p.z);
            if (!(x * x + y * y <= r2)) { p.escaped = p.done = true; return; }
            // Once the orbit has settled onto a cycle it repeats forever, so stop and mark the loop.
            const m = n - p.lam;
            if (Math.abs(x - p.x[m]) < 1e-12 && Math.abs(y - p.y[m]) < 1e-12 && p.lam > 0) {
                const dx = p.z[0] - p.saved[0], dy = p.z[1] - p.saved[1];
                if (dx < tolerance && dx > -tolerance && dy < tolerance && dy > -tolerance) { p.loop = n - p.lam; p.done = true; return; }
            }
            if (p.lam === p.power) { p.power *= 2; p.lam = 0; p.saved = p.z; }
            p.lam++;
        }
    }

    finish() {
        const { program, log2dc } = this.job, { parts } = this;
        const total = this.length;
        const orbit = new Float32Array(4 * total), ab = program.simple || !program.analytic ? null : new Float32Array(4 * total);
        const rare = [];
        const level = { am: new Float64Array(2 * total), ae: new Float64Array(total), bm: new Float64Array(2 * total), be: new Float64Array(total), r: new Float64Array(total).fill(NEVER) };
        const table = program.analytic;
        let base = 0;
        const info = [];
        for (const p of parts) {
            const n = p.x.length, last = n - 1;
            const cd = [toNumber(p.c[0], this.job.P), toNumber(p.c[1], this.job.P)];
            const mono = program.simple && table ? this.monomial(cd) : null;
            for (let i = 0; i < n; i++) {
                const m = base + i, x = p.x[i], y = p.y[i];
                orbit[4 * m] = x; orbit[4 * m + 1] = y; orbit[4 * m + 3] = NEVER;
                if (i === last || !table) { if (i !== last) continue; if (table && p.tiny.has(i)) this.rare(rare, orbit, m, p.tiny.get(i), ZERO_FE, ZERO_FE); continue; }
                const d = mono ? mono(x, y) : this.derivatives(p, i, cd);
                const { a, ae, b, be } = d;
                level.am[2 * m] = a[0]; level.am[2 * m + 1] = a[1]; level.ae[m] = ae;
                level.bm[2 * m] = b[0]; level.bm[2 * m + 1] = b[1]; level.be[m] = be;
                level.r[m] = d.r;
                if (ab) { ab[4 * m] = a[0] * 2 ** ae; ab[4 * m + 1] = a[1] * 2 ** ae; ab[4 * m + 2] = b[0] * 2 ** be; ab[4 * m + 3] = b[1] * 2 ** be; }
                const la = lg(a) + ae, lb = lg(b) + be;
                // at index 0 the derivative is exactly 0, which only matters once differences outgrow a float's range
                if ((i === 0 && log2dc < -90) || (i > 0 && la < -40) || la > 60 || lb > 60 || (i > 0 && Math.abs(x) < 1e-18 && Math.abs(y) < 1e-18)) {
                    const z = i === 0 ? (program.julia && base > 0 ? p.c : [0n, 0n]) : p.tiny.get(i);
                    this.rare(rare, orbit, m, z || [x, y], { m: a, e: ae }, { m: b, e: be });
                }
            }
            orbit[4 * (base + last) + 2] += 0.5;     // marks the end of an orbit
            info.push({ start: base, end: base + last, loop: p.loop < 0 ? -1 : base + p.loop, escaped: p.escaped });
            base += n;
        }
        const bla = table ? buildTable(level, total, log2dc) : { coef: new Float32Array(4), meta: new Float32Array(4), offsets: [], top: 0 };
        if (bla.first) for (let j = 0; j < bla.first.length; j++) orbit[4 * (1 + (j << FIRST_LEVEL)) + 3] = bla.first[j];
        delete bla.first;
        return { orbit, ab, rare: new Float32Array(rare.length ? rare : 12), bla, parts: info, total };
    }

    rare(list, orbit, m, z, a, b) {
        orbit[4 * m + 2] = list.length / 12 + 1;
        let zm, ze;
        if (typeof z[0] === 'bigint') {
            const fx = toFloatExp(z[0], this.job.P), fy = toFloatExp(z[1], this.job.P);
            ze = Math.max(fx.e, fy.e);
            zm = ze === -Infinity ? [0, 0] : [fx.m * 2 ** (fx.e - ze) || 0, fy.m * 2 ** (fy.e - ze) || 0];
            if (ze === -Infinity) ze = NO_EXPONENT;
        } else { ze = 0; zm = z; }
        const e = (v) => (v.m[0] === 0 && v.m[1] === 0) || v.e === -Infinity ? NO_EXPONENT : v.e;
        list.push(zm[0], zm[1], ze, 0, a.m[0], a.m[1], e(a), 0, b.m[0], b.m[1], e(b), 0);
    }

    // K z^n + g(c): closed forms instead of a general derivative pass
    monomial(c) {
        const { program, log2dc } = this.job, one = jet(program, [1, 0], c);
        // f_z(1) = K n and f_zz(1) = K n (n-1)
        const n = Math.round(Math.hypot(...one.zz) / Math.hypot(...one.z)) + 1;
        const kn = one.z, b = one.c, ccOk = lg(one.cc) + log2dc - 1 < LOG2_EPS + lg(b);
        return (x, y) => {
            let px = 1, py = 0;
            for (let i = 1; i < n; i++) { const t = px * x - py * y; py = px * y + py * x; px = t; }
            const a = [kn[0] * px - kn[1] * py, kn[0] * py + kn[1] * px];
            // eps |f_z| / |f_zz / 2| = eps 2 |z| / (n - 1)
            const r = ccOk ? LOG2_EPS + 1 + Math.log2(Math.hypot(x, y) / (n - 1)) : -Infinity;
            return { a, ae: 0, b, be: 0, r };
        };
    }

    derivatives(p, i, cd) {
        const { program, log2dc } = this.job;
        const j = jet(program, [p.x[i], p.y[i]], cd);
        let a = j.z, ae = 0, b = j.c, be = 0;
        if (!(Math.hypot(a[0], a[1]) > 2 ** -22 * j.m)) {
            // Close to a critical point: the double-precision derivative is mostly rounding error.
            try {
                const [dz] = bigDerivative(program, this.ctx, this.replay(p, i), p.c);
                const fx = toFloatExp(dz[0], this.job.P), fy = toFloatExp(dz[1], this.job.P), e = Math.max(fx.e, fy.e);
                a = e === -Infinity ? [0, 0] : [fx.m * 2 ** (fx.e - e) || 0, fy.m * 2 ** (fy.e - e) || 0];
                ae = e === -Infinity ? 0 : e;
            } catch (e) { if (!(e instanceof Escaped)) throw e; }
        }
        // z^1.2 and the like have no derivative at 0; the shader treats that point as a special case
        const bad = !a.every(Number.isFinite) || !b.every(Number.isFinite);
        if (bad) return { a: a.every(Number.isFinite) ? a : [0, 0], ae, b: b.every(Number.isFinite) ? b : [0, 0], be, r: -Infinity };
        const la = lg(a) + ae, lb = lg(b);
        const ok = lg(j.zc) + log2dc < LOG2_EPS + la && lg(j.cc) - 1 + log2dc < LOG2_EPS + lb;
        const curve = lg(j.zz) - 1;
        const r = ok && !Number.isNaN(curve) ? Math.min(LOG2_EPS + la - curve, -4) : -Infinity;
        return { a, ae, b, be, r };
    }

    // Exact orbit values aren't kept (they would be huge); the few that are needed again get recomputed.
    replay(p, i) {
        const c = p.cursor && p.cursor.i <= i ? p.cursor : { i: 0, z: this.job.program.julia && p !== this.parts[0] ? p.c : [0n, 0n] };
        while (c.i < i) { c.z = p.step(c.z); c.i++; }
        p.cursor = c;
        return c.z;
    }
}

const ZERO_FE = { m: [0, 0], e: -Infinity };

// Merge neighbouring steps pairwise: level k holds jumps of 2^k iterations starting at 1 + j 2^k.
function buildTable(l0, total, log2dc) {
    let count = total - 1;                   // steps starting at index 1..total-1
    let cur = {
        n: count,
        am: l0.am.subarray(2), ae: l0.ae.subarray(1), bm: l0.bm.subarray(2), be: l0.be.subarray(1), r: l0.r.subarray(1),
    };
    const levels = [cur];
    while (cur.n >= 2) {
        const n = cur.n >> 1;
        const next = { n, am: new Float64Array(2 * n), ae: new Float64Array(n), bm: new Float64Array(2 * n), be: new Float64Array(n), r: new Float64Array(n) };
        let any = false;
        for (let j = 0; j < n; j++) {
            const x = 2 * j, y = x + 1;
            const rx = cur.r[x], ry = cur.r[y];
            if (!(rx > NEVER) || !(ry > NEVER)) { next.r[j] = NEVER; continue; }
            const ax = cur.am[2 * x], ay = cur.am[2 * x + 1], bx = cur.bm[2 * x], by = cur.bm[2 * x + 1];
            const cx = cur.am[2 * y], cy = cur.am[2 * y + 1];
            const lax = Math.log2(Math.hypot(ax, ay)) + cur.ae[x];
            const lbx = Math.log2(Math.hypot(bx, by)) + cur.be[x];
            const drop = lbx + log2dc - ry;
            const r = drop >= 0 ? -Infinity : Math.min(rx, ry + Math.log2(1 - 2 ** drop) - lax);
            if (!(r > NEVER)) { next.r[j] = NEVER; continue; }
            // A = Ay Ax,  B = Ay Bx + By
            let mr = cx * ax - cy * ay, mi = cx * ay + cy * ax, e = cur.ae[x] + cur.ae[y];
            let s = Math.floor(Math.log2(Math.max(Math.abs(mr), Math.abs(mi)))) + 1;
            if (Number.isFinite(s)) { mr *= 2 ** -s; mi *= 2 ** -s; e += s; }
            next.am[2 * j] = mr; next.am[2 * j + 1] = mi; next.ae[j] = e;
            let br = cx * bx - cy * by, bi = cx * by + cy * bx;
            const e1 = cur.ae[y] + cur.be[x], e2 = cur.be[y], E = Math.max(e1, e2);
            br = br * 2 ** (e1 - E) + cur.bm[2 * y] * 2 ** (e2 - E); bi = bi * 2 ** (e1 - E) + cur.bm[2 * y + 1] * 2 ** (e2 - E);
            s = Math.floor(Math.log2(Math.max(Math.abs(br), Math.abs(bi)))) + 1;
            if (Number.isFinite(s)) { br *= 2 ** -s; bi *= 2 ** -s; next.be[j] = E + s; } else next.be[j] = E;
            next.bm[2 * j] = br; next.bm[2 * j + 1] = bi;
            next.r[j] = r;
            any = true;
        }
        if (!any) break;
        levels.push(next);
        cur = next;
    }
    const top = levels.length - 1;
    if (top < FIRST_LEVEL) return { coef: new Float32Array(4), meta: new Float32Array(4), offsets: [], top: 0 };
    let size = 0;
    const offsets = new Array(FIRST_LEVEL).fill(0);
    // one unusable entry after each level, so looking past its end finds nothing
    for (let k = FIRST_LEVEL; k <= top; k++) { offsets.push(size); size += levels[k].n + 1; }
    const coef = new Float32Array(4 * size), meta = new Float32Array(4 * size).fill(NEVER);
    for (let k = FIRST_LEVEL; k <= top; k++) {
        const l = levels[k];
        for (let j = 0, o = 4 * offsets[k]; j < l.n; j++, o += 4) {
            coef[o] = l.am[2 * j]; coef[o + 1] = l.am[2 * j + 1]; coef[o + 2] = l.bm[2 * j]; coef[o + 3] = l.bm[2 * j + 1];
            meta[o] = l.ae[j]; meta[o + 1] = l.bm[2 * j] === 0 && l.bm[2 * j + 1] === 0 ? NO_EXPONENT : l.be[j]; meta[o + 2] = l.r[j];
        }
    }
    return { coef, meta, offsets, top, first: levels[FIRST_LEVEL].r };
}
