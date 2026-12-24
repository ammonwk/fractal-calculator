import { compileFormula } from '../src/engine/formula.js';
import { parse } from '../src/formula/latex.js';

export const program = (latex, params = {}, options) => compileFormula(parse(latex), params, options);

/** Random numbers that are the same every time. */
export const seeded = (seed) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

// formulas people have actually saved
export const SAVED = [
    ['z^2+c', {}],
    ['z^2+c+az-\\frac{a}{2}', { a: 0.185 }],
    ['z^{1.178}+\\left(ci^3\\right)^{1.335}', {}],
    ['z^2+c+\\log\\left(z+a\\right)', { a: 1.22 }],
    ['\\sin\\left(z^a+c\\right)', { a: 3.201 }],
    ['z^2+\\frac{a^{cz}}{c}', { a: 2.4945 }],
    ['z^2+c+\\frac{1}{z+a}', { a: 3.95 }],
    ['z^2+4z^4+c^{i^az}+c^{i^a}', { a: 2 }],
    ['\\left(z^{1.2}\\cdot\\tan\\left(c\\right)+c\\right)', {}],
];
