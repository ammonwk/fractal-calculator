// Value, first and second derivatives of the formula in double precision, plus a running bound on
// how much cancellation the z-derivative went through. The orbit builder uses the second
// derivatives to know how far a linear step can be trusted, and the bound to know when the first
// derivative has to be redone at full precision.
import { C } from './formula.js';

const ZERO = [0, 0], ONE = [1, 0];
const isZero = (a) => a[0] === 0 && a[1] === 0;
const mul = (a, b) => (isZero(a) || isZero(b) ? ZERO : C.mul(a, b));
const add = (a, b) => (isZero(a) ? b : isZero(b) ? a : C.add(a, b));
const scale = (a, s) => [a[0] * s, a[1] * s];

export function jet(program, z, c) {
    const J = new Array(program.nodes.length);
    program.nodes.forEach((n, i) => {
        const a = J[n.a], b = J[n.b];
        let r;
        switch (n.op) {
            case 'z': r = { v: z, z: ONE, c: ZERO, zz: ZERO, zc: ZERO, cc: ZERO, mv: C.abs(z), m: 1 }; break;
            case 'c': r = { v: c, z: ZERO, c: ONE, zz: ZERO, zc: ZERO, cc: ZERO, mv: C.abs(c), m: 0 }; break;
            case 'const': { const v = program.consts[n.k].value; r = { v, z: ZERO, c: ZERO, zz: ZERO, zc: ZERO, cc: ZERO, mv: C.abs(v), m: 0 }; break; }
            case 'add': case 'sub': {
                const f = n.op === 'add' ? add : (x, y) => (isZero(y) ? x : C.sub(x, y));
                r = { v: f(a.v, b.v), z: f(a.z, b.z), c: f(a.c, b.c), zz: f(a.zz, b.zz), zc: f(a.zc, b.zc), cc: f(a.cc, b.cc), mv: a.mv + b.mv, m: a.m + b.m };
                break;
            }
            case 'mul': r = {
                v: mul(a.v, b.v), z: add(mul(a.z, b.v), mul(a.v, b.z)), c: add(mul(a.c, b.v), mul(a.v, b.c)),
                zz: add(add(mul(a.zz, b.v), scale(mul(a.z, b.z), 2)), mul(a.v, b.zz)),
                zc: add(add(mul(a.zc, b.v), mul(a.z, b.c)), add(mul(a.c, b.z), mul(a.v, b.zc))),
                cc: add(add(mul(a.cc, b.v), scale(mul(a.c, b.c), 2)), mul(a.v, b.cc)),
                mv: a.mv * b.mv, m: a.m * b.mv + a.mv * b.m,
            }; break;
            case 'div': {
                const q = C.div(a.v, b.v), over = (x) => C.div(x, b.v), minus = (x, y) => C.sub(x, y);
                const qz = over(minus(a.z, mul(q, b.z))), qc = over(minus(a.c, mul(q, b.c))), ib = 1 / C.abs(b.v);
                r = {
                    v: q, z: qz, c: qc,
                    zz: over(minus(minus(a.zz, scale(mul(qz, b.z), 2)), mul(q, b.zz))),
                    zc: over(minus(minus(a.zc, add(mul(qz, b.c), mul(qc, b.z))), mul(q, b.zc))),
                    cc: over(minus(minus(a.cc, scale(mul(qc, b.c), 2)), mul(q, b.cc))),
                    mv: a.mv * ib, m: (a.m + C.abs(q) * b.m) * ib * Math.max(1, b.mv * ib),
                };
                break;
            }
            default: {
                let v, g, h;                    // value, g'(a), g''(a)
                switch (n.op) {
                    case 'neg': v = C.neg(a.v); g = [-1, 0]; h = ZERO; break;
                    case 'sqr': v = C.mul(a.v, a.v); g = scale(a.v, 2); h = [2, 0]; break;
                    case 'exp': v = g = h = C.exp(a.v); break;
                    case 'log': v = C.log(a.v); g = C.div(ONE, a.v); h = C.neg(C.mul(g, g)); break;
                    case 'sin': v = C.sin(a.v); g = C.cos(a.v); h = C.neg(v); break;
                    case 'cos': v = C.cos(a.v); g = C.neg(C.sin(a.v)); h = C.neg(v); break;
                    case 'sqrt': v = C.sqrt(a.v); g = C.div([0.5, 0], v); h = C.div(scale(g, -0.5), a.v); break;
                    case 'pow': v = C.pow(a.v, b.v); g = C.div(mul(b.v, v), a.v); h = C.div(mul(C.sub(b.v, ONE), g), a.v); break;
                    default: throw new Error(`no jet for ${n.op}`);
                }
                r = {
                    v, z: mul(g, a.z), c: mul(g, a.c),
                    zz: add(mul(g, a.zz), mul(h, mul(a.z, a.z))),
                    zc: add(mul(g, a.zc), mul(h, mul(a.z, a.c))),
                    cc: add(mul(g, a.cc), mul(h, mul(a.c, a.c))),
                    mv: Math.max(C.abs(v), n.op === 'neg' || n.op === 'sqr' ? a.mv * C.abs(g) : 0),
                    m: (C.abs(g) + C.abs(h) * a.mv) * a.m,
                };
            }
        }
        J[i] = r;
    });
    return J[program.root];
}
