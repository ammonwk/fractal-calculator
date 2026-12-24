// What tools/verify.mjs can ask of the renderer, as functions on `window`.
import { Engine } from '/src/engine/engine.js';
import { Gestures } from '/src/engine/gestures.js';
import { STORED } from '/src/engine/tiles.js';
import { TILE } from '/src/engine/view.js';
import { engineSettings, readFormula } from '/src/fractal.js';

const canvas = document.getElementById('c');
let failure = null;
const engine = new Engine(canvas, {
    onError: (error) => {
        failure = error;
    },
});
const gestures = new Gestures(engine, canvas);

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** Waits until there's nothing left to draw. */
async function settled() {
    for (let quiet = 0; quiet < 4;) {
        await frame();
        if (failure) throw failure;
        quiet = engine.raf || engine.next ? 0 : quiet + 1;
    }
}

/** Shows a formula, and returns the length of the reference orbit it took, if any. */
async function show({ tex, params = {}, julia = null, x = '-0.6', y = '0', zoom = 0 }) {
    const variables = Object.fromEntries(Object.entries(params).map(([name, value]) => [name, { value }]));
    const [cx, cy] = julia || [0, 0];
    engine.setView(x, y, zoom);
    engine.setFormula(
        engineSettings(
            { julia: !!julia, c: { x: cx, y: cy }, iterations: 800, cutoff: 100 },
            readFormula(tex, variables),
        ),
    );
    await settled();
    return { orbit: engine.references.current?.length };
}

/** Raw values of random finished samples on screen, with their exact position as fixed-point integers. */
function samples(count) {
    const { gl, tiles } = engine;
    const level = tiles.level(engine.L);
    const { x0, x1, y0, y1 } = tiles.range(level);
    const finished = [...level.tiles.values()].filter(
        (t) => t.slot >= 0 && t.x >= x0 && t.x <= x1 && t.y >= y0 && t.y <= y1,
    );
    finished.sort((a, b) => a.y - b.y || a.x - b.x);
    let seed = 7;
    const random = (n) => {
        seed = (seed * 48271) % 2147483647;
        return seed % n;
    };
    const contents = new Map();
    const read = (tile) => {
        if (!contents.has(tile)) {
            const { x, y, layer } = tiles.slotOf(tile);
            const values = new Uint32Array(STORED * STORED * 2);
            gl.bindFramebuffer(gl.FRAMEBUFFER, tiles.valueFbo[layer]);
            gl.readPixels(x, y, STORED, STORED, gl.RG_INTEGER, gl.UNSIGNED_INT, values);
            contents.set(tile, values);
        }
        return contents.get(tile);
    };
    // the middle of the sample, so twice as fine as they are
    const position = (origin, tile, i) => (((origin + BigInt(tile)) * BigInt(TILE) + BigInt(i)) * 2n + 1n).toString();
    return Array.from({ length: finished.length ? count : 0 }, () => {
        const tile = finished[random(finished.length)];
        const [i, j] = [random(TILE), random(TILE)];
        const at = 2 * ((j + 1) * STORED + i + 1);
        const [a, b] = read(tile).subarray(at, at + 2);
        return {
            x: position(level.ox, tile.x, i),
            y: position(level.oy, tile.y, j),
            bits: level.L + 1,
            status: a >>> 28,
            count: (a & 0x0fffffff) + (b & 1023) / 1024,
        };
    });
}

const pen = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });

/** Cuts the picture into columns x rows square patches, starting at (left, top), and returns what `see` makes of each one's pixels. */
function patches(size, columns, rows, left, top, see) {
    pen.canvas.width = canvas.width;
    pen.canvas.height = canvas.height;
    pen.drawImage(canvas, 0, 0);
    const width = columns * size;
    const { data } = pen.getImageData(left, top, width, rows * size);
    return Array.from({ length: columns * rows }, (_, n) => {
        const pixels = [];
        const from = (Math.floor(n / columns) * width + (n % columns)) * size;
        for (let k = 0; k < size * size; k++) {
            const at = 4 * (from + Math.floor(k / size) * width + (k % size));
            pixels.push([data[at], data[at + 1], data[at + 2]]);
        }
        return see(pixels);
    });
}

const sum = (pixels, channel) => pixels.reduce((total, p) => total + p[channel], 0);
/** The average colour of every 12 x 12 patch. */
const averages = () =>
    patches(12, Math.floor(canvas.width / 12), Math.floor(canvas.height / 12), 0, 0, (pixels) =>
        [0, 1, 2].map((k) => sum(pixels, k) / 144),
    );

/** Share of the middle of the screen that holds detail. */
function detail() {
    const size = 16;
    const side = Math.floor((0.6 * canvas.height) / size);
    const busy = patches(
        size,
        side,
        side,
        (canvas.width - side * size) / 2,
        (canvas.height - side * size) / 2,
        (pixels) => {
            const brightness = pixels.map(([r, g, b]) => r + g + b);
            return Math.max(...brightness) - Math.min(...brightness) > 90;
        },
    );
    return busy.filter(Boolean).length / busy.length;
}

/** Calls `look` every so often while zooming at a steady rate, straight at the middle or wherever the autopilot likes. */
async function whileZooming(rate, target, moments, look) {
    const start = performance.now();
    gestures.setDrive(rate, target);
    for (const moment of moments) {
        while (performance.now() - start < 1000 * moment) await frame();
        look();
    }
    gestures.setDrive(0);
}

/**
 * Dives straight down for a while, then redraws what was on screen along the way at leisure. Returns
 * the share of the screen that looked wrong at each moment.
 */
async function dive({ speed, seconds, ...place }) {
    const { view } = engine;
    const seen = [];
    await show(place);
    const moments = [1, 2, 3, 4, 5].map((n) => (n * seconds) / 5);
    await whileZooming(speed, [0, 0], moments, () => {
        const { x, y, P, zoom } = view;
        seen.push({ at: { x, y, P, zoom }, then: averages() });
    });
    const out = [];
    for (const { at, then } of seen) {
        Object.assign(view, at);
        engine.wake();
        await settled();
        engine.wake();
        await frame();
        const wrong = averages().filter((now, i) => now.some((v, k) => Math.abs(v - then[i][k]) > 28));
        out.push({ zoom: at.zoom, wrong: wrong.length / then.length });
    }
    return out;
}

/** Lets the autopilot fly. Returns how much of the middle of the screen held detail, once a second, and how far it went. */
async function fly({ speed, seconds, ...place }) {
    await show(place);
    const seen = [];
    const from = engine.view.zoom;
    const moments = Array.from({ length: seconds - 2 }, (_, i) => i + 3);
    await whileZooming(speed, null, moments, () => seen.push(detail()));
    return { seen, from, to: engine.view.zoom };
}

/**
 * Opens a formula the way a fast phone would: no way to time the GPU, and a high speed remembered from
 * something easier. Returns the most GPU time any frame's work took, in ms. Phones cut off whoever overdoes it.
 */
async function strain(what) {
    const { gl, pace } = engine;
    const timer = pace.timer;
    const { spend } = pace;
    const asked = [];
    pace.timer = null;
    Object.assign(pace.rates, { direct: 20000, delta: 4000 });
    pace.spend = (...args) => {
        const query = gl.createQuery();
        gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
        spend.apply(pace, args);
        gl.endQuery(timer.TIME_ELAPSED_EXT);
        asked.push({ query, frame: engine.tiles.frame });
    };
    await show(what);
    const took = new Map();
    for (const { query, frame: n } of asked) {
        while (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) await frame();
        took.set(n, (took.get(n) || 0) + gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6);
    }
    return Math.max(...took.values());
}

/**
 * Moves a slider for a while after `learning` from an easier view. Returns the GPU time each picture
 * took, in ms, as on a phone, which can't measure that itself.
 */
async function slide({ tex, name, from, step, seconds, ...place }) {
    const settings = (value) =>
        engineSettings(
            { julia: false, c: { x: 0, y: 0 }, iterations: 800, cutoff: 100 },
            readFormula(tex, { [name]: { value } }),
        );
    const { gl, pace } = engine;
    const { timer, spend } = pace;
    const queries = [];
    let value = from;
    const play = async (by, ms) => {
        for (const start = performance.now(); performance.now() - start < ms; await frame()) {
            value += by;
            engine.setFormula({ ...settings(value), animating: true });
        }
    };
    pace.timer = null;
    await play(1e-3, 2000);
    engine.setFormula(settings(from));
    engine.setView(place.x, place.y, place.zoom);
    await settled();
    pace.spend = (kind, ...args) => {
        if (kind !== 'live') {
            spend.call(pace, kind, ...args);
            return;
        }
        const query = gl.createQuery();
        gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
        spend.call(pace, kind, ...args);
        gl.endQuery(timer.TIME_ELAPSED_EXT);
        queries.push(query);
    };
    value = from;
    await play(step, 1000 * seconds);
    const took = [];
    for (const query of queries) {
        while (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) await frame();
        took.push(gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6);
    }
    return took;
}

Object.assign(window, { engine, gestures, frame, show, settled, samples, dive, fly, strain, slide, ready: true });
