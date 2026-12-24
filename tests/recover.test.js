import { describe, expect, it } from 'vitest';
import { C, evalDouble } from '../src/engine/formula.js';
import { parseShader, recoverLatex } from '../src/formula/recover.js';
import { openFractal } from '../src/fractal.js';
import { program } from './helpers.js';

function runShader(n, z, c) {
    if (typeof n === 'number') return n;
    if (n === 'z') return z;
    if (n === 'c') return c;
    const [a, b] = n.slice(1).map((v) => runShader(v, z, c));
    const each = (f) => (Array.isArray(a) ? a.map((v, i) => f(v, b[i])) : f(a, b));
    switch (n[0]) {
        case '+':
            return each((x, y) => x + y);
        case '-':
            return each((x, y) => x - y);
        case '*':
            return a * b;
        case '/':
            return a / b;
        case '.x':
            return a[0];
        case '.y':
            return a[1];
        case 'vec2':
            return [a, b];
        case 'length':
            return Math.hypot(...a);
        case 'atan':
            return Math.atan2(a, b);
        case 'log':
            return Math.log(a);
        case 'abs':
            return Math.abs(a);
        case 'complexMul':
            return C.mul(a, b);
        case 'complexDiv':
            return C.div(a, b);
        case 'complexExp':
            return C.exp(a);
        case 'complexPow':
            return C.exp(C.mul(b, C.log(a)));
        default:
            throw new Error(n[0]);
    }
}

describe('shares saved without a readable formula', () => {
    const log = (v) => `vec2(log(length(${v})), atan(${v}.y, ${v}.x))`;
    const times = (a, b) => `vec2(${a}.x * ${b}.x - ${a}.y * ${b}.y, ${a}.x * ${b}.y + ${a}.y * ${b}.x)`;
    it.each([
        [`vec2 temp_0 = (${times('z', 'z')} + c); z = temp_0;`, 'z^{2}+c'],
        [`vec2 temp_0 = (${times(times(times('z', 'z'), 'z'), 'z')} + c); z = temp_0;`, 'z^{4}+c'],
        [`z = complexExp(${times('z', log('c'))});`, 'c^{z}'],
        [
            'vec2 temp_0 = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y); vec2 temp_1 = complexPow(c, vec2(-5.915, 0.0)); vec2 temp_2 = (temp_0 + temp_1); z = temp_2;',
            'z^{2}+c^{-5.915}',
        ],
        [
            'vec2 temp_0 = complexDiv(z, c); vec2 temp_1 = complexPow(c, z); vec2 temp_2 = (temp_0 + temp_1); vec2 temp_3 = (temp_2 - vec2((0.37 / 2.0), 0.0)); z = temp_3;',
            '\\frac{z}{c}+c^{z}-0.185',
        ],
        [
            'vec2 temp_0 = (z - c); vec2 temp_1 = (c - temp_0); vec2 temp_2 = complexMul(temp_0, temp_1); vec2 temp_3 = complexPow(temp_2, vec2(2.0, 0.0)); z = temp_3;',
            '\\left(\\left(z-c\\right)\\cdot \\left(c-\\left(z-c\\right)\\right)\\right)^{2}',
        ],
    ])('%s', (code, latex) => {
        expect(recoverLatex(code)).toBe(latex);
        const p = program(latex);
        for (const [z, c] of [
            [
                [0.3, -0.8],
                [-0.5, 0.6],
            ],
            [
                [1.1, 0.2],
                [0.7, -0.4],
            ],
        ]) {
            const want = runShader(parseShader(code), z, c);
            evalDouble(p, z, c).forEach((v, i) => expect(v).toBeCloseTo(want[i], 9));
        }
    });

    it('prefers the formula that was typed, and survives having neither', () => {
        const equation = 'vec2 temp_0 = (z + c); z = temp_0;';
        expect(openFractal({ input: 'z^2+c', equation }).input).toBe('z^2+c');
        expect(openFractal({ input: 'z^2+cq', equation }).input).toBe('z+c');
        expect(openFractal({ equation: 'gl_FragColor = 1' }).input).toBe('');
    });
});
