import { describe, expect, it } from 'vitest';
import { Level, TILE, View } from '../src/engine/view.js';

describe('view', () => {
    it('undoes a slide exactly, 10^300 deep', () => {
        const view = new View();
        Object.assign(view, { width: 1600, height: 1000 });
        view.set('-0.75', '0.1', 1000);
        view.fit();
        const { x, y } = view;
        view.pan(37.25, -911.5);
        expect(view.x).not.toBe(x);
        view.pan(-37.25, 911.5);
        expect([view.x, view.y]).toEqual([x, y]);
    });

    it('keeps the point under the cursor still while zooming', () => {
        const view = new View();
        Object.assign(view, { width: 1600, height: 1000 });
        view.set('0.2', '0.3', 400);
        view.fit();
        const under = (v) => {
            const u = 2 ** (600 - v.density);
            return [
                Number((v.x - x0) >> BigInt(v.P - 600)) + 500 * u,
                Number((v.y - y0) >> BigInt(v.P - 600)) - 200 * u,
            ];
        };
        const { x: x0, y: y0 } = view;
        const before = under(view);
        view.zoomAt(500, 200, 3.7);
        under(view).forEach((v, i) => expect(Math.abs(v - before[i])).toBeLessThan(1e-6 * 2 ** (600 - view.density)));
    });

    it('nests tiles across levels', () => {
        const view = new View();
        Object.assign(view, { width: 1600, height: 1000 });
        view.set('-0.123456789', '0.987654321', 200);
        view.fit();
        const fine = new Level(212, view);
        const coarse = new Level(209, view);
        for (const [x, y] of [
            [0, 0],
            [5, -3],
            [-17, 40],
        ]) {
            const at = coarse.parentOf(fine, x, y);
            const shiftUp = 3n;
            expect(((coarse.ox + BigInt(at.x)) << shiftUp) + BigInt(at.fx)).toBe(fine.ox + BigInt(x));
            expect(((coarse.oy + BigInt(at.y)) << shiftUp) + BigInt(at.fy)).toBe(fine.oy + BigInt(y));
            expect(at.n).toBe(8);
        }
        expect(fine.locate(view).every((v) => v >= 0 && v < TILE)).toBe(true);
    });
});
