import { describe, expect, it } from 'vitest';
import { C, evalDouble } from '../src/engine/formula.js';
import { DEFAULT_FRACTAL, openFractal, restForDive, saveState, savedView } from '../src/fractal.js';
import { View } from '../src/engine/view.js';
import { program } from './helpers.js';

describe('saved fractals', () => {
    it('reads views from before and after deep zoom', () => {
        expect(savedView({ zoom: 8, offset: { x: 0.7, y: -0.12 } })).toEqual({
            x: -0.7,
            y: 0.12,
            zoom: 3,
            framed: false,
        });
        const view = { x: '-0.70000000000000000001', y: '0.1', zoom: 60 };
        expect(savedView({ view, zoom: 1e18, offset: {}, framed: true })).toEqual({ ...view, framed: true });
        expect(savedView(DEFAULT_FRACTAL)).toBeNull();
    });

    it('opens what was saved long ago', () => {
        expect(openFractal(DEFAULT_FRACTAL)).toMatchObject({ julia: false, iterations: 800, cutoff: 100, relief: 0.6 });
        const old = { input: 'z^2+c', iterations: '300', inJuliaSetMode: true, juliaParam: { x: '0.1', y: 0.2 } };
        expect(openFractal(old)).toMatchObject({
            julia: true,
            iterations: 300,
            cutoff: 100,
            c: { x: 0.1, y: 0.2 },
            variables: {},
            colorScheme: 'Rainbow',
        });
    });

    it('comes back the way it was saved', () => {
        const fractal = { ...openFractal(DEFAULT_FRACTAL), relief: 0.2, julia: true, c: { x: 0.3, y: -0.1 } };
        const view = new View();
        view.width = 800;
        view.height = 600;
        view.set('-0.70000000000000000001', '0.1', 40);
        const saved = JSON.parse(JSON.stringify(saveState(fractal, view)));
        expect(openFractal(saved)).toEqual(fractal);
        expect(savedView(saved)).toMatchObject({
            x: expect.stringMatching(/^-0\.70000000000000000001/),
            zoom: 40,
            framed: true,
        });
    });

    it('keeps the 2024 tan only for fractals saved with it', () => {
        const input = 'z^2\\cdot\\tan\\left(c\\right)';
        const equation = 'vec2 temp_2 = (temp_0) / (temp_1);\nz = temp_2;';
        const fractal = openFractal({ input, equation });
        const view = new View();
        expect(saveState(fractal, view).legacyTan).toBe(true);
        expect(saveState({ ...fractal, input: 'z^2+\\tan\\left(c\\right)' }, view).legacyTan).toBe(false);

        const at = (legacyTan) => evalDouble(program('\\tan\\left(c\\right)', {}, { legacyTan }), [0, 0], [0.7, 0.2]);
        const [s, c] = [C.sin([0.7, 0.2]), C.cos([0.7, 0.2])];
        expect(at(true)).toEqual([s[0] / c[0], s[1] / c[1]]);
        expect(at(false)).toEqual(C.div(s, c));
    });
});

describe('coming to rest for a dive', () => {
    const playing = { value: 0.7, min: 0, max: 3, isPlaying: true };
    it('brings the default formula to where it folds, and leaves the rest alone', () => {
        expect(restForDive(DEFAULT_FRACTAL.input, { a: playing })).toEqual({ a: 0 });
        expect(restForDive(DEFAULT_FRACTAL.input, { a: { ...playing, isPlaying: false } })).toEqual({}); // set by hand
        expect(restForDive(DEFAULT_FRACTAL.input, { a: { ...playing, min: 0.5 } })).toEqual({});
        expect(restForDive('z^2+ac', { a: playing })).toEqual({}); // folds as it is
        expect(restForDive('z^2+c+\\left|z-a\\right|', { a: playing })).toEqual({});
    });

    it('drops terms that a resting variable has switched off', () => {
        const off = program(DEFAULT_FRACTAL.input, { a: 0 });
        expect(off.shape).toBe(program('z^2+c').shape);
        expect(program(DEFAULT_FRACTAL.input, { a: 0 }, { specialize: false }).shape).toBe(
            program(DEFAULT_FRACTAL.input, { a: 0.4 }, { specialize: false }).shape,
        );
    });
});

it('knows that some formulas are far heavier than others', () => {
    expect(program('z^2+c').weight).toBe(1);
    expect(program('\\sin\\left(z^a+c\\right)', { a: 3.201 }).weight).toBeGreaterThan(6);
    expect(program('z^2+c+\\sin\\left(c\\right)').weight).toBeLessThan(1.3); // what only involves c is computed once
});
