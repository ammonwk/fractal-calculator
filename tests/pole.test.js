import { describe, expect, it } from 'vitest';
import { BigContext, bigEvaluator, fromDecimal, fromNumber, toFloatExp } from '../src/engine/bigfixed.js';
import { evalDouble } from '../src/engine/formula.js';
import { OrbitBuilder } from '../src/engine/orbit.js';
import { program } from './helpers.js';

// A sum of fractions whose orbit passes within a float32 rounding of the pole at 0.5:
// 1 / (0.6/(1-(z/2.3)^16) - 0.6/(1-(z/1.12)^16) + 0.05/(z-0.5) + 0.05/(z+0.5) - 0.05/(z-0.5i) - 0.05/(z+0.5i))
const TEX =
    '\\frac{1}{\\frac{0.6}{1-(\\frac{z}{2.3})^{16}}-\\frac{0.6}{1-(\\frac{z}{1.12})^{16}}+\\frac{0.05}{z-(0.5+0i)}+\\frac{0.05}{z-(-0.5+0i)}-\\frac{0.05}{z-(0+0.5i)}-\\frac{0.05}{z-(0-0.5i)}}';
const CENTRE = '0.525534334370453761';
const ZOOM = 11.587272661408356;

function build(formula, { x = CENTRE, y = '0', zoom = ZOOM, P = 192, julia = [0, 0], maxIter = 2048 } = {}) {
    const p = program(formula, {}, { julia });
    const density = zoom + Math.log2(150);
    const builder = new OrbitBuilder({
        program: p,
        P,
        cx: fromDecimal(x, P),
        cy: fromDecimal(y, P),
        maxIter,
        radius: 100,
        resolution: Math.ceil(density) + 40,
        log2dc: Math.log2(Math.hypot(300, 300) / 2) - density + 1.2,
        patience: 150,
    });
    builder.run(60000);
    return { p, builder, packed: builder.finish(true), single: builder.finish(false).single };
}

const value = (v, P) => {
    const f = toFloatExp(v, P);
    return f.m * 2 ** f.e;
};

describe('a reference row that rounds onto a pole of an inner fraction', () => {
    const P = 192;
    const { p, builder, packed, single } = build(TEX);
    const own = packed.parts[1];
    const row = 3; // own row 2: the reference value a hair away from 0.5

    it('rounds its exact value onto the pole in the float32 the shader sees', () => {
        const exact = builder.parts[1].x[2];
        expect(exact).not.toBe(0.5);
        expect(Math.abs(exact - 0.5)).toBeLessThan(1e-15);
        expect(Math.fround(exact)).toBe(0.5);
        // the formula's own difference rules at that rounded reference are not even finite
        expect(evalDouble(p, [0.5, 0], [0, 0])[0]).toBeNaN();
    });

    it('marks the row special with a scaled quadratic Taylor polynomial and no jumps', () => {
        expect(own.start).toBe(1);
        expect(Math.floor(packed.orbit[4 * row + 2])).toBeGreaterThanOrEqual(1);
        expect(Math.floor(packed.orbit[4 * 2 + 2])).toBe(0); // its neighbours are ordinary rows
        const index = Math.floor(packed.orbit[4 * row + 2]);
        const o = 16 * (index - 1);
        const rare = packed.rare;
        const A = [rare[o + 4] * 2 ** rare[o + 6], rare[o + 5] * 2 ** rare[o + 6]];
        const D = [rare[o + 12] * 2 ** rare[o + 14], rare[o + 13] * 2 ** rare[o + 14]];
        const radius = rare[o + 15];
        expect(A[0]).toBeCloseTo(20, 2);
        expect(D[0]).toBeCloseTo(20.0006, 3);
        expect(radius).toBeGreaterThan(-30);
        expect(radius).toBeLessThan(-3);
        // the jump table must not jump from it, or across it
        expect(single.r[row]).toBeLessThan(-1e29);
        // while ordinary rows still have a usable jump radius
        expect(single.r[2]).toBeGreaterThan(-1e29);
    });

    it('predicts the next value inside the radius and evaluates directly beyond it', () => {
        const ctx = new BigContext(P);
        const step = bigEvaluator(p, ctx, [0n, 0n]);
        let z = fromDecimal(CENTRE, P);
        z = step([z, 0n])[0]; // row 1
        z = step([z, 0n])[0]; // row 2, a hair from 0.5
        const Z2 = z;
        const Z3 = step([Z2, 0n])[0];
        const next = (d) => {
            const pixel = Z2 + fromNumber(d, P);
            return value(step([pixel, 0n])[0], P);
        };
        const index = Math.floor(packed.orbit[4 * row + 2]);
        const o = 16 * (index - 1);
        const A = packed.rare[o + 4] * 2 ** packed.rare[o + 6];
        const D = packed.rare[o + 12] * 2 ** packed.rare[o + 14];
        const radius = 2 ** packed.rare[o + 15];
        const z3 = value(Z3, P);
        for (const d of [1e-5, 1e-4, 3e-4]) {
            expect(Math.abs(d)).toBeLessThan(radius);
            const want = next(d);
            const got = z3 + A * d + D * d * d;
            expect(Math.abs(got - want) / Math.abs(want)).toBeLessThan(1e-6);
        }
        for (const d of [1e-3, 1e-2, 5e-2]) {
            expect(Math.abs(d)).toBeGreaterThan(radius);
            const want = next(d);
            // the shader sees the pixel as float32; away from the pole that itself is accurate
            const got = evalDouble(p, [Math.fround(0.5 + d), 0], [0, 0])[0];
            expect(Math.abs(got - want) / Math.abs(want)).toBeLessThan(1e-4);
        }
    });
});

describe('jump radii in Julia mode', () => {
    it('does not throw away every jump when the formula does not depend on c', () => {
        const { single, packed } = build('z^2+c', {
            x: '0.42668651943119983033751146885288',
            y: '0.38108643338511740572128886912815',
            zoom: 20.8,
            P: 128,
            julia: [-0.12, 0.74],
        });
        expect(packed.total).toBeGreaterThan(10);
        expect(single.r[1]).toBeGreaterThan(-1e29);
    });
});
