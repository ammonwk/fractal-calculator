import { describe, expect, it } from 'vitest';
import { compileFormula, evalDouble } from '../src/engine/formula.js';
import { EquationError, parse } from '../src/formula/latex.js';

const Z = [0.3, -0.2];
const CC = [-0.5, 0.4];

/** What an equation comes to, for z = 0.3 - 0.2i and c = -0.5 + 0.4i. */
const value = (latex, params = {}) => evalDouble(compileFormula(parse(latex), params), Z, CC);

/** Whether two spellings mean the same. */
function expectSame(latex, other, params) {
    const want = value(other, params);
    value(latex, params).forEach((v, i) => expect(v).toBeCloseTo(want[i], 12));
}

describe('reading equations', () => {
    it.each([
        ['1+2\\cdot3', 7],
        ['10/2-3', 2],
        ['2-3-4', -5],
        ['2^3', 8],
        ['2^{3+1}', 16],
        ['8/2/2', 2],
        ['(1+2)(3-4)', -3],
        ['-1+2', 1],
        ['3\\cdot-2', -6],
        ['-2^2', -4],
        ['2^-1', 0.5],
        ['6/-2', -3],
        ['\\frac{1}{2}', 0.5],
        ['\\frac{\\frac{1}{2}}{\\frac{3}{4}}', 2 / 3],
        ['1/\\frac{1}{2}', 2],
        ['4^\\frac{1}{2}', 2],
        ['\\left(\\left(1+2\\right)\\right)', 3],
        ['007+.5+2.', 9.5],
        ['\\pi', Math.PI],
        ['2e', 2 * Math.E],
        ['\\phi+\\gamma', 1.61803398875 + 0.5772156649],
        ['\\left|-3\\right|', 3],
        ['2\\left|1-3\\right|+1', 5],
        ['\\sqrt{9}', 3],
        ['\\cos\\left(0\\right)', 1],
    ])('%s is %d', (latex, want) => {
        const [re, im] = value(latex);
        expect(re).toBeCloseTo(want, 12);
        expect(im).toBeCloseTo(0, 12);
    });

    it.each([
        ['side by side is multiplied', '2zc\\left(z+1\\right)', '2\\cdot z\\cdot c\\cdot\\left(z+1\\right)'],
        ['before a function too', '3z\\sin\\left(z\\right)', '3\\cdot z\\cdot\\sin\\left(z\\right)'],
        ['functions need no brackets', '\\sin z+c', '\\sin\\left(z\\right)+c'],
        ['and nest', '\\sin\\cos z', '\\sin\\left(\\cos\\left(z\\right)\\right)'],
        ['a power belongs to the argument', '\\sin\\left(z\\right)^2', '\\sin\\left(z^2\\right)'],
        ['spacing means nothing', ' z \\quad+\\ c\\,\\cdot\\;2 ', 'z+c\\cdot2'],
        ['functions have other names', '\\overline{z}+\\bar{c}', 'z-2i\\Im\\left(z\\right)+c-2i\\Im\\left(c\\right)'],
        ['times is times', 'z\\times c', 'zc'],
    ])('%s', (_, latex, same) => expectSame(latex, same));

    it('knows variables with an index', () => {
        expectSame('a_1+a_{12}z', '3+5z', { a_1: 3, a_12: 5 });
        expectSame('a_1z', '3z', { a_1: 3 });
        expectSame('e_1+e', '3+e', { e_1: 3 });
    });

    it.each([
        ['', 'Type an equation'],
        ['z+', 'missing after “+”'],
        ['*z', 'missing before “*”'],
        ['z^2+()', 'empty spot'],
        ['\\frac{}{2}', 'empty spot'],
        ['(1+2', '“(” is never closed'],
        ['\\left|z', '“|” is never closed'],
        ['1+2)', '“)” doesn’t belong'],
        ['z\\right|', '“|” doesn’t belong'],
        ['1.2.3', '“1.2.3” isn’t a number'],
        ['.', '“.” isn’t a number'],
        ['z=c', 'no “=”'],
        ['z@c', '“@” means nothing'],
        ['|z|', '“|” means nothing'],
        ['\\left[z\\right]', '“[” can’t be used'],
    ])('explains what is wrong with "%s"', (latex, message) => {
        expect(() => parse(latex)).toThrow(EquationError);
        expect(() => parse(latex)).toThrow(message);
    });

    it('explains what can’t be worked out', () => {
        expect(() => value('z^2+q')).toThrow(expect.objectContaining({ variable: 'q' }));
        expect(() => value('\\foo{z}')).toThrow('no function called “foo”');
        expect(() => value('\\constructor{z}')).toThrow('no function');
        expect(() => value('\\frac{1}{z}+c')).toThrow('nothing can be divided');
    });
});
