// Shares from the site's first days hold no formula, only the shader code generated from it, and some
// later ones hold whatever half-typed text was in the box. This turns such code back into LaTeX.

/** Reads shader statements like "vec2 temp_0 = (a + b); z = temp_0;" into one tree for the new z. */
export function parseShader(code) {
    const tokens = code.match(/[A-Za-z_]\w*|\d+\.?\d*(?:e[-+]?\d+)?|\S/g) || [];
    const known = {};
    let i = 0;
    let result = null;
    const take = (t) => {
        if (tokens[i++] !== t) throw new Error(`Expected "${t}" in the saved shader`);
    };
    const binary = (ops, next) => () => {
        let a = next();
        while (ops.includes(tokens[i])) a = [tokens[i++], a, next()];
        return a;
    };
    const primary = () => {
        const t = tokens[i++];
        let node;
        if (t === '-') return ['-', 0, primary()];
        if (t === '(') {
            node = sum();
            take(')');
        } else if (/^\d/.test(t)) {
            node = Number(t);
        } else if (tokens[i] === '(') {
            node = [t];
            do {
                i++;
                node.push(sum());
            } while (tokens[i] === ',');
            take(')');
        } else {
            node = known[t] || t;
        }
        while (tokens[i] === '.') {
            node = [`.${tokens[i + 1]}`, node];
            i += 2;
        }
        return node;
    };
    const sum = binary('+-', binary('*/', primary));
    while (i < tokens.length) {
        const local = tokens[i] === 'vec2' && i++ >= 0;
        const name = tokens[i++];
        take('=');
        const value = sum();
        take(';');
        if (local) known[name] = value;
        else if (name === 'z') result = value;
    }
    if (result === null) throw new Error('The saved shader never sets z');
    return result;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const NAMES = { complexSin: '\\sin', complexCos: '\\cos', complexLog: '\\ln' };

// Complex products and logarithms were written out by component.
function asProduct(n) {
    if (n[0] === 'complexMul') return [n[1], n[2]];
    if (n[0] !== 'vec2' || n[1][0] !== '-' || n[1][1][0] !== '*') return null;
    const a = n[1][1][1][1];
    const b = n[1][1][2][1];
    const x = (v) => ['.x', v];
    const y = (v) => ['.y', v];
    const real = ['-', ['*', x(a), x(b)], ['*', y(a), y(b)]];
    const imaginary = [
        ['+', ['*', x(a), y(b)], ['*', y(a), x(b)]],
        ['*', ['*', 2, x(a)], y(b)],
    ];
    return same(n[1], real) && (same(n[2], imaginary[0]) || (same(a, b) && same(n[2], imaginary[1]))) ? [a, b] : null;
}
const asLog = (n) =>
    n[0] === 'vec2' &&
    n[1][0] === 'log' &&
    same(n, ['vec2', ['log', ['length', n[1][1][1]]], ['atan', ['.y', n[1][1][1]], ['.x', n[1][1][1]]]])
        ? n[1][1][1]
        : null;

function number(n) {
    if (typeof n === 'number') return n;
    const [a, b] = n.slice(1).map(number);
    switch (n[0]) {
        case '+':
            return a + b;
        case '-':
            return a - b;
        case '*':
            return a * b;
        case '/':
            return a / b;
        case 'abs':
            return Math.abs(a);
        default:
            throw new Error(`Cannot read "${n[0]}" in the saved shader`);
    }
}

// How tightly a piece of LaTeX holds together decides where brackets are needed.
const SUM = 1;
const PRODUCT = 2;
const POWER = 3;
const ATOM = 4;
const hold = (p, tight) => (p.tight < tight ? `\\left(${p.tex}\\right)` : p.tex);
const power = (base, exponent, n = 0) => ({ tex: `${hold(base, ATOM)}^{${exponent}}`, tight: POWER, base, n });

function write(n) {
    if (n === 'z' || n === 'c') return { tex: n, tight: ATOM };
    const product = asProduct(n);
    const log = asLog(n);
    if (product) {
        const [a, b] = product.map(write);
        const [p, q] = [a, b].map((v) => (v.n ? v : { base: v, n: 1 }));
        if (p.base.tex === q.base.tex) return power(p.base, p.n + q.n, p.n + q.n);
        return { tex: `${hold(a, PRODUCT)}\\cdot ${hold(b, PRODUCT)}`, tight: PRODUCT };
    }
    if (log) return { tex: `\\ln\\left(${write(log).tex}\\right)`, tight: PRODUCT };
    if (n[0] === 'vec2' && n[2] === 0) {
        const v = Number(number(n[1]).toPrecision(12));
        return { tex: String(v), tight: v < 0 ? SUM : ATOM };
    }
    if (n[0] === '+' || n[0] === '-') {
        return { tex: `${write(n[1]).tex}${n[0]}${hold(write(n[2]), n[0] === '-' ? PRODUCT : SUM)}`, tight: SUM };
    }
    if (n[0] === 'complexDiv') return { tex: `\\frac{${write(n[1]).tex}}{${write(n[2]).tex}}`, tight: PRODUCT };
    if (n[0] === 'complexPow') {
        const exponent = write(n[2]);
        const whole = Number(exponent.tex);
        return power(write(n[1]), exponent.tex, Number.isInteger(whole) && whole > 0 ? whole : 0);
    }
    if (n[0] === 'complexExp') {
        // exp(a ln b) is how b^a was written
        const [a, b] = asProduct(n[1]) || [];
        const base = b && asLog(b);
        return base ? power(write(base), write(a).tex) : power({ tex: 'e', tight: ATOM }, write(n[1]).tex);
    }
    if (NAMES[n[0]]) return { tex: `${NAMES[n[0]]}\\left(${write(n[1]).tex}\\right)`, tight: PRODUCT };
    throw new Error(`Cannot read "${n[0]}" in the saved shader`);
}

export const recoverLatex = (code) => write(parseShader(code)).tex;
