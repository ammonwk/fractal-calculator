import { C, compileFormula, evalDouble } from '../src/engine/formula.js';
import { BigContext, bigDerivative, bigEvaluator, fromDecimal, toDecimal, toNumber } from '../src/engine/bigfixed.js';
import { jet } from '../src/engine/jets.js';
import { FIRST_LEVEL, OrbitBuilder } from '../src/engine/orbit.js';
import { Level, TILE, View } from '../src/engine/view.js';
import { deltaCode, directCode } from '../src/engine/codegen.js';
import { DEFAULT_FRACTAL, formulaSettings, readFormula, restForDive, restored, savedView } from '../src/fractal.js';
import { parseShader, recoverLatex } from '../src/recover.js';
import { Field } from '../src/engine/field.js';
import { Scout } from '../src/engine/scout.js';
import { formatMagnification } from '../src/components/Controls/ZoomReadout.jsx';

const program = (latex, params = {}, options) => compileFormula(readFormula(latex, Object.fromEntries(Object.entries(params).map(([k, value]) => [k, { value }]))).ast, params, options);

// formulas people have actually saved
const SAVED = [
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

describe('arbitrary precision', () => {
    const k = new BigContext(400), num = (v) => toNumber(v, 400);

    it.each(['exp', 'log', 'sin', 'cos', 'sqrt'])('%s agrees with doubles', (f) => {
        for (const a of [[1.2, -0.7], [-2.5, 1.1], [-0.3, -3.3], [0.01, 2]]) {
            const got = k[f](k.complex(a)).map(num), want = C[f](a);
            got.forEach((v, i) => expect(v).toBeCloseTo(want[i], 11));
        }
    });

    it('stays accurate far beyond double precision', () => {
        const x = k.complex([1.234, -2.5]);
        const close = (a, b) => a.forEach((v, i) => expect((v - b[i]) ** 2n < 1n << 40n).toBe(true));     // within 2^-380
        close(k.exp(k.log(x)), x);
        close(k.sqr(k.sqrt(x)), x);
        const s = k.sqr(k.sin(x)), c = k.sqr(k.cos(x));
        close([s[0] + c[0], s[1] + c[1]], [k.one, 0n]);
    });

    it('round-trips decimals', () => {
        const text = '-1.76877883320980374602133129480987123';
        expect(toDecimal(fromDecimal(text, 400), 400, 60)).toBe(text);
        expect(toDecimal(fromDecimal('-1.25e-30', 400), 400, 40)).toBe('-0.00000000000000000000000000000125');
    });
});

describe('formulas', () => {
    it.each(SAVED)('derivatives of %s match finite differences', (latex, params) => {
        const p = program(latex, params), k = new BigContext(300);
        const z = [0.31, -0.42], c = [-0.4, 0.6], h = 1e-5;
        const f = (a, b) => evalDouble(p, a, b), diff = (a, b, d) => C.sub(a, b).map((v) => v / d);
        const j = jet(p, z, c);
        const near = (got, want, eps) => expect(C.abs(C.sub(got, want))).toBeLessThan(eps * (1 + C.abs(want)));
        near(j.z, diff(f([z[0] + h, z[1]], c), f([z[0] - h, z[1]], c), 2 * h), 1e-8);
        near(j.c, diff(f(z, [c[0] + h, c[1]]), f(z, [c[0] - h, c[1]]), 2 * h), 1e-8);
        const [dz, dc] = bigDerivative(p, k, k.complex(z), k.complex(c));
        near(dz.map((v) => toNumber(v, 300)), j.z, 1e-12);
        near(dc.map((v) => toNumber(v, 300)), j.c, 1e-12);
    });

    it('turns every saved formula into shader code', () => {
        for (const [latex, params] of SAVED) for (const julia of [null, [0.3, -0.2]]) {
            const p = program(latex, params, { julia });
            expect(directCode(p).result).toBeTruthy();
            expect(deltaCode(p).stepFn || deltaCode(p).restFn).toMatch(/return/);
        }
    });

    it('keeps the same program when only a variable moves', () => {
        const shape = (a) => program('z^a+c', { a }, { specialize: false }).shape;
        expect(shape(2)).toBe(shape(2.37));
        expect(program('z^a+c', { a: 2 }).shape).not.toBe(shape(2));
    });

    it('explains mistakes', () => {
        expect(() => readFormula('z^2+q')).toThrow("Invalid variable 'q'");
        expect(() => readFormula('\\frac{1}{z}+c')).toThrow('divide by zero');
    });
});

// The shader's algorithm in doubles: follow the difference from the reference orbit, jumping where
// the table allows, re-anchoring near 0. Compared with iterating the pixel itself exactly.
function difference(result, dx, dy, radius) {
    const { orbit: o, bla } = result, { coef, square, meta, offsets, top } = bla, end = result.parts[0].end;
    let x = 0, y = 0, m = 0, n = 0, jumps = 0;
    while (n < 20000) {
        const size = Math.max(Math.log2(Math.hypot(x, y)), -1e29);
        if (m > 0 && o[4 * m + 3] > size) {
            let k = FIRST_LEVEL, j = (m - 1) >> k;
            while (k < top && !(j & 1) && meta[4 * (offsets[k + 1] + (j >> 1)) + 2] > size) { k++; j >>= 1; }
            const i = 4 * (offsets[k] + j), A = 2 ** meta[i], B = 2 ** meta[i + 1], D = 2 ** meta[i + 3], sx = x * x - y * y, sy = 2 * x * y;
            [x, y] = [
                (coef[i] * x - coef[i + 1] * y) * A + (square[i] * sx - square[i + 1] * sy) * D + (coef[i + 2] * dx - coef[i + 3] * dy) * B,
                (coef[i] * y + coef[i + 1] * x) * A + (square[i] * sy + square[i + 1] * sx) * D + (coef[i + 2] * dy + coef[i + 3] * dx) * B,
            ];
            m += 1 << k; n += 1 << k; jumps++;
        } else {
            const ax = 2 * o[4 * m] + x, ay = 2 * o[4 * m + 1] + y;
            [x, y] = [x * ax - y * ay + dx, x * ay + y * ax + dy];
            m++; n++;
        }
        const zx = o[4 * m] + x, zy = o[4 * m + 1] + y, zz = zx * zx + zy * zy;
        if (zz > radius * radius) return { n, jumps };
        if (zz < x * x + y * y || m >= end) { x = zx; y = zy; m = 0; }
    }
    return { n, jumps };
}

describe('deep zoom', () => {
    const place = { x: '-0.53479049099225814634063145', y: '0.53245371874596068205659841', bits: 69 };       // samples 2^-69 apart

    it('jumping along the reference orbit gives the exact iteration count', () => {
        const P = 256, p = program('z^2+c');
        const cx = fromDecimal(place.x, P), cy = fromDecimal(place.y, P);
        const builder = new OrbitBuilder({ program: p, P, cx, cy, maxIter: 20000, radius: 100, resolution: place.bits + 40, log2dc: 10 - place.bits });
        expect(builder.run(60000)).toBe(true);
        const result = builder.finish();
        expect(result.bla.top).toBeGreaterThan(5);
        const k = new BigContext(P);
        let jumps = 0;
        for (const [px, py] of [[0, 0], [310, -120], [-400, 77], [55, 260], [-123, -321]]) {
            const c = [cx + (BigInt(px) << BigInt(P - place.bits)), cy + (BigInt(py) << BigInt(P - place.bits))], step = bigEvaluator(p, k, c);
            let z = [0n, 0n], n = 0;
            do { z = step(z); n++; } while (Math.hypot(toNumber(z[0], P), toNumber(z[1], P)) <= 100);
            const got = difference(result, px * 2 ** -place.bits, py * 2 ** -place.bits, 100);
            expect(got.n).toBe(n);
            jumps += got.jumps;
        }
        expect(jumps).toBeGreaterThan(20);
    });

    it('recognises an orbit that repeats, at any depth', () => {
        const P = 4096, builder = new OrbitBuilder({ program: program('z^2+c'), P, cx: 0n, cy: 1n << BigInt(P), maxIter: 1e6, radius: 100, resolution: 4000, log2dc: -3980 });
        builder.run(60000);
        expect(builder.finish().parts[0]).toMatchObject({ escaped: false, loop: expect.any(Number) });
        expect(builder.length).toBeLessThan(20);
    });
});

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
        const under = (v) => { const u = 2 ** (600 - v.density); return [Number((v.x - x0) >> BigInt(v.P - 600)) + 500 * u, Number((v.y - y0) >> BigInt(v.P - 600)) - 200 * u]; };
        const { x: x0, y: y0 } = view, before = under(view);
        view.zoomAt(500, 200, 3.7);
        under(view).forEach((v, i) => expect(Math.abs(v - before[i])).toBeLessThan(1e-6 * 2 ** (600 - view.density)));
    });

    it('nests tiles across levels', () => {
        const view = new View();
        Object.assign(view, { width: 1600, height: 1000 });
        view.set('-0.123456789', '0.987654321', 200);
        view.fit();
        const fine = new Level(212, view), coarse = new Level(209, view);
        for (const [x, y] of [[0, 0], [5, -3], [-17, 40]]) {
            const at = coarse.parentOf(fine, x, y), shiftUp = 3n;
            expect(((coarse.ox + BigInt(at.x)) << shiftUp) + BigInt(at.fx)).toBe(fine.ox + BigInt(x));
            expect(((coarse.oy + BigInt(at.y)) << shiftUp) + BigInt(at.fy)).toBe(fine.oy + BigInt(y));
            expect(at.n).toBe(8);
        }
        expect(fine.locate(view).every((v) => v >= 0 && v < TILE)).toBe(true);
    });
});

describe('saved fractals', () => {
    it('reads views from before and after deep zoom', () => {
        expect(savedView({ zoom: 8, offset: { x: 0.7, y: -0.12 } })).toEqual({ x: -0.7, y: 0.12, zoom: 3 });
        const view = { x: '-0.70000000000000000001', y: '0.1', zoom: 60 };
        expect(savedView({ view, zoom: 1e18, offset: {} })).toBe(view);
        expect(formulaSettings(DEFAULT_FRACTAL)).toMatchObject({ julia: false, iterations: 800, cutoff: 100 });
    });

    it('keeps the 2024 tan only for fractals saved with it', () => {
        const old = { input: 'z^2\\cdot\\tan\\left(c\\right)', equation: 'vec2 temp_2 = (temp_0) / (temp_1);\nz = temp_2;' };
        expect(formulaSettings(old).legacyTan).toBe(true);
        expect(readFormula('z^2+\\tan\\left(c\\right)', {}, old).legacyTan).toBe(false);
        const at = (legacyTan) => evalDouble(compileFormula(readFormula('\\tan\\left(c\\right)').ast, {}, { legacyTan }), [0, 0], [0.7, 0.2]);
        const [s, c] = [C.sin([0.7, 0.2]), C.cos([0.7, 0.2])];
        expect(at(true)).toEqual([s[0] / c[0], s[1] / c[1]]);
        expect(at(false)).toEqual(C.div(s, c));
    });

    it('writes magnifications people can read', () => {
        expect(formatMagnification(0)).toBe('1.0×');
        expect(formatMagnification(Math.log2(48123))).toBe('48,000×');
        expect(formatMagnification(1000)).toBe('1.1 × 10³⁰¹');
    });
});

// What the graphics card would compute for a piece of saved shader code.
function runShader(n, z, c) {
    if (typeof n === 'number') return n;
    if (n === 'z') return z;
    if (n === 'c') return c;
    const [a, b] = n.slice(1).map((v) => runShader(v, z, c)), each = (f) => (Array.isArray(a) ? a.map((v, i) => f(v, b[i])) : f(a, b));
    switch (n[0]) {
        case '+': return each((x, y) => x + y);
        case '-': return each((x, y) => x - y);
        case '*': return a * b;
        case '/': return a / b;
        case '.x': return a[0];
        case '.y': return a[1];
        case 'vec2': return [a, b];
        case 'length': return Math.hypot(...a);
        case 'atan': return Math.atan2(a, b);
        case 'log': return Math.log(a);
        case 'abs': return Math.abs(a);
        case 'complexMul': return C.mul(a, b);
        case 'complexDiv': return C.div(a, b);
        case 'complexExp': return C.exp(a);
        case 'complexPow': return C.exp(C.mul(b, C.log(a)));
        default: throw new Error(n[0]);
    }
}

describe('shares saved without a readable formula', () => {
    const log = (v) => `vec2(log(length(${v})), atan(${v}.y, ${v}.x))`, times = (a, b) => `vec2(${a}.x * ${b}.x - ${a}.y * ${b}.y, ${a}.x * ${b}.y + ${a}.y * ${b}.x)`;
    it.each([
        [`vec2 temp_0 = (${times('z', 'z')} + c); z = temp_0;`, 'z^{2}+c'],
        [`vec2 temp_0 = (${times(times(times('z', 'z'), 'z'), 'z')} + c); z = temp_0;`, 'z^{4}+c'],
        [`z = complexExp(${times('z', log('c'))});`, 'c^{z}'],
        ['vec2 temp_0 = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y); vec2 temp_1 = complexPow(c, vec2(-5.915, 0.0)); vec2 temp_2 = (temp_0 + temp_1); z = temp_2;', 'z^{2}+c^{-5.915}'],
        ['vec2 temp_0 = complexDiv(z, c); vec2 temp_1 = complexPow(c, z); vec2 temp_2 = (temp_0 + temp_1); vec2 temp_3 = (temp_2 - vec2((0.37 / 2.0), 0.0)); z = temp_3;', '\\frac{z}{c}+c^{z}-0.185'],
        ['vec2 temp_0 = (z - c); vec2 temp_1 = (c - temp_0); vec2 temp_2 = complexMul(temp_0, temp_1); vec2 temp_3 = complexPow(temp_2, vec2(2.0, 0.0)); z = temp_3;', '\\left(\\left(z-c\\right)\\cdot \\left(c-\\left(z-c\\right)\\right)\\right)^{2}'],
    ])('%s', (code, latex) => {
        expect(recoverLatex(code)).toBe(latex);
        const p = program(latex);
        for (const [z, c] of [[[0.3, -0.8], [-0.5, 0.6]], [[1.1, 0.2], [0.7, -0.4]]]) {
            const want = runShader(parseShader(code), z, c);
            evalDouble(p, z, c).forEach((v, i) => expect(v).toBeCloseTo(want[i], 9));
        }
    });

    it('prefers the formula that was typed, and survives having neither', () => {
        const equation = 'vec2 temp_0 = (z + c); z = temp_0;';
        expect(restored({ input: 'z^2+c', equation }).input).toBe('z^2+c');
        expect(restored({ input: 'z^2+cq', equation }).input).toBe('z+c');
        expect(restored({ equation: 'gl_FragColor = 1' }).input).toBe('');
    });
});

const seeded = (seed) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

describe('escape counts on the CPU', () => {
    const exact = (p, x, y, P, limit) => {
        const k = new BigContext(P), at = [x, y], step = bigEvaluator(p, k, at);
        let z = p.julia ? at : [0n, 0n];
        for (let n = 1; n <= limit; n++) {
            z = step(z);
            const size = Math.hypot(toNumber(z[0], P), toNumber(z[1], P));
            if (size > 100) return n - Math.log(Math.log(size) / Math.log(100)) / Math.log(p.degree);
        }
        return Infinity;
    };
    it.each([
        ['z^2+c', {}, '-0.6', '0', 0],
        ['z^2+c+az-\\frac{a}{2}', { a: 0.185 }, '-0.678657907791945402831146', '0.426664829985944848989021', 55],
        ['z^2+c+\\frac{1}{z+a}', { a: 3.95 }, '-0.6', '0.1', 3],
        ['z^2+\\left|z\\right|c+c', {}, '-0.4', '0.5', 4],
        ['z^2+c', {}, '0', '1', 800],
        ['z^2+c', {}, '0', '1', 3000],
    ])('%s %o near %s, %s at 2^%d', (latex, params, x, y, zoom) => {
        const p = program(latex, params), P = zoom + 200, random = seeded(5), at = (v, g) => v + (BigInt(Math.round(g * 2 ** 40)) << BigInt(P - 40 - zoom));
        // away from the starting point, whose orbit is special
        const cx = at(fromDecimal(x, P), 0.171), cy = at(fromDecimal(y, P), -0.402), f = new Field({ program: p, P, cx, cy, maxIter: 9000, radius: 100, resolution: zoom + 40, log2dc: 1.5 - zoom }, -zoom);
        for (let i = 0; i < 12; i++) {
            const gx = Math.round((random() * 2 - 1) * 2 ** 40) / 2 ** 40, gy = Math.round((random() * 2 - 1) * 2 ** 40) / 2 ** 40, got = f.count(gx, gy);
            const want = exact(p, at(cx, gx), at(cy, gy), P, got < Infinity ? got + 5 : 3000);
            if (want === Infinity) expect(got).toBe(Infinity); else expect(got).toBeCloseTo(want, 2);
        }
    });
});

describe('the scout', () => {
    it.each([
        ['z^2+c', {}, '-0.7', '0.12', 0, 2],
        ['z^2+c+az-\\frac{a}{2}', { a: 0.25 }, '-0.7', '0.12', 0, 2],
        ['z^2+c', {}, '0', '1', 1000, 1],
    ])('never flies %s %o into an empty place', (latex, params, x, y, from, plans) => {
        const p = program(latex, params), scout = new Scout(p, 100, seeded(9));
        let P = Math.max(128, from + 200), at = { x: fromDecimal(x, P), y: fromDecimal(y, P), P };
        for (let zoom = from; zoom < from + 4 * plans; zoom += 4) {
            const plan = scout.plan({ ...at, zoom, reach: zoom === from ? [0.8, 0.8] : [0.36, 0.36], stride: 4, quick: true });
            expect(plan).not.toBeNull();
            // look at the chosen place afresh, from a reference of its own
            const f = new Field({ program: p, P: plan.P, cx: plan.x, cy: plan.y, maxIter: 9000, radius: 100, resolution: Math.ceil(zoom) + 60, log2dc: 1.5 - zoom }, -zoom);
            for (const r of [2 ** -4, 2 ** -9]) {
                const counts = Array.from({ length: 32 }, (_, i) => f.count(r * Math.cos(i / 5.1), r * Math.sin(i / 5.1)));
                expect(Math.max(...counts) - Math.min(...counts)).toBeGreaterThan(1);
            }
            at = plan;
        }
    });

    it('finds nothing where there is nothing', () => {
        const P = 256, scout = new Scout(program('z^2+c'), 100, seeded(3));
        expect(scout.plan({ x: fromDecimal('1.5', P), y: fromDecimal('1.5', P), P, zoom: 8, reach: [0.8, 0.8], stride: 4 })).toBeNull();
    });
});

describe('coming to rest for a dive', () => {
    const playing = { value: 0.7, min: 0, max: 3, isPlaying: true };
    it('brings the default formula to where it folds, and leaves the rest alone', () => {
        expect(restForDive(DEFAULT_FRACTAL.input, { a: playing })).toEqual({ a: 0 });
        expect(restForDive(DEFAULT_FRACTAL.input, { a: { ...playing, isPlaying: false } })).toEqual({});     // set by hand
        expect(restForDive(DEFAULT_FRACTAL.input, { a: { ...playing, min: 0.5 } })).toEqual({});
        expect(restForDive('z^2+ac', { a: playing })).toEqual({});                                            // folds as it is
        expect(restForDive('z^2+c+\\left|z-a\\right|', { a: playing })).toEqual({});
    });

    it('drops terms that a resting variable has switched off', () => {
        const off = program(DEFAULT_FRACTAL.input, { a: 0 });
        expect(off.shape).toBe(program('z^2+c').shape);
        expect(program(DEFAULT_FRACTAL.input, { a: 0 }, { specialize: false }).shape).toBe(program(DEFAULT_FRACTAL.input, { a: 0.4 }, { specialize: false }).shape);
    });
});

it('knows that some formulas are far heavier than others', () => {
    expect(program('z^2+c').weight).toBe(1);
    expect(program('\\sin\\left(z^a+c\\right)', { a: 3.201 }).weight).toBeGreaterThan(6);
    expect(program('z^2+c+\\sin\\left(c\\right)').weight).toBeLessThan(1.3);      // what only involves c is computed once
});
