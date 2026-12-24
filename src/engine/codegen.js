// GLSL for one formula.
//
// `direct` evaluates f(z, c) as written. Floats run out of room for that after a few hundred times
// magnification, so deeper views never touch z itself: they iterate the pixel's *difference* from a
// precomputed reference orbit, d' = f(Z + d, C + dc) - f(Z, C). Each difference is stored as s * w
// with s a power of two, so its size can be 1e-1000 while w stays an ordinary float.
//
// Subtracting two nearby values would destroy the difference, so every operation has a rule that
// produces the output difference straight from the input differences. Per node:
//   total(i)   the scaled difference w
//   linear(i)  its first-order part     (total = linear + s * rest)
//   rest(i)    everything beyond first order
// Formulas with critical points away from 0 use `rest` plus exact derivatives from the CPU.

export const GLSL_MATH = `
vec2 cmul(vec2 a, vec2 b) { return vec2(a.x*b.x - a.y*b.y, a.x*b.y + a.y*b.x); }
vec2 csqr(vec2 a) { return vec2((a.x + a.y)*(a.x - a.y), 2.0*a.x*a.y); }
vec2 cdiv(vec2 a, vec2 b) {
  float k = max(abs(b.x), abs(b.y)); b /= k;
  return vec2(dot(a, b), a.y*b.x - a.x*b.y) / (dot(b, b) * k);
}
float mag(vec2 a) { float k = max(abs(a.x), abs(a.y)); return k == 0.0 ? 0.0 : k * length(a / k); }
vec2 cexp(vec2 a) { return exp(min(a.x, 88.0)) * vec2(cos(a.y), sin(a.y)); }
vec2 clog(vec2 a) {
  float k = max(abs(a.x), abs(a.y));
  return k == 0.0 ? vec2(-88.0, 0.0) : vec2(log(k) + 0.5*log(dot(a/k, a/k)), atan(a.y, a.x));
}
vec2 csin(vec2 a) { float y = clamp(a.y, -88.0, 88.0); return vec2(sin(a.x)*cosh(y), cos(a.x)*sinh(y)); }
vec2 ccos(vec2 a) { float y = clamp(a.y, -88.0, 88.0); return vec2(cos(a.x)*cosh(y), -sin(a.x)*sinh(y)); }
vec2 csqrt(vec2 a) {
  float r = mag(a);
  if (r == 0.0) return vec2(0.0);
  float b = sqrt(0.5*(r + abs(a.x))), q = 0.5*abs(a.y)/b;
  vec2 v = a.x >= 0.0 ? vec2(b, q) : vec2(q, b);
  return vec2(v.x, a.y < 0.0 ? -v.y : v.y);
}
vec2 cpow(vec2 a, vec2 p) { return a == vec2(0.0) ? (p.x > 0.0 ? vec2(0.0) : vec2(1e30, 0.0)) : cexp(cmul(p, clog(a))); }
`;

/** Statements computing f(z, c); `hoisted` go before the loop because they only depend on c. */
export function directCode(program) {
    const { nodes, consts, root } = program;
    const hoisted = [];
    const body = [];
    const name = nodes.map((n, i) =>
        n.op === 'z' ? 'z' : n.op === 'c' ? 'c' : n.op === 'const' ? `u_k[${n.k}]` : `t${i}`,
    );
    const real = (i) => nodes[i].op === 'const' && consts[nodes[i].k].real;
    const call = { sqr: 'csqr', exp: 'cexp', log: 'clog', sin: 'csin', cos: 'ccos', sqrt: 'csqrt' };
    nodes.forEach((n, i) => {
        const a = name[n.a];
        const b = name[n.b];
        let e;
        switch (n.op) {
            case 'z':
            case 'c':
            case 'const':
                return;
            case 'add':
                e = `${a} + ${b}`;
                break;
            case 'sub':
                e = `${a} - ${b}`;
                break;
            case 'mul':
                e = real(n.a) ? `${a}.x * ${b}` : `cmul(${a}, ${b})`;
                break;
            case 'div':
                e = `cdiv(${a}, ${b})`;
                break;
            case 'part':
                e = `${a} / ${b}`;
                break;
            case 'neg':
                e = `-${a}`;
                break;
            case 'pow':
                e = `cpow(${a}, ${b})`;
                break;
            case 'abs':
                e = `vec2(mag(${a}), 0.0)`;
                break;
            case 'conj':
                e = `vec2(${a}.x, -${a}.y)`;
                break;
            case 're':
                e = `vec2(${a}.x, 0.0)`;
                break;
            case 'im':
                e = `vec2(${a}.y, 0.0)`;
                break;
            default:
                e = `${call[n.op]}(${a})`;
        }
        (n.dep & 1 ? body : hoisted).push(`vec2 t${i} = ${e};`);
    });
    return { hoisted: hoisted.join('\n  '), body: body.join('\n    '), result: name[root] };
}

const DELTA_MATH = `
bool g_cut;
// Did the straight step from a to b cross the branch cut on the negative real axis?
void crossing(vec2 a, vec2 b) {
  if ((a.y < 0.0) != (b.y < 0.0)) { float h = a.y - b.y; if ((a.x*h + (b.x - a.x)*a.y) * sign(h) < 0.0) g_cut = true; }
}
bool small(vec2 x, float r) { return dot(x, x) < r*r; }
const vec2 ONE = vec2(1.0, 0.0);
vec2 phi1(vec2 x) { return small(x, 0.2) ? ONE + cmul(x, 0.5*ONE + cmul(x, ONE/6.0 + cmul(x, ONE/24.0 + cmul(x, ONE/120.0 + x/720.0)))) : cdiv(cexp(x) - ONE, x); }
vec2 phi2(vec2 x) { return small(x, 0.4) ? 0.5*ONE + cmul(x, ONE/6.0 + cmul(x, ONE/24.0 + cmul(x, ONE/120.0 + cmul(x, ONE/720.0 + x/5040.0)))) : cdiv(cexp(x) - ONE - x, csqr(x)); }
vec2 sinc(vec2 x) { vec2 q = csqr(x); return small(x, 0.4) ? ONE - cmul(q, ONE/6.0 - cmul(q, ONE/120.0 - q/5040.0)) : cdiv(csin(x), x); }
vec2 cos2(vec2 x) { vec2 h = sinc(0.5*x); return -0.5*csqr(h); }                    // (cos x - 1) / x^2
vec2 sin3(vec2 x) { vec2 q = csqr(x); return small(x, 0.6) ? -ONE/6.0 + cmul(q, ONE/120.0 - cmul(q, ONE/5040.0 - q/362880.0)) : cdiv(csin(x) - x, cmul(q, x)); }
vec2 log1(vec2 y) {                                                                 // log(1 + y) / y
  return small(y, 0.1) ? ONE - cmul(y, 0.5*ONE - cmul(y, ONE/3.0 - cmul(y, 0.25*ONE - cmul(y, 0.2*ONE - y/6.0)))) : cdiv(clog(ONE + y), y);
}
vec2 log2c(vec2 y) {                                                                // (log(1 + y) - y) / y^2
  return small(y, 0.15) ? -0.5*ONE + cmul(y, ONE/3.0 - cmul(y, 0.25*ONE - cmul(y, 0.2*ONE - cmul(y, ONE/6.0 - y/7.0)))) : cdiv(clog(ONE + y) - y, csqr(y));
}
vec2 pow2(vec2 y, vec2 p) {                                                         // ((1 + y)^p - 1 - p y) / y^2
  if (small(y, 0.08)) {
    vec2 t = ONE + cmul(p - 4.0*ONE, y)/5.0;
    t = ONE + cmul(cmul(p - 3.0*ONE, y), t)/4.0;
    t = ONE + cmul(cmul(p - 2.0*ONE, y), t)/3.0;
    return 0.5*cmul(cmul(p, p - ONE), t);
  }
  return cdiv(cpow(ONE + y, p) - ONE - cmul(p, y), csqr(y));
}
vec2 pow1(vec2 y, vec2 p) { return p + cmul(y, pow2(y, p)); }                       // ((1 + y)^p - 1) / y
float abs1(vec2 a, vec2 d, float s) {                                               // (|a + s d| - |a|) / s
  float den = mag(a + s*d) + mag(a);
  return den == 0.0 ? 0.0 : (2.0*dot(a, d) + s*dot(d, d)) / den;
}
`;

/** GLSL for iterating differences. Returns null when the formula can't be differenced. */
export function deltaCode(program) {
    const { nodes, consts, root } = program;
    const real = (i) => nodes[i].op === 'const' && consts[nodes[i].k].real;

    // subtrees that only involve c are differenced once per pixel, not once per iteration
    const trees = [];
    const treeOf = (i) => {
        let j = trees.indexOf(i);
        if (j < 0) {
            trees.push(i);
            j = trees.length - 1;
        }
        return j;
    };
    const isTree = (i) => nodes[i].op !== 'const' && !(nodes[i].dep & 1);

    // emits code lazily, so only the parts a formula needs exist
    function emitter(prefix, leaf, s) {
        const lines = [];
        const memo = new Map();
        const once = (kind, i, make) => {
            const key = kind + i;
            if (!memo.has(key)) {
                const e = make();
                if (e === null || /^[\w.[\]]+$/.test(e)) {
                    memo.set(key, e);
                } else {
                    lines.push(`vec2 ${prefix}${key} = ${e};`);
                    memo.set(key, `${prefix}${key}`);
                }
            }
            return memo.get(key);
        };
        const plus = (a, b) => (a === null ? b : b === null ? a : `${a} + ${b}`);
        const minus = (a, b) => (b === null ? a : a === null ? `-${b}` : `${a} - ${b}`);
        const times = (i, x) => (x === null ? null : real(i) ? `${val(i)}.x * ${x}` : `cmul(${val(i)}, ${x})`);
        const by = (e, x) => (x === null ? null : `cmul(${e}, ${x})`);

        const val = (i) =>
            once('v', i, () => {
                const n = nodes[i];
                const l = leaf(i, 'v');
                if (l !== undefined) return l;
                const a = val(n.a);
                const b = n.b === undefined ? '' : val(n.b);
                switch (n.op) {
                    case 'add':
                        return `${a} + ${b}`;
                    case 'sub':
                        return `${a} - ${b}`;
                    case 'mul':
                        return real(n.a) ? `${a}.x * ${b}` : `cmul(${a}, ${b})`;
                    case 'div':
                        return `cdiv(${a}, ${b})`;
                    case 'part':
                        return `${a} / ${b}`;
                    case 'neg':
                        return `-${a}`;
                    case 'pow':
                        return `cpow(${a}, ${b})`;
                    case 'abs':
                        return `vec2(mag(${a}), 0.0)`;
                    case 'conj':
                        return `vec2(${a}.x, -${a}.y)`;
                    case 're':
                        return `vec2(${a}.x, 0.0)`;
                    case 'im':
                        return `vec2(${a}.y, 0.0)`;
                    default:
                        return `${{ sqr: 'csqr', exp: 'cexp', log: 'clog', sin: 'csin', cos: 'ccos', sqrt: 'csqrt' }[n.op]}(${a})`;
                }
            });
        const inv = (i) => once('i', i, () => `cdiv(ONE, ${val(i)})`);
        // a + s * total(a); also where branch-cut crossings are noticed
        const moved = (i) => once('m', i, () => `${val(i)} + ${s} * ${total(i, true)}`);
        const cut = (i) =>
            once('x', i, () => {
                lines.push(`crossing(${val(i)}, ${moved(i)});`);
                return 'ONE';
            });

        // total difference, without separating the linear part
        const total = (i, split) =>
            split
                ? once('d', i, () => {
                      const l = linear(i);
                      const r = rest(i);
                      return r === null ? l : l === null ? `${s} * (${r})` : `${l} + ${s} * ${r}`;
                  })
                : whole(i);
        const whole = (i) =>
            once('w', i, () => {
                const n = nodes[i];
                const l = leaf(i, 'd');
                if (l !== undefined) return l;
                const a = n.a;
                const b = n.b;
                const d = whole(a);
                const x = d === null ? null : `${s} * ${d}`;
                const at = () => `(${val(a)} + ${x})`;
                switch (n.op) {
                    case 'add':
                        return plus(d, whole(b));
                    case 'sub':
                        return minus(d, whole(b));
                    case 'neg':
                        return d === null ? null : `-${d}`;
                    case 'mul': {
                        const e = whole(b);
                        if (e === null) return by(val(b), d);
                        if (d === null) return times(a, e);
                        return `cmul(${val(a)}, ${e}) + cmul(${d}, ${val(b)} + ${s} * ${e})`;
                    }
                    case 'sqr':
                        return `cmul(${d}, 2.0 * ${val(a)} + ${x})`;
                    case 'div': {
                        const e = whole(b);
                        return `cdiv(${minus(d, e === null ? null : `cmul(${val(i)}, ${e})`)}, ${e === null ? val(b) : `${val(b)} + ${s} * ${e}`})`;
                    }
                    case 'part': {
                        const e = whole(b);
                        const q = e === null ? '' : ` + ${s} * ${e}`;
                        return `(${minus(d, e === null ? null : `${val(i)} * ${e}`)}) / (${val(b)}${q})`;
                    }
                    case 'exp':
                        return `cmul(${val(i)}, cmul(${d}, phi1(${x})))`;
                    case 'sin':
                        return `cmul(ccos(${val(a)} + 0.5 * ${x}), cmul(${d}, sinc(0.5 * ${x})))`;
                    case 'cos':
                        return `-cmul(csin(${val(a)} + 0.5 * ${x}), cmul(${d}, sinc(0.5 * ${x})))`;
                    case 'log':
                        lines.push(`crossing(${val(a)}, ${at()});`);
                        return `cmul(cmul(${d}, ${inv(a)}), log1(${s} * cmul(${d}, ${inv(a)})))`;
                    case 'sqrt':
                        lines.push(`crossing(${val(a)}, ${at()});`);
                        return `cdiv(${d}, ${val(i)} + csqrt(${at()}))`;
                    case 'pow':
                        lines.push(`crossing(${val(a)}, ${at()});`);
                        return `(${val(a)} == vec2(0.0) ? (${s} > 0.0 ? cpow(${x}, ${val(b)}) / ${s} : vec2(0.0)) : cmul(cmul(${val(i)}, cmul(${d}, ${inv(a)})), pow1(${s} * cmul(${d}, ${inv(a)}), ${val(b)})))`;
                    case 'abs':
                        return `vec2(abs1(${val(a)}, ${d}, ${s}), 0.0)`;
                    case 'conj':
                        return `vec2(${d}.x, -${d}.y)`;
                    case 're':
                        return `vec2(${d}.x, 0.0)`;
                    case 'im':
                        return `vec2(${d}.y, 0.0)`;
                    default:
                        throw new Error(`no difference rule for ${n.op}`);
                }
            });

        // g'(a) for the one-argument functions
        const slope = (i) =>
            once('g', i, () => {
                const n = nodes[i];
                const a = n.a;
                switch (n.op) {
                    case 'sqr':
                        return `2.0 * ${val(a)}`;
                    case 'exp':
                        return val(i);
                    case 'sin':
                        return `ccos(${val(a)})`;
                    case 'cos':
                        return `-csin(${val(a)})`;
                    case 'log':
                        return inv(a);
                    case 'sqrt':
                        return `0.5 * ${inv(i)}`;
                    case 'pow':
                        return `(${val(a)} == vec2(0.0) ? vec2(0.0) : cmul(${val(n.b)}, cmul(${val(i)}, ${inv(a)})))`;
                    default:
                        throw new Error(`no derivative rule for ${n.op}`);
                }
            });
        const linear = (i) =>
            once('l', i, () => {
                const n = nodes[i];
                const l = leaf(i, 'l');
                if (l !== undefined) return l;
                const a = linear(n.a);
                const b = n.b === undefined ? null : linear(n.b);
                switch (n.op) {
                    case 'add':
                        return plus(a, b);
                    case 'sub':
                        return minus(a, b);
                    case 'neg':
                        return a === null ? null : `-${a}`;
                    case 'mul':
                        return plus(times(n.a, b), by(val(n.b), a));
                    case 'div': {
                        const q = by(val(i), b);
                        const t = minus(a, q);
                        return t === null ? null : `cdiv(${t}, ${val(n.b)})`;
                    }
                    default:
                        return by(slope(i), a);
                }
            });
        const rest = (i) =>
            once('r', i, () => {
                const n = nodes[i];
                const l = leaf(i, 'r');
                if (l !== undefined) return l;
                const a = n.a;
                const b = n.b;
                const ra = rest(a);
                const rb = b === undefined ? null : rest(b);
                const D = () => total(a, true);
                const x = () => `(${s} * ${D()})`;
                const sq = () => once('q', a, () => `csqr(${D()})`);
                switch (n.op) {
                    case 'add':
                        return plus(ra, rb);
                    case 'sub':
                        return minus(ra, rb);
                    case 'neg':
                        return ra === null ? null : `-${ra}`;
                    case 'mul': {
                        const cross =
                            D() === null || total(b, true) === null ? null : `cmul(${D()}, ${total(b, true)})`;
                        return plus(plus(times(a, rb), by(val(b), ra)), cross);
                    }
                    case 'sqr':
                        return ra === null ? sq() : `cmul(2.0 * ${val(a)}, ${ra}) + ${sq()}`;
                    case 'div': {
                        const Db = total(b, true);
                        const top = minus(
                            minus(ra, by(val(i), rb)),
                            Db === null || linear(i) === null ? null : `cmul(${linear(i)}, ${Db})`,
                        );
                        return top === null
                            ? null
                            : `cdiv(${top}, ${Db === null ? val(b) : `${val(b)} + ${s} * ${Db}`})`;
                    }
                    case 'exp':
                        return plus(by(val(i), ra), `cmul(${val(i)}, cmul(${sq()}, phi2(${x()})))`);
                    case 'sin':
                        return plus(
                            by(slope(i), ra),
                            `cmul(${sq()}, cmul(${val(i)}, cos2(${x()})) + cmul(${slope(i)}, cmul(${x()}, sin3(${x()}))))`,
                        );
                    case 'cos':
                        return plus(
                            by(slope(i), ra),
                            `cmul(${sq()}, cmul(${val(i)}, cos2(${x()})) + cmul(${slope(i)}, cmul(${x()}, sin3(${x()}))))`,
                        );
                    case 'log':
                        cut(a);
                        return plus(
                            by(slope(i), ra),
                            `cmul(csqr(cmul(${D()}, ${inv(a)})), log2c(cmul(${x()}, ${inv(a)})))`,
                        );
                    case 'sqrt':
                        cut(a);
                        return plus(
                            by(slope(i), ra),
                            `-cdiv(${sq()}, cmul(2.0 * ${val(i)}, csqr(${val(i)} + csqrt(${moved(a)}))))`,
                        );
                    case 'pow':
                        cut(a);
                        return `(${val(a)} == vec2(0.0) ? (${s} > 1e-18 ? cpow(${x()}, ${val(b)}) / (${s} * ${s}) : vec2(0.0)) : ${plus(by(slope(i), ra), `cmul(cmul(${val(i)}, csqr(cmul(${D()}, ${inv(a)}))), pow2(cmul(${x()}, ${inv(a)}), ${val(b)}))`)})`;
                    default:
                        throw new Error(`no second-order rule for ${n.op}`);
                }
            });
        return { lines, whole, rest, linear };
    }

    const inLoop = (i, kind) => {
        const n = nodes[i];
        if (n.op === 'const') return kind === 'v' ? `u_k[${n.k}]` : null;
        if (n.op === 'z') return { v: 'Z', d: 'w', l: 'w', r: null }[kind];
        if (isTree(i)) {
            const j = treeOf(i);
            return { v: `u_tree[${j}]`, d: `td${j}`, l: `tl${j}`, r: nodes[i].op === 'c' ? null : `tr${j}` }[kind];
        }
        return undefined;
    };

    let step = null;
    let remainder = null;
    const exact = program.analytic && !program.simple;
    if (!exact) {
        const e = emitter('', inLoop, 's');
        const r = e.whole(root);
        step = { lines: e.lines, result: r ?? 'vec2(0.0)' };
    }
    if (program.analytic) {
        const e = emitter('', inLoop, 's');
        const r = e.rest(root);
        remainder = { lines: e.lines, result: r ?? 'vec2(0.0)' };
    }

    // the c-only subtrees, differenced at the scale of the pixel offset itself
    const outer = emitter(
        'c',
        (i, kind) => {
            const n = nodes[i];
            if (n.op === 'const') return kind === 'v' ? `u_k[${n.k}]` : null;
            if (n.op === 'c') return { v: 'u_c', d: 'pos', l: 'pos', r: null }[kind];
            return undefined;
        },
        's0',
    );
    const prep = trees.map((i) => {
        if (nodes[i].op === 'c') return ['pos', null];
        return program.analytic ? [outer.linear(i), outer.rest(i)] : [outer.whole(i), null];
    });
    const has = (j) => prep[j][1] !== null;
    const globals = trees.map((_, j) => `vec2 TL${j}, TR${j}, tl${j}, tr${j}, td${j};`).join('\n');
    const prepare = [
        ...outer.lines,
        ...trees.map((_, j) => `TL${j} = ${prep[j][0] ?? 'vec2(0.0)'}; TR${j} = ${prep[j][1] ?? 'vec2(0.0)'};`),
    ].join('\n  ');
    const rescale = trees
        .map(
            (_, j) =>
                `tl${j} = TL${j} * k; tr${j} = ${has(j) ? `TR${j} * k * k` : 'vec2(0.0)'}; td${j} = tl${j}${has(j) ? ` + s * tr${j}` : ''};`,
        )
        .join('\n  ');
    const fn = (name, code) =>
        code ? `vec2 ${name}(vec2 Z, vec2 w) {\n  ${code.lines.join('\n  ')}\n  return ${code.result};\n}` : '';
    return {
        math: DELTA_MATH,
        globals,
        prepare,
        rescale,
        trees,
        exact,
        stepFn: fn('stepDelta', step),
        restFn: fn('restDelta', remainder),
        hasRest: !!remainder,
    };
}
