import { describe, expect, it } from 'vitest';
import { BigContext, fromDecimal, toDecimal, toNumber } from '../src/engine/bigfixed.js';
import { C } from '../src/engine/formula.js';

describe('arbitrary precision', () => {
    const k = new BigContext(400);
    const num = (v) => toNumber(v, 400);

    it.each(['exp', 'log', 'sin', 'cos', 'sqrt'])('%s agrees with doubles', (f) => {
        for (const a of [
            [1.2, -0.7],
            [-2.5, 1.1],
            [-0.3, -3.3],
            [0.01, 2],
        ]) {
            const got = k[f](k.complex(a)).map(num);
            const want = C[f](a);
            got.forEach((v, i) => expect(v).toBeCloseTo(want[i], 11));
        }
    });

    it('stays accurate far beyond double precision', () => {
        const x = k.complex([1.234, -2.5]);
        const close = (a, b) => a.forEach((v, i) => expect((v - b[i]) ** 2n < 1n << 40n).toBe(true)); // within 2^-380
        close(k.exp(k.log(x)), x);
        close(k.sqr(k.sqrt(x)), x);
        const s = k.sqr(k.sin(x));
        const c = k.sqr(k.cos(x));
        close([s[0] + c[0], s[1] + c[1]], [k.one, 0n]);
    });

    it('round-trips decimals', () => {
        const text = '-1.76877883320980374602133129480987123';
        expect(toDecimal(fromDecimal(text, 400), 400, 60)).toBe(text);
        expect(toDecimal(fromDecimal('-1.25e-30', 400), 400, 40)).toBe('-0.00000000000000000000000000000125');
    });
});
