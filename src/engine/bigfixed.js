// Arbitrary-precision complex arithmetic on BigInt. A value v at precision P means v / 2^P.

const abs = (v) => (v < 0n ? -v : v);

export function bitLength(v) {
    if (v < 0n) v = -v;
    if (v === 0n) return 0;
    const hex = v.toString(16);
    return (hex.length - 1) * 4 + (32 - Math.clz32(parseInt(hex[0], 16)));
}

export const shift = (v, n) => (n >= 0 ? v << BigInt(n) : v >> BigInt(-n));

/** Exact conversion of a double times 2^e2. */
export function fromNumber(x, P, e2 = 0) {
    if (x === 0 || !Number.isFinite(x)) return 0n;
    let e = Math.floor(Math.log2(Math.abs(x))) - 52;
    if (e < -1022) e = -1022;
    let m = x / 2 ** e;
    while (!Number.isInteger(m)) {
        m *= 2;
        e--;
    }
    return shift(BigInt(m), P + e + e2);
}

/** {m, e} with value = m * 2^e and |m| in [0.5, 1); zero is {m: 0, e: -Infinity}. */
export function toFloatExp(v, P) {
    if (v === 0n) return { m: 0, e: -Infinity };
    const bits = bitLength(v);
    const drop = bits - 60;
    return { m: Number(drop > 0 ? v >> BigInt(drop) : v) / 2 ** (drop > 0 ? 60 : bits), e: bits - P };
}

export function toNumber(v, P) {
    if (P <= 900) return Number(v) / 2 ** P;
    const x = Number(v >> BigInt(P - 500)) / 2 ** 500;
    if (Math.abs(x) > 1e-120) return x;
    const f = toFloatExp(v, P);
    return f.m === 0 || f.e < -1070 ? 0 : f.m * 2 ** f.e;
}

export function fromDecimal(text, P) {
    const m = String(text)
        .trim()
        .match(/^([+-]?)(\d*)\.?(\d*)(?:[eE]([+-]?\d+))?$/);
    if (!m || (!m[2] && !m[3])) throw new Error(`Bad number: ${text}`);
    const digits = BigInt(m[2] + m[3] || '0');
    const p10 = Number(m[4] || 0) - m[3].length;
    const v = p10 >= 0 ? (digits * 10n ** BigInt(p10)) << BigInt(P) : (digits << BigInt(P)) / 10n ** BigInt(-p10);
    return m[1] === '-' ? -v : v;
}

export function toDecimal(v, P, digits) {
    const neg = v < 0n;
    const a = abs(v);
    const scale = 10n ** BigInt(digits);
    const r = (a * scale + (1n << BigInt(P - 1))) >> BigInt(P);
    const s = r.toString().padStart(digits + 1, '0');
    const out = `${s.slice(0, s.length - digits)}.${s.slice(s.length - digits)}`.replace(/\.?0+$/, '');
    return neg && r !== 0n ? `-${out}` : out;
}

export class Escaped extends Error {}

function isqrt(n) {
    if (n <= 0n) return 0n;
    const bits = bitLength(n);
    if (bits < 100) {
        let r = BigInt(Math.floor(Math.sqrt(Number(n))));
        while (r * r > n) r--;
        while ((r + 1n) * (r + 1n) <= n) r++;
        return r;
    }
    const drop = BigInt((bits - 100) & ~1);
    let x = BigInt(Math.floor(Math.sqrt(Number(n >> drop)))) << (drop / 2n);
    for (;;) {
        const y = (x + n / x) >> 1n;
        if (abs(y - x) <= 1n) return y;
        x = y;
    }
}

/** Complex functions at a fixed precision. */
export class BigContext {
    constructor(P) {
        this.P = P;
        this.p = BigInt(P);
        this.one = 1n << this.p;
        this.halvings = Math.max(4, Math.round(Math.sqrt(P) / 2));
        this.W = P + 48 + 2 * this.halvings; // working precision of the series
        this.w = BigInt(this.W);
    }

    num(x) {
        return fromNumber(x, this.P);
    }
    complex(a) {
        return [this.num(a[0]), this.num(a[1])];
    }
    mulr(a, b) {
        return (a * b) >> this.p;
    }
    divr(a, b) {
        if (b === 0n) throw new Escaped();
        return (a << this.p) / b;
    }

    mul(a, b) {
        const { p } = this;
        return [(a[0] * b[0] - a[1] * b[1]) >> p, (a[0] * b[1] + a[1] * b[0]) >> p];
    }
    sqr(a) {
        const { p } = this;
        return [((a[0] + a[1]) * (a[0] - a[1])) >> p, (a[0] * a[1]) >> (p - 1n)];
    }
    div(a, b) {
        const d = b[0] * b[0] + b[1] * b[1];
        if (d === 0n) throw new Escaped();
        const { p } = this;
        return [((a[0] * b[0] + a[1] * b[1]) << p) / d, ((a[1] * b[0] - a[0] * b[1]) << p) / d];
    }

    constants() {
        if (this.k) return this.k;
        const w = this.w + 64n;
        const one = 1n << w;
        const atanInv = (n) => {
            let t = one / n;
            let s = 0n;
            let k = 1n;
            let sign = 1n;
            const n2 = n * n;
            while (t) {
                s += (sign * t) / k;
                t /= n2;
                k += 2n;
                sign = -sign;
            }
            return s;
        };
        let t = one / 3n;
        let ln2 = 0n;
        let k = 1n;
        while (t) {
            ln2 += t / k;
            t /= 9n;
            k += 2n;
        }
        this.k = { ln2: (2n * ln2) >> 64n, halfPi: (8n * atanInv(5n) - 2n * atanInv(239n)) >> 64n };
        return this.k;
    }

    expr(x) {
        if (x > this.one * 4000n) throw new Escaped();
        const { w, W, P } = this;
        const { ln2 } = this.constants();
        const xw = x << BigInt(W - P);
        const k = (xw + (ln2 >> 1n)) / ln2 - (xw + (ln2 >> 1n) < 0n ? 1n : 0n);
        const h = BigInt(this.halvings);
        const r = (xw - k * ln2) >> h;
        // expm1 by series, then square back up without losing the small part
        let s = r;
        let t = r;
        let n = 2n;
        while (t !== 0n && t !== -1n) {
            t = ((t * r) >> w) / n;
            s += t;
            n++;
        }
        for (let i = 0; i < this.halvings; i++) s = (s << 1n) + ((s * s) >> w);
        return shift(s + (1n << w), P - W + Number(k));
    }

    sincos(x) {
        const { w, W, P } = this;
        const { halfPi } = this.constants();
        const xw = x << BigInt(W - P);
        let q = (2n * xw + halfPi) / (2n * halfPi);
        if (2n * xw + halfPi < 0n) q -= 1n;
        const r = (xw - q * halfPi) >> BigInt(this.halvings);
        const r2 = (r * r) >> w;
        let s = r;
        let t = r;
        let k = 2n;
        while (t !== 0n && t !== -1n) {
            t = -((t * r2) >> w) / (k * (k + 1n));
            s += t;
            k += 2n;
        }
        let c = 0n;
        t = 1n << w;
        k = 1n;
        do {
            t = -((t * r2) >> w) / (k * (k + 1n));
            c += t;
            k += 2n;
        } while (t !== 0n && t !== -1n);
        // c holds cos - 1
        for (let i = 0; i < this.halvings; i++) {
            s = (s << 1n) + ((s * c) >> (w - 1n));
            c = ((c * c) >> (w - 1n)) + (c << 2n);
        }
        const back = BigInt(W - P);
        const cos = (c + (1n << w)) >> back;
        const sin = s >> back;
        switch (Number(((q % 4n) + 4n) % 4n)) {
            case 0:
                return [sin, cos];
            case 1:
                return [cos, -sin];
            case 2:
                return [-sin, -cos];
            default:
                return [-cos, sin];
        }
    }

    logr(x) {
        if (x <= 0n) throw new Escaped();
        const f = toFloatExp(x, this.P);
        let y = this.num(Math.log(f.m) + f.e * Math.LN2);
        for (let bits = 48; bits < this.P + 8; bits *= 3) {
            const e = this.expr(y);
            y += ((x - e) << (this.p + 1n)) / (x + e);
        }
        return y;
    }

    atan2(y, x) {
        const r = isqrt(x * x + y * y);
        if (r === 0n) return 0n;
        const fx = toFloatExp(x, this.P);
        const fy = toFloatExp(y, this.P);
        const e = Math.max(fx.e, fy.e);
        let t = this.num(Math.atan2(fy.m * 2 ** (fy.e - e) || 0, fx.m * 2 ** (fx.e - e) || 0));
        for (let bits = 48; bits < this.P + 8; bits *= 3) {
            const [s, c] = this.sincos(t);
            const d = (y * c - x * s) / r;
            t += d + this.mulr(this.mulr(d, d), d) / 6n;
        }
        return t;
    }

    exp(a) {
        const e = this.expr(a[0]);
        if (a[1] === 0n) return [e, 0n];
        const [s, c] = this.sincos(a[1]);
        return [this.mulr(e, c), this.mulr(e, s)];
    }
    log(a) {
        const m2 = this.mulr(a[0], a[0]) + this.mulr(a[1], a[1]);
        if (m2 === 0n) throw new Escaped();
        return [this.logr(m2) >> 1n, this.atan2(a[1], a[0])];
    }
    coshsinh(y) {
        const e = this.expr(abs(y));
        const i = (this.one * this.one) / e;
        const sh = (e - i) >> 1n;
        return [(e + i) >> 1n, y < 0n ? -sh : sh];
    }
    sin(a) {
        const [s, c] = this.sincos(a[0]);
        if (a[1] === 0n) return [s, 0n];
        const [ch, sh] = this.coshsinh(a[1]);
        return [this.mulr(s, ch), this.mulr(c, sh)];
    }
    cos(a) {
        const [s, c] = this.sincos(a[0]);
        if (a[1] === 0n) return [c, 0n];
        const [ch, sh] = this.coshsinh(a[1]);
        return [this.mulr(c, ch), -this.mulr(s, sh)];
    }
    absv(a) {
        return isqrt(a[0] * a[0] + a[1] * a[1]);
    }
    sqrt(a) {
        const r = this.absv(a);
        if (r === 0n) return [0n, 0n];
        const big = isqrt(((r + abs(a[0])) << this.p) >> 1n);
        const small = (abs(a[1]) << this.p) / (2n * big);
        const [re, im] = a[0] >= 0n ? [big, small] : [small, big];
        return [re, a[1] < 0n ? -im : im];
    }
    pow(a, q) {
        if (a[0] === 0n && a[1] === 0n) {
            if (q[0] > 0n) return [0n, 0n];
            throw new Escaped();
        }
        return this.exp(this.mul(q, this.log(a)));
    }
}

const OPS = {
    add: (_, a, b) => [a[0] + b[0], a[1] + b[1]],
    sub: (_, a, b) => [a[0] - b[0], a[1] - b[1]],
    neg: (_, a) => [-a[0], -a[1]],
    mul: (k, a, b) => k.mul(a, b),
    div: (k, a, b) => k.div(a, b),
    part: (k, a, b) => [k.divr(a[0], b[0]), k.divr(a[1], b[1])],
    sqr: (k, a) => k.sqr(a),
    exp: (k, a) => k.exp(a),
    log: (k, a) => k.log(a),
    sin: (k, a) => k.sin(a),
    cos: (k, a) => k.cos(a),
    sqrt: (k, a) => k.sqrt(a),
    pow: (k, a, b) => k.pow(a, b),
    abs: (k, a) => [k.absv(a), 0n],
    conj: (_, a) => [a[0], -a[1]],
    re: (_, a) => [a[0], 0n],
    im: (_, a) => [a[1], 0n],
};

/** Returns step(z) = f(z, c) at full precision, with the parts that only depend on c computed once. */
export function bigEvaluator(program, ctx, c) {
    const { nodes, consts, root } = program;
    const v = new Array(nodes.length);
    const live = [];
    nodes.forEach((n, i) => {
        if (n.op === 'z') return;
        if (n.op === 'c') v[i] = c;
        else if (n.op === 'const') v[i] = ctx.complex(consts[n.k].value);
        else if (!(n.dep & 1)) v[i] = OPS[n.op](ctx, v[n.a], v[n.b]);
        else live.push([OPS[n.op], n.a, n.b, i]);
    });
    const zi = nodes.findIndex((n) => n.op === 'z');
    return (z) => {
        if (zi >= 0) v[zi] = z;
        for (const [f, a, b, i] of live) v[i] = f(ctx, v[a], v[b]);
        return v[root];
    };
}

/** First derivatives (df/dz, df/dc) at full precision, for points where doubles would cancel. */
export function bigDerivative(program, ctx, z, c) {
    const { nodes, consts, root } = program;
    const zero = [0n, 0n];
    const one = [ctx.one, 0n];
    const v = [];
    const dz = [];
    const dc = [];
    const add = OPS.add;
    const sub = OPS.sub;
    const mul = (a, b) => ((a[0] === 0n && a[1] === 0n) || (b[0] === 0n && b[1] === 0n) ? zero : ctx.mul(a, b));
    nodes.forEach((n, i) => {
        const a = v[n.a];
        const b = v[n.b];
        if (n.op === 'z') {
            v[i] = z;
            dz[i] = one;
            dc[i] = zero;
            return;
        }
        if (n.op === 'c') {
            v[i] = c;
            dz[i] = zero;
            dc[i] = one;
            return;
        }
        if (n.op === 'const') {
            v[i] = ctx.complex(consts[n.k].value);
            dz[i] = dc[i] = zero;
            return;
        }
        v[i] = OPS[n.op](ctx, a, b);
        const both = (f) => {
            dz[i] = f(dz[n.a], dz[n.b]);
            dc[i] = f(dc[n.a], dc[n.b]);
        };
        switch (n.op) {
            case 'add':
                both((x, y) => add(0, x, y));
                break;
            case 'sub':
                both((x, y) => sub(0, x, y));
                break;
            case 'neg':
                both((x) => [-x[0], -x[1]]);
                break;
            case 'mul':
                both((x, y) => add(0, mul(x, b), mul(a, y)));
                break;
            case 'div':
                both((x, y) => ctx.div(sub(0, x, mul(v[i], y)), b));
                break;
            default: {
                let g;
                if (n.op === 'sqr') {
                    g = [a[0] << 1n, a[1] << 1n];
                } else if (n.op === 'exp') {
                    g = v[i];
                } else if (n.op === 'log') {
                    g = ctx.div(one, a);
                } else if (n.op === 'sin') {
                    g = ctx.cos(a);
                } else if (n.op === 'cos') {
                    const s = ctx.sin(a);
                    g = [-s[0], -s[1]];
                } else if (n.op === 'sqrt') {
                    g = ctx.div(one, [v[i][0] << 1n, v[i][1] << 1n]);
                } else if (n.op === 'pow') {
                    g = mul(b, ctx.div(v[i], a));
                } else {
                    throw new Error(`no derivative for ${n.op}`);
                }
                both((x) => mul(g, x));
            }
        }
    });
    return [dz[root], dc[root]];
}
