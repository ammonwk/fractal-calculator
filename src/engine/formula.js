// Turns the parser's syntax tree into a small, deduplicated instruction graph that every
// evaluator shares: the GPU code generators, the arbitrary-precision reference orbit, and the
// double-precision derivative pass. Anything that doesn't depend on z or c is folded into a
// constant slot, so moving a variable slider changes a uniform instead of recompiling a shader.

import { EquationError } from '../formula/latex.js';

// What an operation costs a GPU, roughly, in additions of complex numbers.
const COST = { sqr: 2, mul: 3, part: 3, abs: 4, div: 7, sqrt: 10, exp: 16, log: 20, sin: 26, cos: 26, pow: 36 };
const LOOP = 5;

const NONANALYTIC = new Set(['abs', 'conj', 're', 'im', 'part']);

// ---- double-precision complex helpers ([re, im] pairs) ----
export const C = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1]],
    sub: (a, b) => [a[0] - b[0], a[1] - b[1]],
    neg: (a) => [-a[0], -a[1]],
    mul: (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]],
    div: (a, b) => {
        // Smith's method: no overflow for large b
        if (Math.abs(b[0]) >= Math.abs(b[1])) {
            const r = b[1] / b[0];
            const d = b[0] + b[1] * r;
            return [(a[0] + a[1] * r) / d, (a[1] - a[0] * r) / d];
        }
        const r = b[0] / b[1];
        const d = b[0] * r + b[1];
        return [(a[0] * r + a[1]) / d, (a[1] * r - a[0]) / d];
    },
    abs: (a) => Math.hypot(a[0], a[1]),
    exp: (a) => {
        const e = Math.exp(a[0]);
        return e === 0 ? [0, 0] : [e * Math.cos(a[1]), a[1] === 0 ? 0 : e * Math.sin(a[1])];
    },
    log: (a) => [Math.log(Math.hypot(a[0], a[1])), Math.atan2(a[1], a[0])],
    sin: (a) => [Math.sin(a[0]) * Math.cosh(a[1]), a[1] === 0 ? 0 : Math.cos(a[0]) * Math.sinh(a[1])],
    cos: (a) => [Math.cos(a[0]) * Math.cosh(a[1]), a[1] === 0 ? 0 : -Math.sin(a[0]) * Math.sinh(a[1])],
    sqrt: (a) => {
        const r = Math.hypot(a[0], a[1]);
        const re = Math.sqrt(Math.max(0, (r + a[0]) / 2));
        const im = Math.sqrt(Math.max(0, (r - a[0]) / 2));
        return [re, a[1] < 0 ? -im : im];
    },
    pow: (a, p) => {
        if (a[0] === 0 && a[1] === 0) return p[0] === 0 && p[1] === 0 ? [1, 0] : p[0] > 0 ? [0, 0] : [Infinity, 0];
        return C.exp(C.mul(p, C.log(a)));
    },
};

const UNARY = {
    exp: C.exp,
    log: C.log,
    sin: C.sin,
    cos: C.cos,
    sqrt: C.sqrt,
    neg: C.neg,
    abs: (a) => [C.abs(a), 0],
    conj: (a) => [a[0], -a[1]],
    re: (a) => [a[0], 0],
    im: (a) => [a[1], 0],
    sqr: (a) => C.mul(a, a),
};
// `part` divides real by real and imaginary by imaginary: see `legacyTan` below
const BINARY = { add: C.add, sub: C.sub, mul: C.mul, div: C.div, part: (a, b) => [a[0] / b[0], a[1] / b[1]] };

/**
 * Compile a syntax tree. `params` maps variable names to numbers. With `specialize`, exponents that
 * currently equal a small integer become exact repeated multiplication (faster and sharper); while a
 * variable is animating that would recompile on every whole number it passes, so callers turn it off.
 * For a Julia set pass `julia` = [x, y]: c becomes a constant and the pixel is the starting z.
 * `legacyTan` repeats a mistake JuliaScope made in 2024, when tan divided sin by cos one component at
 * a time, so that pictures saved back then still look the way they did.
 */
export function compileFormula(ast, params = {}, { specialize = true, julia = null, legacyTan = false } = {}) {
    const nodes = []; // {op, a, b, dep: bit0 = z, bit1 = c, k: constant index}
    const consts = []; // {value: [re, im], real}
    const seen = new Map();
    const Z = 1;
    const CC = 2;

    function push(node) {
        const key = `${node.op}|${node.a ?? ''}|${node.b ?? ''}|${node.k ?? ''}`;
        if (seen.has(key)) return seen.get(key);
        nodes.push(node);
        seen.set(key, nodes.length - 1);
        return nodes.length - 1;
    }
    const isConst = (i) => nodes[i].op === 'const';
    const valueOf = (i) => consts[nodes[i].k].value;

    // `sym` identifies how a constant was produced, so equal expressions share a slot and the
    // program's shape stays the same when only the variable's value changes.
    function constant(value, real, sym) {
        // terms a variable has switched off needn't be computed, once it holds still
        if (specialize && value[0] === 0 && value[1] === 0) {
            sym = 'n0,0';
            real = true;
        }
        const key = `K|${sym}`;
        if (seen.has(key)) return seen.get(key);
        consts.push({ value, real });
        nodes.push({ op: 'const', k: consts.length - 1, dep: 0, sym });
        seen.set(key, nodes.length - 1);
        return nodes.length - 1;
    }
    const num = (re, im = 0) => constant([re, im], im === 0, `n${re},${im}`);
    const isNum = (i, re) => isConst(i) && nodes[i].sym === `n${re},0`;

    function unary(op, a) {
        if (isConst(a)) {
            const v = UNARY[op](valueOf(a));
            const realIn = consts[nodes[a].k].real;
            const real = op === 'abs' || op === 're' || op === 'im' || (realIn && !['log', 'sqrt'].includes(op));
            return constant(v, real, `${op}(${nodes[a].sym})`);
        }
        if (op === 'sqrt' || op === 'log') return push({ op, a, dep: nodes[a].dep, cut: true });
        return push({ op, a, dep: nodes[a].dep });
    }
    function binary(op, a, b) {
        if (isConst(a) && isConst(b)) {
            const real = consts[nodes[a].k].real && consts[nodes[b].k].real;
            return constant(BINARY[op](valueOf(a), valueOf(b)), real, `${op}(${nodes[a].sym},${nodes[b].sym})`);
        }
        if (op === 'mul') {
            if (a === b) return push({ op: 'sqr', a, dep: nodes[a].dep });
            if (specialize && (isNum(a, 0) || isNum(b, 0))) return num(0);
            if (isNum(a, 1)) return b;
            if (isNum(b, 1)) return a;
            if (isNum(a, -1)) return unary('neg', b);
            if (isNum(b, -1)) return unary('neg', a);
            if (isConst(b)) [a, b] = [b, a];
        }
        if (op === 'add' && isNum(a, 0)) return b;
        if ((op === 'add' || op === 'sub') && isNum(b, 0)) return a;
        if (op === 'div' && isConst(b)) return binary('mul', binary('div', num(1), b), a);
        return push({ op, a, b, dep: nodes[a].dep | nodes[b].dep });
    }
    function intPow(a, n) {
        if (n === 1) return a;
        if (n % 2 === 0) {
            const h = intPow(a, n / 2);
            return binary('mul', h, h);
        }
        return binary('mul', a, intPow(a, n - 1));
    }
    function pow(a, p) {
        if (isConst(p)) {
            const [re, im] = valueOf(p);
            const literal = nodes[p].sym.startsWith('n');
            if (im === 0 && Number.isInteger(re) && Math.abs(re) <= 64 && (literal || specialize)) {
                if (re === 0) return num(1);
                if (isConst(a)) {
                    return constant(
                        C.pow(valueOf(a), [re, 0]),
                        consts[nodes[a].k].real,
                        `pow(${nodes[a].sym},${nodes[p].sym})`,
                    );
                }
                return re > 0 ? intPow(a, re) : binary('div', num(1), intPow(a, -re));
            }
            if (isConst(a)) {
                const v = C.pow(valueOf(a), valueOf(p));
                return constant(v, v[1] === 0 && valueOf(a)[0] > 0, `pow(${nodes[a].sym},${nodes[p].sym})`);
            }
            return push({ op: 'pow', a, b: p, dep: nodes[a].dep, cut: true });
        }
        if (isConst(a)) {
            const v = valueOf(a);
            if (v[0] === Math.E && v[1] === 0) return unary('exp', p);
            return unary('exp', binary('mul', unary('log', a), p));
        }
        return unary('exp', binary('mul', p, unary('log', a)));
    }

    const I = () => num(0, 1);
    const one = () => num(1);
    const composite = {
        tan: (x) => binary(legacyTan ? 'part' : 'div', unary('sin', x), unary('cos', x)),
        cot: (x) => binary('div', unary('cos', x), unary('sin', x)),
        sec: (x) => binary('div', one(), unary('cos', x)),
        csc: (x) => binary('div', one(), unary('sin', x)),
        sinh: (x) => binary('mul', num(0, -1), unary('sin', binary('mul', I(), x))),
        cosh: (x) => unary('cos', binary('mul', I(), x)),
        tanh: (x) => binary('mul', num(0, -1), composite.tan(binary('mul', I(), x))),
        ln: (x) => unary('log', x),
        arctan: (x) => {
            const ix = binary('mul', I(), x);
            return binary(
                'mul',
                num(0, 0.5),
                binary('sub', unary('log', binary('sub', one(), ix)), unary('log', binary('add', one(), ix))),
            );
        },
        arcsin: (x) =>
            binary(
                'mul',
                num(0, -1),
                unary(
                    'log',
                    binary('add', binary('mul', I(), x), unary('sqrt', binary('sub', one(), binary('mul', x, x)))),
                ),
            ),
        arccos: (x) => binary('sub', num(Math.PI / 2), composite.arcsin(x)),
    };

    function build(n) {
        switch (n.type) {
            case 'number':
                return num(n.value);
            case 'variable':
                if (n.name === 'z') return push({ op: 'z', dep: Z });
                if (n.name === 'c') return julia ? constant(julia, false, 'v:c') : push({ op: 'c', dep: CC });
                if (n.name === 'i') return num(0, 1);
                if (Object.prototype.hasOwnProperty.call(params, n.name)) {
                    const v = Number(params[n.name]);
                    return constant([Number.isFinite(v) ? v : 0, 0], true, `v:${n.name}`);
                }
                throw Object.assign(new EquationError(`“${n.name}” has no value.`), { variable: n.name });
            case 'binary': {
                if (n.operator === '^') return pow(build(n.left), build(n.right));
                const op = { '+': 'add', '-': 'sub', '*': 'mul', '/': 'div' }[n.operator];
                const a = build(n.left);
                const b = build(n.right);
                if (op === 'div' && nodes[b].op === 'z') {
                    throw new EquationError('z starts at 0, so nothing can be divided by it.');
                }
                return binary(op, a, b);
            }
            case 'call': {
                const x = build(n.argument);
                if (Object.hasOwn(composite, n.name)) return composite[n.name](x);
                if (Object.hasOwn(UNARY, n.name)) return unary(n.name, x);
                throw new EquationError(`There’s no function called “${n.name}”.`);
            }
            default:
                throw new Error(`no such node: ${n.type}`);
        }
    }

    const root = build(ast);

    // drop nodes folding left behind, keeping order
    const used = new Set();
    (function mark(i) {
        if (i === undefined || used.has(i)) return;
        used.add(i);
        mark(nodes[i].a);
        mark(nodes[i].b);
    })(root);
    const remap = new Map();
    const out = [];
    const outConsts = [];
    nodes.forEach((n, i) => {
        if (!used.has(i)) return;
        const m = { op: n.op, dep: n.dep };
        if (n.a !== undefined) m.a = remap.get(n.a);
        if (n.b !== undefined) m.b = remap.get(n.b);
        if (n.cut) m.cut = true;
        if (n.op === 'const') {
            m.k = outConsts.length;
            outConsts.push(consts[n.k]);
        }
        remap.set(i, out.length);
        out.push(m);
    });

    const program = { nodes: out, consts: outConsts, root: remap.get(root), julia: !!julia };
    program.shape =
        out
            .map((n) => `${n.op}${n.a ?? ''},${n.b ?? ''}${n.op === 'const' ? (outConsts[n.k].real ? 'r' : 'c') : ''}`)
            .join(';') + `@${program.root}`;
    analyze(program);
    return program;
}

// How the formula behaves decides how it is coloured and which deep-zoom shortcuts are safe.
function analyze(p) {
    const { nodes } = p;
    p.analytic = !nodes.some((n) => NONANALYTIC.has(n.op));
    p.hasCut = nodes.some((n) => n.cut);
    // one step of the formula, compared to one of z^2 + c; what doesn't involve z is computed only once
    p.weight = nodes.reduce((sum, n) => sum + (n.dep & 1 && n.op !== 'z' ? (COST[n.op] ?? 1) : 0), LOOP) / (LOOP + 3);

    // growth: |f(z)| ~ |z|^degree for large z; null when it isn't a power law
    const deg = nodes.map(() => null);
    nodes.forEach((n, i) => {
        const a = deg[n.a];
        const b = deg[n.b];
        switch (n.op) {
            case 'z':
                deg[i] = 1;
                break;
            case 'c':
            case 'const':
                deg[i] = 0;
                break;
            case 'neg':
            case 'abs':
            case 'conj':
                deg[i] = a;
                break;
            case 'add':
            case 'sub':
                deg[i] = a === null || b === null ? null : Math.max(a, b);
                break;
            case 'mul':
                deg[i] = a === null || b === null ? null : a + b;
                break;
            case 'part':
                deg[i] = null;
                break;
            case 'div':
                deg[i] = a === null || b === null ? null : a - b;
                break;
            case 'sqr':
                deg[i] = a === null ? null : 2 * a;
                break;
            case 'sqrt':
                deg[i] = a === null ? null : a / 2;
                break;
            case 'pow': {
                const v = p.consts[nodes[n.b].k].value;
                deg[i] = a === null || v[1] !== 0 ? null : a * v[0];
                break;
            }
            case 'log':
                deg[i] = a === null ? null : 0;
                break;
            default:
                deg[i] = nodes[i].dep & 1 ? null : 0;
        }
    });
    p.degree = deg[p.root];

    // K*z^n + g(c): the only place cancellation can happen is z = 0, which floats represent exactly,
    // so the derivative can be evaluated right on the GPU.
    const isMonomial = (i) => {
        const n = nodes[i];
        if (n.op === 'z') return true;
        if (n.op === 'neg' || n.op === 'sqr' || n.op === 'conj') return isMonomial(n.a);
        if (n.op === 'mul') return (nodes[n.a].op === 'const' || isMonomial(n.a)) && isMonomial(n.b);
        return false;
    };
    const isSimple = (i) => {
        const n = nodes[i];
        if (!(n.dep & 1)) return true;
        if (n.op === 'add' || n.op === 'sub') {
            return !(nodes[n.a].dep & nodes[n.b].dep & 1) && isSimple(n.a) && isSimple(n.b);
        }
        return isMonomial(i);
    };
    p.simple = isSimple(p.root);
}

/** Evaluate in double precision. Used for constants, tests and quick probes. */
export function evalDouble(p, z, c) {
    const v = new Array(p.nodes.length);
    p.nodes.forEach((n, i) => {
        if (n.op === 'z') v[i] = z;
        else if (n.op === 'c') v[i] = c;
        else if (n.op === 'const') v[i] = p.consts[n.k].value;
        else if (n.op === 'pow') v[i] = C.pow(v[n.a], v[n.b]);
        else v[i] = n.b === undefined ? UNARY[n.op](v[n.a]) : BINARY[n.op](v[n.a], v[n.b]);
    });
    return v[p.root];
}

/** Values of the subtrees that depend only on c. */
export function evalTrees(p, trees, c) {
    const memo = new Map();
    const at = (i) => {
        if (memo.has(i)) return memo.get(i);
        const n = p.nodes[i];
        const v =
            n.op === 'c'
                ? c
                : n.op === 'const'
                  ? p.consts[n.k].value
                  : n.op === 'pow'
                    ? C.pow(at(n.a), at(n.b))
                    : n.b === undefined
                      ? UNARY[n.op](at(n.a))
                      : BINARY[n.op](at(n.a), at(n.b));
        memo.set(i, v);
        return v;
    };
    return trees.map(at);
}
