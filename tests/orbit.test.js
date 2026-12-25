import { describe, expect, it } from 'vitest';
import { BigContext, bigEvaluator, fromDecimal, toNumber } from '../src/engine/bigfixed.js';
import { compileFormula } from '../src/engine/formula.js';
import { FIRST_LEVEL, OrbitBuilder } from '../src/engine/orbit.js';
import { readFormula } from '../src/fractal.js';
import { program } from './helpers.js';

// The shader's algorithm in doubles: follow the difference from the reference orbit, jumping where
// the table allows, re-anchoring near 0. Compared with iterating the pixel itself exactly.
function difference(result, dx, dy, radius) {
    const { orbit: o, bla } = result;
    const { coef, square, meta, offsets, top } = bla;
    const end = result.parts[0].end;
    let x = 0;
    let y = 0;
    let m = 0;
    let n = 0;
    let jumps = 0;
    while (n < 20000) {
        const size = Math.max(Math.log2(Math.hypot(x, y)), -1e29);
        if (m > 0 && o[4 * m + 3] > size) {
            let k = FIRST_LEVEL;
            let j = (m - 1) >> k;
            while (k < top && !(j & 1) && meta[4 * (offsets[k + 1] + (j >> 1)) + 2] > size) {
                k++;
                j >>= 1;
            }
            const i = 4 * (offsets[k] + j);
            const A = 2 ** meta[i];
            const B = 2 ** meta[i + 1];
            const D = 2 ** meta[i + 3];
            const sx = x * x - y * y;
            const sy = 2 * x * y;
            [x, y] = [
                (coef[i] * x - coef[i + 1] * y) * A +
                    (square[i] * sx - square[i + 1] * sy) * D +
                    (coef[i + 2] * dx - coef[i + 3] * dy) * B,
                (coef[i] * y + coef[i + 1] * x) * A +
                    (square[i] * sy + square[i + 1] * sx) * D +
                    (coef[i + 2] * dy + coef[i + 3] * dx) * B,
            ];
            m += 1 << k;
            n += 1 << k;
            jumps++;
        } else {
            const ax = 2 * o[4 * m] + x;
            const ay = 2 * o[4 * m + 1] + y;
            [x, y] = [x * ax - y * ay + dx, x * ay + y * ax + dy];
            m++;
            n++;
        }
        const zx = o[4 * m] + x;
        const zy = o[4 * m + 1] + y;
        const zz = zx * zx + zy * zy;
        if (zz > radius * radius) return { n, jumps };
        if (zz < x * x + y * y || m >= end) {
            x = zx;
            y = zy;
            m = 0;
        }
    }
    return { n, jumps };
}

describe('deep zoom', () => {
    const place = { x: '-0.53479049099225814634063145', y: '0.53245371874596068205659841', bits: 69 }; // samples 2^-69 apart

    it('jumping along the reference orbit gives the exact iteration count', () => {
        const P = 256;
        const p = program('z^2+c');
        const cx = fromDecimal(place.x, P);
        const cy = fromDecimal(place.y, P);
        const builder = new OrbitBuilder({
            program: p,
            P,
            cx,
            cy,
            maxIter: 20000,
            radius: 100,
            resolution: place.bits + 40,
            log2dc: 10 - place.bits,
        });
        expect(builder.run(60000)).toBe(true);
        const result = builder.finish();
        expect(result.bla.top).toBeGreaterThan(5);
        const k = new BigContext(P);
        let jumps = 0;
        for (const [px, py] of [
            [0, 0],
            [310, -120],
            [-400, 77],
            [55, 260],
            [-123, -321],
        ]) {
            const c = [cx + (BigInt(px) << BigInt(P - place.bits)), cy + (BigInt(py) << BigInt(P - place.bits))];
            const step = bigEvaluator(p, k, c);
            let z = [0n, 0n];
            let n = 0;
            do {
                z = step(z);
                n++;
            } while (Math.hypot(toNumber(z[0], P), toNumber(z[1], P)) <= 100);
            const got = difference(result, px * 2 ** -place.bits, py * 2 ** -place.bits, 100);
            expect(got.n).toBe(n);
            jumps += got.jumps;
        }
        expect(jumps).toBeGreaterThan(20);
    });

    it('recognises an orbit that repeats, at any depth', () => {
        const P = 4096;
        const builder = new OrbitBuilder({
            program: program('z^2+c'),
            P,
            cx: 0n,
            cy: 1n << BigInt(P),
            maxIter: 1e6,
            radius: 100,
            resolution: 4000,
            log2dc: -3980,
        });
        builder.run(60000);
        expect(builder.finish().parts[0]).toMatchObject({ escaped: false, loop: expect.any(Number) });
        expect(builder.length).toBeLessThan(20);
    });

    describe('knows how close others must come to share the fate of 0 in a Julia set', () => {
        const P = 120;
        const fixed = (v) => BigInt(Math.round(v * 2 ** 50)) << BigInt(P - 50);
        const orbitOf0 = (c) => {
            const builder = new OrbitBuilder({
                program: compileFormula(readFormula('z^2+c', {}).ast, {}, { julia: c }),
                P,
                cx: fixed(0.3),
                cy: fixed(0.2),
                maxIter: 6400,
                radius: 100,
                resolution: 80,
                log2dc: -30,
                patience: 5000,
            });
            builder.run(60000);
            return { ...builder.finish().parts[0], ...builder.parts[0] };
        };

        for (const [name, c] of [
            ['a single point', [-0.5, 0.55]],
            ['a cycle of three', [-0.12, 0.74]],
            ['one it takes long to get to', [-0.0537408, 0.6433718]], // 0.998 times as far away after every step
        ]) {
            it(`where it settles on ${name}`, () => {
                const { trap, settles, x, y } = orbitOf0(c);
                expect(settles).toBeGreaterThan(0);
                const end = [x.at(-1), y.at(-1)];
                const away = (z) => Math.hypot(z[0] - end[0], z[1] - end[1]);
                for (let angle = 0; angle < 6; angle++) {
                    let z = [x[settles] + 2 ** trap * Math.cos(angle), y[settles] + 2 ** trap * Math.sin(angle)];
                    for (let n = settles; (n - settles) % 3 || n < settles + 30000; n++) {
                        z = [z[0] ** 2 - z[1] ** 2 + c[0], 2 * z[0] * z[1] + c[1]];
                    }
                    expect(away(z)).toBeLessThan(1e-6);
                }
            });
        }

        it('and that nothing is safe near a cycle that repels', () => {
            const { loop, trap, settles } = orbitOf0([0, 1]);
            expect(loop).toBeGreaterThan(0);
            expect(trap).toBeLessThan(-1e29);
            expect(settles).toBe(0);
        });
    });
});
