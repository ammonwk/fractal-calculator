// Value and derivatives of the formula in double precision (up to third order in z, second with c), plus a running bound on
// how much cancellation the z-derivative went through. The orbit builder uses the higher
// derivatives to know how far a quadratic step can be trusted, and the bound to know when the first
// derivative has to be redone at full precision.
import { C } from './formula.js';

const ZERO = [0, 0];
const ONE = [1, 0];
const isZero = (a) => a[0] === 0 && a[1] === 0;
const mul = (a, b) => (isZero(a) || isZero(b) ? ZERO : C.mul(a, b));
const add = (a, b) => (isZero(a) ? b : isZero(b) ? a : C.add(a, b));
const scale = (a, s) => [a[0] * s, a[1] * s];

/** Every node's jet, for callers that need to know where cancellation happened. */
export function jetNodes(program, z, c) {
    const J = new Array(program.nodes.length);
    program.nodes.forEach((n, i) => {
        const a = J[n.a];
        const b = J[n.b];
        let r;
        switch (n.op) {
            case 'z':
                r = { v: z, z: ONE, c: ZERO, zz: ZERO, zzz: ZERO, zc: ZERO, cc: ZERO, mv: C.abs(z), m: 1 };
                break;
            case 'c':
                r = { v: c, z: ZERO, c: ONE, zz: ZERO, zzz: ZERO, zc: ZERO, cc: ZERO, mv: C.abs(c), m: 0 };
                break;
            case 'const': {
                const v = program.consts[n.k].value;
                r = { v, z: ZERO, c: ZERO, zz: ZERO, zzz: ZERO, zc: ZERO, cc: ZERO, mv: C.abs(v), m: 0 };
                break;
            }
            case 'add':
            case 'sub': {
                const f = n.op === 'add' ? add : (x, y) => (isZero(y) ? x : C.sub(x, y));
                r = {
                    v: f(a.v, b.v),
                    z: f(a.z, b.z),
                    c: f(a.c, b.c),
                    zz: f(a.zz, b.zz),
                    zzz: f(a.zzz, b.zzz),
                    zc: f(a.zc, b.zc),
                    cc: f(a.cc, b.cc),
                    mv: a.mv + b.mv,
                    m: a.m + b.m,
                };
                break;
            }
            case 'mul':
                r = {
                    v: mul(a.v, b.v),
                    z: add(mul(a.z, b.v), mul(a.v, b.z)),
                    c: add(mul(a.c, b.v), mul(a.v, b.c)),
                    zz: add(add(mul(a.zz, b.v), scale(mul(a.z, b.z), 2)), mul(a.v, b.zz)),
                    zzz: add(add(mul(a.zzz, b.v), mul(a.v, b.zzz)), scale(add(mul(a.zz, b.z), mul(a.z, b.zz)), 3)),
                    zc: add(add(mul(a.zc, b.v), mul(a.z, b.c)), add(mul(a.c, b.z), mul(a.v, b.zc))),
                    cc: add(add(mul(a.cc, b.v), scale(mul(a.c, b.c), 2)), mul(a.v, b.cc)),
                    mv: a.mv * b.mv,
                    m: a.m * b.mv + a.mv * b.m,
                };
                break;
            case 'div': {
                const q = C.div(a.v, b.v);
                const over = (x) => C.div(x, b.v);
                const minus = (x, y) => C.sub(x, y);
                const qz = over(minus(a.z, mul(q, b.z)));
                const qc = over(minus(a.c, mul(q, b.c)));
                const ib = 1 / C.abs(b.v);
                const qzz = over(minus(minus(a.zz, scale(mul(qz, b.z), 2)), mul(q, b.zz)));
                r = {
                    v: q,
                    z: qz,
                    c: qc,
                    zz: qzz,
                    zzz: over(minus(minus(a.zzz, scale(add(mul(qzz, b.z), mul(qz, b.zz)), 3)), mul(q, b.zzz))),
                    zc: over(minus(minus(a.zc, add(mul(qz, b.c), mul(qc, b.z))), mul(q, b.zc))),
                    cc: over(minus(minus(a.cc, scale(mul(qc, b.c), 2)), mul(q, b.cc))),
                    mv: a.mv * ib,
                    m: (a.m + C.abs(q) * b.m) * ib * Math.max(1, b.mv * ib),
                };
                break;
            }
            default: {
                let v;
                let g;
                let h;
                let k; // value, g'(a), g''(a), g'''(a)
                switch (n.op) {
                    case 'neg':
                        v = C.neg(a.v);
                        g = [-1, 0];
                        h = k = ZERO;
                        break;
                    case 'sqr':
                        v = C.mul(a.v, a.v);
                        g = scale(a.v, 2);
                        h = [2, 0];
                        k = ZERO;
                        break;
                    case 'exp':
                        v = g = h = k = C.exp(a.v);
                        break;
                    case 'log':
                        v = C.log(a.v);
                        g = C.div(ONE, a.v);
                        h = C.neg(C.mul(g, g));
                        k = scale(C.mul(h, g), -2);
                        break;
                    case 'sin':
                        v = C.sin(a.v);
                        g = C.cos(a.v);
                        h = C.neg(v);
                        k = C.neg(g);
                        break;
                    case 'cos':
                        v = C.cos(a.v);
                        g = C.neg(C.sin(a.v));
                        h = C.neg(v);
                        k = C.neg(g);
                        break;
                    case 'sqrt':
                        v = C.sqrt(a.v);
                        g = C.div([0.5, 0], v);
                        h = C.div(scale(g, -0.5), a.v);
                        k = C.div(scale(h, -1.5), a.v);
                        break;
                    case 'pow':
                        v = C.pow(a.v, b.v);
                        g = C.div(mul(b.v, v), a.v);
                        h = C.div(mul(C.sub(b.v, ONE), g), a.v);
                        k = C.div(mul(C.sub(b.v, [2, 0]), h), a.v);
                        break;
                    default:
                        throw new Error(`no jet for ${n.op}`);
                }
                r = {
                    v,
                    z: mul(g, a.z),
                    c: mul(g, a.c),
                    zz: add(mul(g, a.zz), mul(h, mul(a.z, a.z))),
                    zzz: add(add(mul(g, a.zzz), scale(mul(h, mul(a.z, a.zz)), 3)), mul(k, mul(a.z, mul(a.z, a.z)))),
                    zc: add(mul(g, a.zc), mul(h, mul(a.z, a.c))),
                    cc: add(mul(g, a.cc), mul(h, mul(a.c, a.c))),
                    mv: Math.max(C.abs(v), n.op === 'neg' || n.op === 'sqr' ? a.mv * C.abs(g) : 0),
                    m: (C.abs(g) + C.abs(h) * a.mv) * a.m,
                };
            }
        }
        J[i] = r;
    });
    return J;
}

export function jet(program, z, c) {
    return jetNodes(program, z, c)[program.root];
}

// The formula's node values at a point, in double precision.
function valuesAt(program, z, c) {
    const { nodes, consts } = program;
    const v = new Array(nodes.length);
    nodes.forEach((n, i) => {
        const a = v[n.a];
        const b = v[n.b];
        switch (n.op) {
            case 'z':
                v[i] = z;
                break;
            case 'c':
                v[i] = c;
                break;
            case 'const':
                v[i] = consts[n.k].value;
                break;
            case 'add':
                v[i] = C.add(a, b);
                break;
            case 'sub':
                v[i] = C.sub(a, b);
                break;
            case 'mul':
                v[i] = C.mul(a, b);
                break;
            case 'div':
                v[i] = C.div(a, b);
                break;
            case 'part':
                v[i] = [a[0] / b[0], a[1] / b[1]];
                break;
            case 'neg':
                v[i] = C.neg(a);
                break;
            case 'sqr':
                v[i] = C.mul(a, a);
                break;
            case 'exp':
                v[i] = C.exp(a);
                break;
            case 'log':
                v[i] = C.log(a);
                break;
            case 'sin':
                v[i] = C.sin(a);
                break;
            case 'cos':
                v[i] = C.cos(a);
                break;
            case 'sqrt':
                v[i] = C.sqrt(a);
                break;
            case 'pow':
                v[i] = C.pow(a, b);
                break;
            case 'abs':
                v[i] = [C.abs(a), 0];
                break;
            case 'conj':
                v[i] = [a[0], -a[1]];
                break;
            case 're':
                v[i] = [a[0], 0];
                break;
            case 'im':
                v[i] = [a[1], 0];
                break;
            default:
                throw new Error(`no value for ${n.op}`);
        }
    });
    return v;
}

/**
 * Whether the formula's own node values come out materially different when its input is rounded to
 * the float32 a shader reference row holds. Near a pole of an inner fraction that rounding can be
 * amplified until the difference rules, which evaluate those nodes at the rounded value, are wrong.
 */
export function spoiled(program, z, c, J) {
    const zr = [Math.fround(z[0]), Math.fround(z[1])];
    if (zr[0] === z[0] && zr[1] === z[1]) return false;
    const v = valuesAt(program, zr, c);
    for (let i = 0; i < J.length; i++) {
        const t = J[i].v;
        const g = v[i];
        if (!t.every(Number.isFinite) || !g.every(Number.isFinite)) return true;
        const d = Math.hypot(g[0] - t[0], g[1] - t[1]);
        if (d === 0) continue;
        const s = Math.hypot(t[0], t[1]);
        if (s > 0 ? d > 2 ** -12 * s : d > 2 ** -12 * J[i].mv) return true;
    }
    return false;
}
