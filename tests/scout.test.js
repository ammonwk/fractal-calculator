import { describe, expect, it } from 'vitest';
import { BigContext, Escaped, bigEvaluator, fromDecimal, toNumber } from '../src/engine/bigfixed.js';
import { Field } from '../src/engine/field.js';
import { Scout } from '../src/engine/scout.js';
import { scaled } from '../src/engine/view.js';
import { program, seeded } from './helpers.js';

/** The smooth count of an exact point, at the pace of exact arithmetic. */
const exact = (p, x, y, P, limit) => {
    const k = new BigContext(P);
    const at = [x, y];
    const step = bigEvaluator(p, k, at);
    let z = p.julia ? at : [0n, 0n];
    for (let n = 1; n <= limit; n++) {
        try {
            z = step(z);
        } catch (error) {
            if (error instanceof Escaped) return n;
            throw error;
        }
        const size = Math.hypot(toNumber(z[0], P), toNumber(z[1], P));
        if (size > 100) return p.degree ? n - Math.log(Math.log(size) / Math.log(100)) / Math.log(p.degree) : n;
    }
    return Infinity;
};

describe('escape counts on the CPU', () => {
    it.each([
        ['z^2+c', {}, '-0.6', '0', 0],
        ['z^2+c+az-\\frac{a}{2}', { a: 0.185 }, '-0.678657907791945402831146', '0.426664829985944848989021', 55],
        ['z^2+c+\\frac{1}{z+a}', { a: 3.95 }, '-0.6', '0.1', 3],
        ['z^2+\\left|z\\right|c+c', {}, '-0.4', '0.5', 4],
        ['c^z', {}, '-1.244509919463029901048', '0.12026014040233270174', 28], // all points are equal after a step
        ['z^2+c', {}, '0', '1', 800],
        ['z^2+c', {}, '0', '1', 3000],
    ])('%s %o near %s, %s at 2^%d', (latex, params, x, y, zoom) => {
        const p = program(latex, params);
        const P = zoom + 200;
        const random = seeded(5);
        const at = (v, g) => v + (BigInt(Math.round(g * 2 ** 40)) << BigInt(P - 40 - zoom));
        // away from the starting point, whose orbit is special
        const cx = at(fromDecimal(x, P), 0.171);
        const cy = at(fromDecimal(y, P), -0.402);
        const f = new Field(
            { program: p, P, cx, cy, maxIter: 9000, radius: 100, resolution: zoom + 40, log2dc: 1.5 - zoom },
            -zoom,
        );
        for (let i = 0; i < 12; i++) {
            const gx = Math.round((random() * 2 - 1) * 2 ** 40) / 2 ** 40;
            const gy = Math.round((random() * 2 - 1) * 2 ** 40) / 2 ** 40;
            const got = f.count(gx, gy);
            const want = exact(p, at(cx, gx), at(cy, gy), P, got < Infinity ? got + 5 : 3000);
            if (want === Infinity) expect(got).toBe(Infinity);
            else expect(got).toBeCloseTo(want, 2);
        }
    });
});

describe('the scout', () => {
    it.each([
        ['z^2+c', {}, '-0.7', '0.12', 0, 2],
        ['z^2+c+az-\\frac{a}{2}', { a: 0.25 }, '-0.7', '0.12', 0, 2],
        ['c^z', {}, '-1.244509919463029901048', '0.12026014040233270174', 24, 1],
        ['z^2+c', {}, '0', '1', 1000, 1],
    ])('never flies %s %o into an empty place', (latex, params, x, y, from, plans) => {
        const p = program(latex, params);
        const scout = new Scout(p, 100, seeded(9));
        const P = Math.max(128, from + 200);
        let at = { x: fromDecimal(x, P), y: fromDecimal(y, P), P };
        for (let zoom = from; zoom < from + 4 * plans; zoom += 4) {
            const plan = scout.plan({
                ...at,
                zoom,
                reach: zoom === from ? [0.8, 0.8] : [0.36, 0.36],
                stride: 4,
                quick: true,
            });
            expect(plan).not.toBeNull();
            // the scout may be fooling itself, so look at the place it chose with other eyes
            for (const r of [2 ** -4, 2 ** -9]) {
                const near = (v, g) => v + scaled(g, -zoom, plan.P);
                const counts = Array.from({ length: 32 }, (_, i) =>
                    exact(p, near(plan.x, r * Math.cos(i / 5.1)), near(plan.y, r * Math.sin(i / 5.1)), plan.P, 2000),
                );
                expect(Math.max(...counts) - Math.min(...counts)).toBeGreaterThan(1);
            }
            at = plan;
        }
    });

    it('finds nothing where there is nothing', () => {
        const P = 256;
        const scout = new Scout(program('z^2+c'), 100, seeded(3));
        expect(
            scout.plan({
                x: fromDecimal('1.5', P),
                y: fromDecimal('1.5', P),
                P,
                zoom: 8,
                reach: [0.8, 0.8],
                stride: 4,
            }),
        ).toBeNull();
    });
});
