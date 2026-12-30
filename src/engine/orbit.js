// Builds everything the GPU needs to draw a neighbourhood of one point at any depth: the exact orbit
// of that point (rounded to floats), the formula's derivatives along it, and a table of polynomial
// approximations, dz' = A dz + D dz^2 + B dc, that let nearby pixels jump many iterations at once.
import { BigContext, Escaped, bigDerivative, bigEvaluator, bigJet, toFloatExp, toNumber } from './bigfixed.js';
import { jet, jetNodes, spoiled } from './jets.js';

export const FIRST_LEVEL = 2; // smallest jump in the table is 2^FIRST_LEVEL iterations
const LOG2_EPS = -22; // relative error allowed per jump
const NEVER = -1e30; // radius of a jump that is never allowed
const NO_EXPONENT = -1e7; // exponent of an exact zero
const TIGHTEST = -80; // smallest trap worth looking for
const NEARER = [8, 4, 1]; // times closer (log2) to its cycle than the trap is wide that an orbit gets marked
// marks on rows of an orbit, next to the number of a special row
const END = 0.5;
const SETTLED = 0.25;

const lg = (a) => {
    const m = Math.hypot(a[0], a[1]);
    return m === 0 ? -Infinity : Math.log2(m);
};
// x < y, with an exact zero (-Infinity) on either side. Zero has no magnitude to compare.
const below = (x, y) => x === -Infinity || (y !== -Infinity && x < y);
// A BigInt complex value as a float mantissa and a power of two, as the GPU tables store it.
const fe = (v, P) => {
    const fx = toFloatExp(v[0], P);
    const fy = toFloatExp(v[1], P);
    const e = Math.max(fx.e, fy.e);
    if (e === -Infinity) return { m: [0, 0], e: -Infinity };
    return { m: [fx.m * 2 ** (fx.e - e) || 0, fy.m * 2 ** (fy.e - e) || 0], e };
};
const lgFe = (v) => (v.e === -Infinity ? -Infinity : Math.log2(Math.hypot(v.m[0], v.m[1])) + v.e);

/**
 * Resumable orbit computation. `run(ms)` works for about that long and returns true when finished,
 * so the worker stays responsive to newer requests.
 */
export class OrbitBuilder {
    /** job: {program, P, cx, cy, maxIter, radius, resolution, log2dc, patience}; cx, cy are BigInt at precision P */
    constructor(job) {
        this.job = job;
        this.ctx = new BigContext(job.P);
        const start = [job.cx, job.cy];
        const zero = [0n, 0n];
        // Julia sets need two orbits: the pixel's own, and the one from 0 that pixels re-anchor to
        this.parts = job.program.julia ? [this.part(zero, zero), this.part(start, start)] : [this.part(zero, start)];
        this.current = 0;
    }

    part(z, c) {
        return {
            z,
            c,
            x: [toNumber(z[0], this.job.P)],
            y: [toNumber(z[1], this.job.P)],
            tiny: new Map(),
            step: null,
            saved: z,
            power: 1,
            lam: 0,
            escaped: false,
            loop: -1,
            done: false,
        };
    }

    get length() {
        return this.parts.reduce((s, p) => s + p.x.length, 0);
    }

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

    /**
     * Whether an orbit that's long enough is worth going on with. The inside of a Julia set is where
     * points end up on the same cycle as 0, so that can only be told once it has got there. It gets
     * `patience` ms more for that.
     */
    mayGoOn(p) {
        const { program, patience = 0 } = this.job;
        if (!program.julia || p !== this.parts[0]) return false;
        p.until ??= performance.now() + patience;
        return performance.now() < p.until;
    }

    advance(p, count) {
        const { P, maxIter, radius, resolution } = this.job;
        const { ctx } = this;
        if (!p.step) {
            try {
                p.step = bigEvaluator(this.job.program, ctx, p.c);
            } catch (e) {
                if (!(e instanceof Escaped)) throw e;
                p.escaped = p.done = true;
                return;
            }
        }
        const r2 = radius * radius;
        const tolerance = 1n << BigInt(Math.max(0, P - resolution));
        if (p.x.length > maxIter && !this.mayGoOn(p)) {
            p.x.length = p.y.length = maxIter + 1; // the rest led nowhere
            p.done = true;
            return;
        }
        for (let i = 0; i < count; i++) {
            const n = p.x.length;
            try {
                p.z = p.step(p.z);
            } catch (e) {
                if (!(e instanceof Escaped)) throw e;
                p.escaped = p.done = true;
                return;
            }
            const x = toNumber(p.z[0], P);
            const y = toNumber(p.z[1], P);
            p.x.push(x);
            p.y.push(y);
            if (Math.abs(x) < 1e-18 && Math.abs(y) < 1e-18) p.tiny.set(n, p.z);
            if (!(x * x + y * y <= r2)) {
                p.escaped = p.done = true;
                return;
            }
            // Once the orbit has settled onto a cycle it repeats forever, so stop and mark the loop.
            const m = n - p.lam;
            if (Math.abs(x - p.x[m]) < 1e-12 && Math.abs(y - p.y[m]) < 1e-12 && p.lam > 0) {
                const dx = p.z[0] - p.saved[0];
                const dy = p.z[1] - p.saved[1];
                if (dx < tolerance && dx > -tolerance && dy < tolerance && dy > -tolerance) {
                    p.loop = n - p.lam;
                    p.done = true;
                    return;
                }
            }
            if (p.lam === p.power) {
                p.power *= 2;
                p.lam = 0;
                p.saved = p.z;
            }
            p.lam++;
        }
    }

    /** The orbit and its table of jumps, packed for the GPU or, without `pack`, as plain doubles. */
    finish(pack = true) {
        const { program, log2dc } = this.job;
        const { parts } = this;
        const total = this.length;
        const orbit = new Float32Array(4 * total);
        const ab = program.simple || !program.analytic ? null : new Float32Array(4 * total);
        const rare = [];
        const level = {
            am: new Float64Array(2 * total),
            ae: new Float64Array(total),
            bm: new Float64Array(2 * total),
            be: new Float64Array(total),
            dm: new Float64Array(2 * total),
            de: new Float64Array(total),
            r: new Float64Array(total).fill(NEVER),
        };
        const table = program.analytic;
        let base = 0;
        const info = [];
        for (const p of parts) {
            const n = p.x.length;
            const last = n - 1;
            const cd = [toNumber(p.c[0], this.job.P), toNumber(p.c[1], this.job.P)];
            const mono = program.simple && table ? this.monomial(cd) : null;
            for (let i = 0; i < n; i++) {
                const m = base + i;
                const x = p.x[i];
                const y = p.y[i];
                orbit[4 * m] = x;
                orbit[4 * m + 1] = y;
                orbit[4 * m + 3] = NEVER;
                if (i === last || !table) {
                    if (i !== last) continue;
                    if (table && p.tiny.has(i)) this.rare(rare, orbit, m, p.tiny.get(i), ZERO_FE, ZERO_FE);
                    continue;
                }
                const d = mono ? mono(x, y) : this.derivatives(p, i, cd);
                const { a, ae, b, be } = d;
                level.am[2 * m] = a[0];
                level.am[2 * m + 1] = a[1];
                level.ae[m] = ae;
                level.bm[2 * m] = b[0];
                level.bm[2 * m + 1] = b[1];
                level.be[m] = be;
                level.dm[2 * m] = d.d[0];
                level.dm[2 * m + 1] = d.d[1];
                level.de[m] = d.de;
                // beyond a jump's radius a pixel might pass closer to 0 than to the reference; a row whose
                // rounded value spoils the formula is never jumped from, and taken one step at a time instead
                level.r[m] = d.unsafe ? NEVER : Math.min(d.r, lg([x, y]) - 2);
                if (ab) {
                    ab[4 * m] = a[0] * 2 ** ae;
                    ab[4 * m + 1] = a[1] * 2 ** ae;
                    ab[4 * m + 2] = b[0] * 2 ** be;
                    ab[4 * m + 3] = b[1] * 2 ** be;
                }
                const la = lg(a) + ae;
                const lb = lg(b) + be;
                // at index 0 the derivative is exactly 0, which only matters once differences outgrow a float's range
                if (
                    d.unsafe ||
                    (i === 0 && log2dc < -90) ||
                    (i > 0 && la < -40) ||
                    la > 60 ||
                    lb > 60 ||
                    (i > 0 && Math.abs(x) < 1e-18 && Math.abs(y) < 1e-18)
                ) {
                    const z = i === 0 ? (program.julia && base > 0 ? p.c : [0n, 0n]) : p.tiny.get(i);
                    this.rare(
                        rare,
                        orbit,
                        m,
                        z || [x, y],
                        { m: a, e: ae },
                        { m: b, e: be },
                        d.unsafe ? { m: d.d, e: d.de, radius: d.taylor } : null,
                    );
                }
            }
            orbit[4 * (base + last) + 2] += END;
            const trap = this.trap(p, cd);
            const settled = settledRows(p, trap);
            for (const i of settled) {
                orbit[4 * (base + i) + 2] += SETTLED;
                level.r[base + i - 1] = NEVER; // for jumps to stop there
            }
            info.push({
                start: base,
                end: base + last,
                loop: p.loop < 0 ? -1 : base + p.loop,
                escaped: p.escaped,
                trap: trap - 1,
                settles: Math.max(0, ...settled),
            });
            base += n;
        }
        const levels = table ? mergeSteps(level, total, log2dc) : [];
        if (!pack) return { levels, single: table ? level : null, parts: info, total };
        const bla = levels.length > FIRST_LEVEL ? packTable(levels) : emptyTable();
        if (bla.first) {
            for (let j = 0; j < bla.first.length; j++) orbit[4 * (1 + (j << FIRST_LEVEL)) + 3] = bla.first[j];
        }
        delete bla.first;
        return { orbit, ab, rare: new Float32Array(rare.length ? rare : 16), bla, parts: info, total };
    }

    /**
     * How close (log2) to an orbit that has settled on a cycle others have to come to never get away
     * again: closer than that, they're no further away after a round. NEVER if there is no such distance.
     */
    trap(p, c) {
        const { program, log2dc } = this.job;
        if (p.loop < 0 || !program.analytic || program.hasCut) return NEVER;
        const size = (v, by = 1) => Math.hypot(...v) / by;
        const dc = program.julia ? 0 : 2 ** log2dc;
        const round = [];
        for (let i = p.loop; i < p.x.length - 1; i++) {
            const f = jet(program, [p.x[i], p.y[i]], c);
            const shift = size(f.c) * dc + size(f.cc, 2) * dc * dc;
            round.push([size(f.z) + size(f.zc) * dc, size(f.zz, 2), size(f.zzz, 6), shift]);
        }
        const after = (d) =>
            round.reduce((e, [one, two, three, shift]) => ((three * e + two) * e + one) * e + shift, d);
        for (let r = -3; r >= TIGHTEST; r--) if (after(2 ** r) < 0.999 * 2 ** r) return r;
        return NEVER;
    }

    // Four vec4s per special row: the row's z, then f_z and f_c with their exponents, then the second
    // z-derivative coefficient and its safe Taylor radius (NEVER when the formula's own rules are fine).
    rare(list, orbit, m, z, a, b, exact = null) {
        orbit[4 * m + 2] = list.length / 16 + 1;
        let zm;
        let ze;
        if (typeof z[0] === 'bigint') {
            const fx = toFloatExp(z[0], this.job.P);
            const fy = toFloatExp(z[1], this.job.P);
            ze = Math.max(fx.e, fy.e);
            zm = ze === -Infinity ? [0, 0] : [fx.m * 2 ** (fx.e - ze) || 0, fy.m * 2 ** (fy.e - ze) || 0];
            if (ze === -Infinity) ze = NO_EXPONENT;
        } else {
            ze = 0;
            zm = z;
        }
        const e = (v) => ((v.m[0] === 0 && v.m[1] === 0) || v.e === -Infinity ? NO_EXPONENT : v.e);
        const d = exact?.m ?? [0, 0];
        list.push(
            zm[0],
            zm[1],
            ze,
            0,
            a.m[0],
            a.m[1],
            e(a),
            0,
            b.m[0],
            b.m[1],
            e(b),
            0,
            d[0],
            d[1],
            exact ? e(exact) : NO_EXPONENT,
            exact ? exact.radius : NEVER,
        );
    }

    // K z^n + g(c): closed forms instead of a general derivative pass
    monomial(c) {
        const { program, log2dc } = this.job;
        const one = jet(program, [1, 0], c);
        // f_z(1) = K n and f_zz(1) = K n (n-1)
        const n = Math.round(Math.hypot(...one.zz) / Math.hypot(...one.z)) + 1;
        const kn = one.z;
        const b = one.c;
        const ccOk = below(lg(one.cc) + log2dc - 1, LOG2_EPS + lg(b));
        return (x, y) => {
            let px = 1;
            let py = 0;
            for (let i = 1; i < n; i++) {
                const t = px * x - py * y;
                py = px * y + py * x;
                px = t;
            }
            const a = [kn[0] * px - kn[1] * py, kn[0] * py + kn[1] * px];
            // f_zz / 2 = f_z (n - 1) / 2z, and the cubic term stays below eps while |dz| < |z| sqrt(6 eps / (n-1)(n-2))
            const m2 = x * x + y * y;
            const k = (n - 1) / 2 / m2;
            const d =
                n === 2
                    ? [kn[0] / 2, kn[1] / 2]
                    : m2 > 0
                      ? [(a[0] * x + a[1] * y) * k, (a[1] * x - a[0] * y) * k]
                      : [0, 0];
            const r = !ccOk ? -Infinity : n === 2 ? 0 : 0.5 * (LOG2_EPS + Math.log2((6 * m2) / ((n - 1) * (n - 2))));
            return { a, ae: 0, b, be: 0, d, de: 0, r, taylor: NEVER, unsafe: false };
        };
    }

    derivatives(p, i, cd) {
        const { program, log2dc } = this.job;
        const z = [p.x[i], p.y[i]];
        if (!program.julia) {
            // With a varying c the pixel difference lives partly in c too; keep the proven path
            const j = jet(program, z, cd);
            let a = j.z;
            let ae = 0;
            const b = j.c;
            const be = 0;
            if (!(Math.hypot(a[0], a[1]) > 2 ** -22 * j.m)) {
                try {
                    const [dz] = bigDerivative(program, this.ctx, this.replay(p, i), p.c);
                    const fa = fe(dz, this.job.P);
                    a = fa.m;
                    ae = fa.e === -Infinity ? 0 : fa.e;
                } catch (e) {
                    if (!(e instanceof Escaped)) throw e;
                }
            }
            const bad = !a.every(Number.isFinite) || !b.every(Number.isFinite);
            if (bad) {
                return {
                    a: a.every(Number.isFinite) ? a : [0, 0],
                    ae,
                    b: b.every(Number.isFinite) ? b : [0, 0],
                    be,
                    d: [0, 0],
                    de: 0,
                    r: -Infinity,
                    taylor: NEVER,
                    unsafe: false,
                };
            }
            const la = lg(a) + ae;
            const lb = lg(b) + be;
            const ok = below(lg(j.zc) + log2dc, LOG2_EPS + la) && below(lg(j.cc) - 1 + log2dc, LOG2_EPS + lb);
            const r = ok ? Math.min(0.5 * (LOG2_EPS + la - lg(j.zzz) + Math.log2(6)), -3) : -Infinity;
            return {
                a,
                ae,
                b,
                be,
                d: [j.zz[0] / 2, j.zz[1] / 2],
                de: 0,
                r: Number.isNaN(r) ? -Infinity : r,
                taylor: NEVER,
                unsafe: false,
            };
        }
        const J = jetNodes(program, z, cd);
        const j = J[program.root];
        // a node whose value is much smaller than its terms means the formula cancels there; the
        // shader's rounded float32 reference can then land on the wrong side of an inner pole
        const cancels = J.some((n) => n.mv > 0 && !(Math.hypot(n.v[0], n.v[1]) > 2 ** -12 * n.mv));
        const unsafe = cancels && spoiled(program, z, cd, J);
        const steep = !(Math.hypot(j.z[0], j.z[1]) > 2 ** -22 * j.m);
        let a = j.z;
        let ae = 0;
        let b = j.c;
        let be = 0;
        let d = [j.zz[0] / 2, j.zz[1] / 2];
        let de = 0;
        let lzzz = lg(j.zzz);
        let lzc = lg(j.zc);
        let lcc = lg(j.cc);
        if (steep || unsafe) {
            // Close to a critical point or a pole of an inner fraction, doubles cancel; redo the whole
            // jet at full precision
            try {
                const k = bigJet(program, this.ctx, this.replay(p, i), p.c);
                const fa = fe(k.z, this.job.P);
                const fb = fe(k.c, this.job.P);
                const fzz = fe(k.zz, this.job.P);
                a = fa.m;
                ae = fa.e === -Infinity ? 0 : fa.e;
                b = fb.m;
                be = fb.e === -Infinity ? 0 : fb.e;
                d = fzz.m;
                de = fzz.e === -Infinity ? 0 : fzz.e - 1;
                lzzz = lgFe(fe(k.zzz, this.job.P));
                lzc = lgFe(fe(k.zc, this.job.P));
                lcc = lgFe(fe(k.cc, this.job.P));
            } catch (e) {
                if (!(e instanceof Escaped)) throw e;
            }
        }
        // z^1.2 and the like have no derivative at 0; the shader treats that point as a special case
        const finite = a.every(Number.isFinite) && b.every(Number.isFinite);
        if (!finite) {
            return {
                a: a.every(Number.isFinite) ? a : [0, 0],
                ae,
                b: b.every(Number.isFinite) ? b : [0, 0],
                be,
                d: [0, 0],
                de: 0,
                r: -Infinity,
                taylor: -120,
                unsafe: false,
            };
        }
        const la = lg(a) + ae;
        const lb = lg(b) + be;
        const ok = below(lzc + log2dc, LOG2_EPS + la) && below(lcc - 1 + log2dc, LOG2_EPS + lb);
        const cubic = 0.5 * (LOG2_EPS + la - lzzz + Math.log2(6));
        const r = ok ? Math.min(cubic, -3) : -Infinity;
        // A row the rounded reference spoils is stepped with its quadratic Taylor polynomial while the
        // difference is inside the cubic term's radius, and directly from the pixel's own value beyond it.
        // Jumps never start from it, so the one dangerous step is always taken one row at a time.
        const taylor = Number.isFinite(cubic) ? Math.min(cubic, -3) : cubic === Infinity ? -3 : -120;
        return {
            a,
            ae,
            b,
            be,
            d,
            de,
            r: unsafe ? NEVER : Number.isNaN(r) ? -Infinity : r,
            taylor: unsafe ? taylor : NEVER,
            unsafe,
        };
    }

    // Exact orbit values aren't kept (they would be huge); the few that are needed again get recomputed.
    replay(p, i) {
        const c =
            p.cursor && p.cursor.i <= i
                ? p.cursor
                : { i: 0, z: this.job.program.julia && p !== this.parts[0] ? p.c : [0n, 0n] };
        while (c.i < i) {
            c.z = p.step(c.z);
            c.i++;
        }
        p.cursor = c;
        return c.z;
    }
}

/** Where an orbit first comes so close to its cycle, in step with where it ends, that others may as well be judged there. */
function settledRows({ x, y, loop }, trap) {
    if (loop < 0) return [];
    const last = x.length - 1;
    const period = last - loop;
    const rows = new Set();
    let i = loop;
    for (const nearer of NEARER) {
        const near = 2 ** (trap - nearer);
        while (i > period && Math.hypot(x[i - period] - x[last], y[i - period] - y[last]) < near) i -= period;
        if (i < loop) rows.add(i);
    }
    return rows;
}

const ZERO_FE = { m: [0, 0], e: -Infinity };

const emptyTable = () => ({
    coef: new Float32Array(4),
    square: new Float32Array(4),
    meta: new Float32Array(4),
    offsets: [],
    top: 0,
});

// Merge neighbouring steps pairwise: level k holds jumps of 2^k iterations starting at 1 + j 2^k.
function mergeSteps(l0, total, log2dc) {
    const count = total - 1; // steps starting at index 1..total-1
    let cur = {
        n: count,
        am: l0.am.subarray(2),
        ae: l0.ae.subarray(1),
        bm: l0.bm.subarray(2),
        be: l0.be.subarray(1),
        dm: l0.dm.subarray(2),
        de: l0.de.subarray(1),
        r: l0.r.subarray(1),
    };
    const levels = [cur];
    while (cur.n >= 2) {
        const n = cur.n >> 1;
        const next = {
            n,
            am: new Float64Array(2 * n),
            ae: new Float64Array(n),
            bm: new Float64Array(2 * n),
            be: new Float64Array(n),
            dm: new Float64Array(2 * n),
            de: new Float64Array(n),
            r: new Float64Array(n),
        };
        let any = false;
        for (let j = 0; j < n; j++) {
            const x = 2 * j;
            const y = x + 1;
            const rx = cur.r[x];
            const ry = cur.r[y];
            if (!(rx > NEVER) || !(ry > NEVER)) {
                next.r[j] = NEVER;
                continue;
            }
            const ax = cur.am[2 * x];
            const ay = cur.am[2 * x + 1];
            const bx = cur.bm[2 * x];
            const by = cur.bm[2 * x + 1];
            const cx = cur.am[2 * y];
            const cy = cur.am[2 * y + 1];
            const lax = Math.log2(Math.hypot(ax, ay)) + cur.ae[x];
            const lay = Math.log2(Math.hypot(cx, cy)) + cur.ae[y];
            const lbx = Math.log2(Math.hypot(bx, by)) + cur.be[x];
            const ux = cur.dm[2 * x];
            const uy = cur.dm[2 * x + 1];
            const vx = cur.dm[2 * y];
            const vy = cur.dm[2 * y + 1];
            const ldx = Math.log2(Math.hypot(ux, uy)) + cur.de[x];
            const ldy = Math.log2(Math.hypot(vx, vy)) + cur.de[y];
            // Dropped terms must stay below eps: 2 Dy Bx dc dz always, and 2 Dy Ax Dx dz^3 within the radius.
            const drop = lbx + log2dc - ry;
            const r =
                drop >= 0 || 1 + ldy + lbx + log2dc - lay > LOG2_EPS
                    ? -Infinity
                    : Math.min(
                          rx,
                          ry + Math.log2(1 - 2 ** drop) - lax - 0.33,
                          lax - ldx - 2,
                          0.5 * (LOG2_EPS + lay - 1 - ldy - ldx),
                      );
            if (!(r > NEVER)) {
                next.r[j] = NEVER;
                continue;
            }
            // D = Ay Dx + Dy Ax^2
            {
                const sr = ax * ax - ay * ay;
                const si = 2 * ax * ay;
                let dr = cx * ux - cy * uy;
                let di = cx * uy + cy * ux;
                const er = vx * sr - vy * si;
                const ei = vx * si + vy * sr;
                const e1 = cur.ae[y] + cur.de[x];
                const e2 = cur.de[y] + 2 * cur.ae[x];
                const E = Math.max(e1, e2);
                dr = dr * 2 ** (e1 - E) + er * 2 ** (e2 - E);
                di = di * 2 ** (e1 - E) + ei * 2 ** (e2 - E);
                const q = Math.floor(Math.log2(Math.max(Math.abs(dr), Math.abs(di)))) + 1;
                if (Number.isFinite(q)) {
                    next.dm[2 * j] = dr * 2 ** -q;
                    next.dm[2 * j + 1] = di * 2 ** -q;
                    next.de[j] = E + q;
                } else {
                    next.de[j] = E;
                }
            }
            // A = Ay Ax,  B = Ay Bx + By
            let mr = cx * ax - cy * ay;
            let mi = cx * ay + cy * ax;
            let e = cur.ae[x] + cur.ae[y];
            let s = Math.floor(Math.log2(Math.max(Math.abs(mr), Math.abs(mi)))) + 1;
            if (Number.isFinite(s)) {
                mr *= 2 ** -s;
                mi *= 2 ** -s;
                e += s;
            }
            next.am[2 * j] = mr;
            next.am[2 * j + 1] = mi;
            next.ae[j] = e;
            let br = cx * bx - cy * by;
            let bi = cx * by + cy * bx;
            const e1 = cur.ae[y] + cur.be[x];
            const e2 = cur.be[y];
            const E = Math.max(e1, e2);
            br = br * 2 ** (e1 - E) + cur.bm[2 * y] * 2 ** (e2 - E);
            bi = bi * 2 ** (e1 - E) + cur.bm[2 * y + 1] * 2 ** (e2 - E);
            s = Math.floor(Math.log2(Math.max(Math.abs(br), Math.abs(bi)))) + 1;
            if (Number.isFinite(s)) {
                br *= 2 ** -s;
                bi *= 2 ** -s;
                next.be[j] = E + s;
            } else {
                next.be[j] = E;
            }
            next.bm[2 * j] = br;
            next.bm[2 * j + 1] = bi;
            next.r[j] = r;
            any = true;
        }
        if (!any) break;
        levels.push(next);
        cur = next;
    }
    return levels;
}

function packTable(levels) {
    const top = levels.length - 1;
    let size = 0;
    const offsets = new Array(FIRST_LEVEL).fill(0);
    // one unusable entry after each level, so looking past its end finds nothing
    for (let k = FIRST_LEVEL; k <= top; k++) {
        offsets.push(size);
        size += levels[k].n + 1;
    }
    const coef = new Float32Array(4 * size);
    const square = new Float32Array(4 * size);
    const meta = new Float32Array(4 * size).fill(NEVER);
    for (let k = FIRST_LEVEL; k <= top; k++) {
        const l = levels[k];
        for (let j = 0, o = 4 * offsets[k]; j < l.n; j++, o += 4) {
            coef[o] = l.am[2 * j];
            coef[o + 1] = l.am[2 * j + 1];
            coef[o + 2] = l.bm[2 * j];
            coef[o + 3] = l.bm[2 * j + 1];
            meta[o] = l.ae[j];
            meta[o + 1] = l.bm[2 * j] === 0 && l.bm[2 * j + 1] === 0 ? NO_EXPONENT : l.be[j];
            meta[o + 2] = l.r[j];
            square[o] = l.dm[2 * j];
            square[o + 1] = l.dm[2 * j + 1];
            meta[o + 3] = l.dm[2 * j] === 0 && l.dm[2 * j + 1] === 0 ? NO_EXPONENT : l.de[j];
        }
    }
    return { coef, square, meta, offsets, top, first: levels[FIRST_LEVEL].r };
}
