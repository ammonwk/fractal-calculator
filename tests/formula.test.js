import { describe, expect, it } from 'vitest';
import { BigContext, bigDerivative, toNumber } from '../src/engine/bigfixed.js';
import { deltaCode, directCode } from '../src/engine/codegen.js';
import { C, evalDouble } from '../src/engine/formula.js';
import { jet } from '../src/engine/jets.js';
import { SAVED, program } from './helpers.js';

describe('formulas', () => {
    it.each(SAVED)('derivatives of %s match finite differences', (latex, params) => {
        const p = program(latex, params);
        const k = new BigContext(300);
        const z = [0.31, -0.42];
        const c = [-0.4, 0.6];
        const h = 1e-5;
        const f = (a, b) => evalDouble(p, a, b);
        const diff = (a, b, d) => C.sub(a, b).map((v) => v / d);
        const j = jet(p, z, c);
        const near = (got, want, eps) => expect(C.abs(C.sub(got, want))).toBeLessThan(eps * (1 + C.abs(want)));
        near(j.z, diff(f([z[0] + h, z[1]], c), f([z[0] - h, z[1]], c), 2 * h), 1e-8);
        near(j.c, diff(f(z, [c[0] + h, c[1]]), f(z, [c[0] - h, c[1]]), 2 * h), 1e-8);
        const [dz, dc] = bigDerivative(p, k, k.complex(z), k.complex(c));
        near(
            dz.map((v) => toNumber(v, 300)),
            j.z,
            1e-12,
        );
        near(
            dc.map((v) => toNumber(v, 300)),
            j.c,
            1e-12,
        );
    });

    it('turns every saved formula into shader code', () => {
        for (const [latex, params] of SAVED) {
            for (const julia of [null, [0.3, -0.2]]) {
                const p = program(latex, params, { julia });
                expect(directCode(p).result).toBeTruthy();
                expect(deltaCode(p).stepFn || deltaCode(p).restFn).toMatch(/return/);
            }
        }
    });

    it('keeps the same program when only a variable moves', () => {
        const shape = (a) => program('z^a+c', { a }, { specialize: false }).shape;
        expect(shape(2)).toBe(shape(2.37));
        expect(program('z^a+c', { a: 2 }).shape).not.toBe(shape(2));
    });
});
