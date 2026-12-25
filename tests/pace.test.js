// The pacing on simulated phones: no way to time the GPU, a queue of work it gets to when it can, and a
// picture that never runs out of detail to draw.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Pace } from '../src/engine/pace.js';

const SCENE = { program: { weight: 1, shape: 'x' }, live: false };
const PROGRAM = { used: true };
const OVERHEAD = 2.5; // ms the GPU needs per frame whatever we do

afterEach(() => vi.restoreAllMocks());

/**
 * Zooms for a while on a phone that does `rate` units per ms but is `believed` to do another number.
 * `busy` is how often something else holds the page up for 25 ms, `lag` how many frames late the browser
 * tells that work is done.
 */
function zoomOn({ rate, believed = 400, hz = 60, busy = 0, lag = 0, seconds = 30 }) {
    let time = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => time);
    let seed = 5;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    let sync;
    const display = 1000 / hz;
    let free = time; // when the GPU is done with all it has been given
    const known = {
        getExtension: () => null,
        fenceSync: () => (sync = { done: Infinity }),
        getSyncParameter: ({ done }) => done <= time,
        SIGNALED: true,
        // reading something back takes until everything before it is done, and a little longer
        readPixels: () => (time = Math.max(time, free) + 0.7),
    };
    const gl = new Proxy(known, { get: (own, name) => own[name] ?? (() => ({})) });
    const pace = new Pace(gl, { direct: believed, delta: 150, live: 300 });
    const done = [0, time]; // when the GPU finished each frame
    const from = time;
    let units = 0;
    let late = 0;
    let frames = 0;
    pace.start();
    for (let last = time; time < from + 1000 * seconds;) {
        const began = time;
        // the first seconds are for getting to know the phone
        if (began > from + 2000) {
            frames++;
            if (began - last > 1.5 * display) late++;
        }
        last = began;
        pace.tick(began, true);
        pace.collect(began);
        time += 1.5 + (random() < busy ? 25 : 0);
        const steps = pace.swamped ? 0 : pace.budget('direct', SCENE, true) * pace.speed('direct', SCENE);
        const draw = () => (free = Math.max(free, time) + steps / rate);
        if (steps) pace.spend('direct', SCENE, steps, PROGRAM, draw);
        units += steps;
        pace.endWork();
        time += 1.5;
        free = Math.max(free, time) + OVERHEAD;
        done.push(free);
        sync = undefined;
        pace.endFrame(began, SCENE);
        if (sync) sync.done = done.at(-1) + 0.9 * lag * display;
        // the next frame waits for the display, and for the GPU to be done with the one before this
        time = Math.max(began + display, Math.ceil(Math.max(time, done.at(-2)) / display) * display);
    }
    return { late: late / frames, use: units / rate / (time - from), rate: pace.rates.direct };
}

describe('pacing without a timer', () => {
    for (const [name, phone, least] of [
        ['a fast phone', { rate: 2000 }, 0.4],
        ['a usual one', { rate: 400 }, 0.4],
        ['one at 120 Hz', { rate: 2000, hz: 120 }, 0.2],
        ['one saving power', { rate: 600, hz: 30 }, 0.25],
        ['a browser that tells late', { rate: 600, lag: 1 }, 0.4],
        ['one that tells even later', { rate: 600, lag: 2 }, 0.4],
        ['a slow one', { rate: 60 }, 0.4],
        ['one four times slower than it was believed to be', { rate: 184, believed: 740 }, 0.4],
        ['one a lot faster', { rate: 2000, believed: 60 }, 0.4],
    ]) {
        it(`never drops frames on ${name}, and makes good use of it`, () => {
            const { late, use } = zoomOn(phone);
            expect(late).toBeLessThan(0.01);
            expect(use).toBeGreaterThan(least);
        });
    }

    it('finds out how fast the phone is', () => {
        for (const rate of [60, 600, 6000]) {
            const seen = zoomOn({ rate, lag: 1, seconds: 10 }).rate;
            expect(seen / rate).toBeGreaterThan(0.85);
            expect(seen / rate).toBeLessThan(1.15);
        }
    });

    it('doesn’t slow down for what isn’t its doing', () => {
        const { late, use } = zoomOn({ rate: 600, busy: 0.1 });
        expect(late).toBeLessThan(0.12);
        expect(use).toBeGreaterThan(0.3);
    });
});
