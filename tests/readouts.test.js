// What the interface says and does, apart from React.
import { describe, expect, it } from 'vitest';
import { fullSize, magnification } from '../src/ui/depth.js';
import { advance, passTime, stepFor } from '../src/ui/variables.js';

describe('depth', () => {
    it('writes magnifications people can read', () => {
        expect(magnification(0)).toEqual({ lead: '1.0', power: 0 });
        expect(magnification(Math.log2(48123))).toEqual({ lead: '48,000', power: 0 });
        expect(magnification(1000)).toEqual({ lead: '1.1', power: 301 });
        expect(magnification(Math.log2(9.99e8))).toEqual({ lead: '1.0', power: 9 }); // not 10.0 × 10⁸
    });

    it('compares the whole fractal to things of its size', () => {
        // at 1× it's about as wide as the screen: 2.7 / 2 of 1000 px at 96 to the inch, or 0.36 m
        const at = (metres) => fullSize(Math.log2(metres / 0.3572), 1000);
        expect(at(11)).toBeNull();
        expect(at(13)).toEqual({ thing: 'a bus' });
        expect(at(1.3e7)).toEqual({ thing: 'Earth' });
        expect(at(9e26)).toEqual({ thing: 'the observable universe' });
        expect(at(9e40)).toEqual({ universes: 14 });
    });
});

describe('a playing variable', () => {
    const v = { value: 0.5, min: 0, max: 2, step: 0.01, speed: 50, playMode: 'bounce' }; // half a unit per second

    it('moves with the clock', () => {
        expect(advance(v, 0.1).value).toBeCloseTo(0.55);
        expect(advance({ ...v, step: '-0.01' }, 0.1).value).toBeCloseTo(0.45);
        expect(passTime(v)).toBeCloseTo(4);
    });

    it('turns around, wraps or keeps going at the end of its range', () => {
        const end = { ...v, value: 1.99 };
        expect(advance(end, 0.1)).toMatchObject({ step: -0.01, value: expect.closeTo(1.96) });
        expect(advance({ ...v, value: 0.01, step: -0.01 }, 0.1)).toMatchObject({
            step: 0.01,
            value: expect.closeTo(0.04),
        });
        expect(advance({ ...end, playMode: 'loop' }, 0.1).value).toBeCloseTo(0.04);
        expect(advance({ ...v, playMode: 'loop', step: -0.01, value: 0.01 }, 0.1).value).toBeCloseTo(1.96);
        expect(advance({ ...end, playMode: 'rise' }, 0.1).value).toBeCloseTo(2.04);
    });

    it('stays in range whatever was typed into its fields', () => {
        expect(advance({ ...v, value: 9 }, 0.1).value).toBeLessThanOrEqual(2);
        expect(advance({ ...v, max: '' }, 0.1).value).toBe(0);
        expect(advance({ ...v, min: 2, max: 0 }, 0.1).value).toBeCloseTo(0.55);
        expect(advance({ ...v, step: '' }, 0.1).value).toBeCloseTo(0.5);
        expect(passTime({ ...v, step: 0 })).toBe(Infinity);
    });

    it('changes speed without changing direction', () => {
        expect(passTime({ ...v, ...stepFor(v, 10) })).toBeCloseTo(10);
        expect(stepFor({ ...v, step: -0.01 }, 10).step).toBeLessThan(0);
    });
});
