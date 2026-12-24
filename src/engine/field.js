// Escape counts on the CPU, at any depth and for any formula: the scout's eyes. Like the shaders it
// follows each point's difference from an exact reference orbit, but in doubles, one point at a time.
import { C } from './formula.js';
import { jet } from './jets.js';
import { OrbitBuilder } from './orbit.js';

const POWERS = Float64Array.from({ length: 2200 }, (_, i) => 2 ** (i - 1100));
const p2 = (e) => (e < -1099 ? 0 : e > 1023 ? Infinity : POWERS[e + 1100]);
/** x 2^e, also when 2^e alone would be out of range. */
const by2 = (x, e) => {
    if (e > -1000 && e < 1000) return x * POWERS[e + 1100];
    if (x === 0 || e < -2100) return 0;
    const h = e >> 1;
    return x * p2(h) * p2(e - h);
};

const NOTHING = -1e29; // log2 of a difference of zero
const TURNS = 1500; // steps and jumps after which a point counts as inside

// Each rule gives [f(a + da, b + db) - f(a, b)] without subtracting nearly equal numbers. v is f(a, b).
const { add, sub, mul, div, neg } = C;
const plus1 = (u) => [1 + u[0], u[1]];
const expm1 = ([x, y]) => {
    const e = Math.expm1(x);
    const s = Math.sin(y / 2);
    return [e * Math.cos(y) - 2 * s * s, (e + 1) * Math.sin(y)];
};
const dlog = (a, da, v) => {
    const u = div(da, a);
    const im = Math.atan2(...plus1(u).reverse());
    const end = v[1] + im;
    // the logarithm jumps where the plane is cut
    return [
        0.5 * Math.log1p(2 * u[0] + u[0] * u[0] + u[1] * u[1]),
        im - (end > Math.PI ? 2 * Math.PI : end <= -Math.PI ? -2 * Math.PI : 0),
    ];
};
const half = (a, da) => [[a[0] + da[0] / 2, a[1] + da[1] / 2], C.sin([da[0] / 2, da[1] / 2])];
const DIFF = {
    neg: (v, a, da) => neg(da),
    conj: (v, a, da) => [da[0], -da[1]],
    re: (v, a, da) => [da[0], 0],
    im: (v, a, da) => [da[1], 0],
    sqr: (v, a, da) => mul([2 * a[0] + da[0], 2 * a[1] + da[1]], da),
    abs: (v, a, da) => {
        const w = v[0] + C.abs(add(a, da));
        return [w ? ((2 * a[0] + da[0]) * da[0] + (2 * a[1] + da[1]) * da[1]) / w : 0, 0];
    },
    exp: (v, a, da) => mul(v, expm1(da)),
    log: (v, a, da) => dlog(a, da, v),
    sin: (v, a, da) => {
        const [m, s] = half(a, da);
        return mul([2, 0], mul(C.cos(m), s));
    },
    cos: (v, a, da) => {
        const [m, s] = half(a, da);
        return mul([-2, 0], mul(C.sin(m), s));
    },
    sqrt: (v, a, da) => {
        const t = C.sqrt(add(a, da));
        return t[0] * v[0] + t[1] * v[1] > 0 ? div(da, add(t, v)) : sub(t, v);
    },
    add: (v, a, da, b, db) => add(da, db),
    sub: (v, a, da, b, db) => sub(da, db),
    mul: (v, a, da, b, db) => add(mul(da, add(b, db)), mul(a, db)),
    div: (v, a, da, b, db) => div(sub(da, mul(v, db)), add(b, db)),
    part: (v, a, da, b, db) => [(da[0] - v[0] * db[0]) / (b[0] + db[0]), (da[1] - v[1] * db[1]) / (b[1] + db[1])],
    pow: (v, a, da, b) => (a[0] === 0 && a[1] === 0 ? C.pow(da, b) : mul(v, expm1(mul(b, dlog(a, da, C.log(a)))))),
};
const VALUE = {
    ...C,
    conj: (a) => [a[0], -a[1]],
    re: (a) => [a[0], 0],
    im: (a) => [a[1], 0],
    abs: (a) => [C.abs(a), 0],
    sqr: (a) => mul(a, a),
    part: (a, b) => [a[0] / b[0], a[1] / b[1]],
};
const ZERO = [0, 0];

export class Field {
    /** job: as for OrbitBuilder. Samples are placed relative to its centre, in units of 2^unit. */
    constructor(job, unit) {
        const builder = new OrbitBuilder(job);
        const { program } = job;
        builder.run(Infinity);
        Object.assign(this, builder.finish(false), { program, unit: Math.round(unit), limit: job.maxIter });
        const { parts } = builder;
        this.x = Float64Array.from(parts.flatMap((p) => p.x));
        this.y = Float64Array.from(parts.flatMap((p) => p.y));
        this.c = parts.at(-1).c.map((v) => Number(v >> BigInt(Math.max(0, job.P - 1000))) / 2 ** Math.min(1000, job.P));
        this.r2 = job.radius ** 2;
        this.logs = [Math.log(job.radius), program.degree > 1.05 ? Math.log(program.degree) : 0];
        this.own = this.parts.at(-1);
        this.code = program.nodes.map((n) => ({
            op: n.op,
            a: n.a,
            b: n.b,
            rule: DIFF[n.op],
            value: n.op === 'const' ? program.consts[n.k].value : VALUE[n.op],
        }));
        for (const k of ['vx', 'vy', 'wx', 'wy']) this[k] = new Float64Array(program.nodes.length);
        // past the range of doubles, differences carry an exponent until they've grown into it
        this.deep = this.unit < -900;
    }

    /**
     * One step of the formula from orbit entry m for the difference (dx, dy) of a point whose own
     * offset is (cx, cy). Leaves the new difference in ux, uy. The common operations are written out
     * because this is where nearly all the time goes.
     */
    step(m, dx, dy, cx, cy) {
        const { code, vx, vy, wx, wy } = this;
        for (let i = 0; i < code.length; i++) {
            const { op, a, b, rule, value } = code[i];
            let x;
            let y;
            let p;
            let q;
            switch (op) {
                case 'z':
                    x = this.x[m];
                    y = this.y[m];
                    p = dx;
                    q = dy;
                    break;
                case 'c':
                    [x, y] = this.c;
                    p = cx;
                    q = cy;
                    break;
                case 'const':
                    [x, y] = value;
                    p = q = 0;
                    break;
                case 'add':
                    x = vx[a] + vx[b];
                    y = vy[a] + vy[b];
                    p = wx[a] + wx[b];
                    q = wy[a] + wy[b];
                    break;
                case 'sub':
                    x = vx[a] - vx[b];
                    y = vy[a] - vy[b];
                    p = wx[a] - wx[b];
                    q = wy[a] - wy[b];
                    break;
                case 'sqr': {
                    const ax = vx[a];
                    const ay = vy[a];
                    const s = 2 * ax + wx[a];
                    const t = 2 * ay + wy[a];
                    x = ax * ax - ay * ay;
                    y = 2 * ax * ay;
                    p = s * wx[a] - t * wy[a];
                    q = s * wy[a] + t * wx[a];
                    break;
                }
                case 'mul': {
                    const ax = vx[a];
                    const ay = vy[a];
                    const bx = vx[b];
                    const by = vy[b];
                    const s = bx + wx[b];
                    const t = by + wy[b];
                    x = ax * bx - ay * by;
                    y = ax * by + ay * bx;
                    p = wx[a] * s - wy[a] * t + ax * wx[b] - ay * wy[b];
                    q = wx[a] * t + wy[a] * s + ax * wy[b] + ay * wx[b];
                    break;
                }
                default: {
                    const A = [vx[a], vy[a]];
                    const B = b === undefined ? null : [vx[b], vy[b]];
                    [x, y] = value(A, B);
                    [p, q] = rule([x, y], A, [wx[a], wy[a]], B, B && [wx[b], wy[b]]);
                }
            }
            vx[i] = x;
            vy[i] = y;
            wx[i] = p;
            wy[i] = q;
        }
        this.ux = wx[this.program.root];
        this.uy = wy[this.program.root];
    }

    /**
     * Smooth escape count of the point at (gx, gy); Infinity if it doesn't escape. With `watch`, calls
     * watch(n, z, dz) whenever the orbit passes close to the critical point, z being how far from it and
     * dz how that moves with the point.
     */
    count(gx, gy, watch = null) {
        const { x: X, y: Y, levels, single: s0, unit, limit, r2, own, parts, program } = this;
        const julia = program.julia;
        const zero = parts[0];
        let E = this.deep ? unit : 0;
        let part = own;
        let m = own.start;
        let n = 0;
        const g = p2(unit);
        const dc = julia ? ZERO : [gx * g, gy * g];
        let wx = julia ? gx * p2(unit - E) : 0;
        let wy = julia ? gy * p2(unit - E) : 0;
        let oldX = NaN;
        let oldY = NaN;
        let check = 16;
        let vx = watch && julia ? p2(unit - E) : 0;
        let vy = 0;
        for (let turn = 0; turn < TURNS && n < limit; turn++) {
            let k = -1;
            let j = 0;
            let l = null;
            // no difference at all is still more than what a jump that's never allowed asks for
            const size = Math.max(NOTHING, Math.log2(Math.max(Math.abs(wx), Math.abs(wy))) + E + 0.5);
            if (levels.length && m > 0 && m < part.end) {
                // the longest jump that starts here and is still accurate at this distance
                for (let q = 0; q < levels.length; q++) {
                    if ((m - 1) & ((1 << q) - 1)) break;
                    const i = (m - 1) >> q;
                    if (i >= levels[q].n || !(levels[q].r[i] > size) || m + (1 << q) > part.end) break;
                    k = q;
                    j = i;
                }
            }
            if (k >= 0) {
                l = levels[k];
            } else if (E < 0 && s0) {
                l = s0;
                j = m;
            }
            if (l) {
                const ax = l.am[2 * j];
                const ay = l.am[2 * j + 1];
                const qx = l.dm[2 * j];
                const qy = l.dm[2 * j + 1];
                // Written with a new exponent straight away, as one jump can grow a difference beyond any double.
                const K =
                    E < 0 ? Math.max(0, Math.min(-E, Math.ceil(Math.max(l.ae[j] + size - E, l.be[j] + unit - E)))) : 0;
                // A w, then D w^2 with half of D's exponent on each w: on a long jump D is huge and w tiny
                const ea = l.ae[j] - K;
                const aw = by2(wx, ea);
                const av = by2(wy, ea);
                const q = l.de[j] + E - K;
                const h = q >> 1;
                const sx = by2(wx, h);
                const sy = by2(wy, h);
                const odd = q - 2 * h + 1;
                const w2x = (sx * sx - sy * sy) * odd;
                const w2y = 2 * sx * sy * odd;
                const eb = l.be[j] + unit - E - K;
                let nx = ax * aw - ay * av + qx * w2x - qy * w2y;
                let ny = ax * av + ay * aw + qx * w2y + qy * w2x;
                if (!julia) {
                    const px = by2(gx, eb);
                    const py = by2(gy, eb);
                    const bx = l.bm[2 * j];
                    const by = l.bm[2 * j + 1];
                    nx += bx * px - by * py;
                    ny += bx * py + by * px;
                }
                if (watch) {
                    const ux = by2(wx, q + 1);
                    const uy = by2(wy, q + 1);
                    const a1 = by2(vx, ea);
                    const a2 = by2(vy, ea);
                    const dx = qx * ux - qy * uy;
                    const dy = qx * uy + qy * ux;
                    [vx, vy] = [ax * a1 - ay * a2 + dx * vx - dy * vy, ax * a2 + ay * a1 + dx * vy + dy * vx];
                    if (!julia) {
                        vx += by2(l.bm[2 * j], eb);
                        vy += by2(l.bm[2 * j + 1], eb);
                    }
                }
                E += K;
                wx = nx;
                wy = ny;
                const len = k >= 0 ? 1 << k : 1;
                m += len;
                n += len;
            } else {
                if (E < 0) return Infinity; // no table to cross this depth with
                if (watch) {
                    const d = jet(program, [X[m] + wx, Y[m] + wy], [this.c[0] + dc[0], this.c[1] + dc[1]]);
                    [vx, vy] = add(mul(d.z, [vx, vy]), julia ? ZERO : mul(d.c, [g, 0]));
                }
                this.step(m, wx, wy, dc[0], dc[1]);
                wx = this.ux;
                wy = this.uy;
                m++;
                n++;
            }
            const f = p2(E);
            const dx = wx * f;
            const dy = wy * f;
            const zx = X[m] + dx;
            const zy = Y[m] + dy;
            const zz = zx * zx + zy * zy;
            if (!(zz <= r2)) {
                const [lnR, lnD] = this.logs;
                return zz < Infinity && lnD ? n - Math.log(Math.log(zz) / 2 / lnR) / lnD : n;
            }
            if (watch) {
                const far = [zx - this.critical[0], zy - this.critical[1]];
                // no jump can skip such a passage: it's where the formula folds the plane
                if (Math.hypot(...far) < 2 * Math.hypot(dx, dy) && watch(n, far, [vx * f, vy * f])) return n;
            }
            // back where it was a while ago: it's on a cycle for good, unless only the reference is
            if (Math.abs(zx - oldX) + Math.abs(zy - oldY) < 1e-13 && dx * dx + dy * dy > 1e-12 * zz) return Infinity;
            if (turn === check) {
                oldX = zx;
                oldY = zy;
                check *= 2;
            }
            if (m === part.end && part.loop >= 0) {
                m = part.loop;
                if (zz >= dx * dx + dy * dy) continue;
            }
            if (m === part.end || zz < dx * dx + dy * dy) {
                vx *= f;
                vy *= f;
                wx = zx;
                wy = zy;
                E = 0;
                part = zero;
                m = 0;
            }
        }
        return Infinity;
    }

    /**
     * Where f_z = 0. Around it the formula folds the plane in two, and everything symmetric about these
     * pictures comes from orbits that pass through here. Null if there's no such point nearby.
     */
    get critical() {
        if (this.fold !== undefined) return this.fold;
        this.fold = null;
        for (const from of [
            [0, 0],
            [0.01, 0.02],
            [-0.5, 0.1],
            [0.5, -0.1],
        ]) {
            let z = from;
            for (let i = 0; i < 40; i++) {
                const d = jet(this.program, z, this.c);
                const s = div(d.z, d.zz);
                const size = C.abs(s);
                if (d.z[0] === 0 && d.z[1] === 0) {
                    this.fold = z;
                    break;
                }
                if (!(size < 10)) break;
                z = sub(z, s);
                if (size < 1e-15) {
                    this.fold = z;
                    break;
                }
            }
            if (this.fold) break;
        }
        return this.fold;
    }

    /**
     * Points near (gx, gy) whose orbit goes exactly through the critical point. These sit at the heart
     * of the tiny copies of the set and of the symmetric patterns around them.
     */
    centres(gx, gy, within) {
        const found = [];
        let least = Infinity;
        if (!this.program.analytic || !this.critical) return found;
        this.count(gx, gy, (n, z, dz) => {
            const size = C.abs(z);
            if (size < least && n > 1) {
                least = size;
                const s = div(z, dz);
                if (C.abs(s) < within) found.push({ n, x: gx - s[0], y: gy - s[1] });
            }
        });
        return found.filter((q) => {
            for (let i = 0, last = within; i < 8; i++) {
                let s = null;
                this.count(q.x, q.y, (n, z, dz) => {
                    if (n === q.n) s = div(z, dz);
                    return n >= q.n;
                });
                const far = s ? C.abs(s) : NaN;
                if (!(far <= last)) return i > 2 && last < within * 2 ** -30;
                q.x -= s[0];
                q.y -= s[1];
                last = far;
                if (far < within * 2 ** -44) return true;
            }
            return true;
        });
    }
}
