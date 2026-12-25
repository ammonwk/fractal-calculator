// Decides how much work the GPU gets each frame.
//
// Work is counted in units: one step of z^2 + c for every sample of a block. How many units this GPU
// does per ms is measured as we go, separately for each kind of work ('direct', 'delta' and 'live'),
// and remembered for the next visit.
import { Pixel } from './gl.js';

const MEMORY = 'juliascope.speed.3';
const FIRST_GUESS = { direct: 400, delta: 150, live: 300 };
const SLOWEST = 5; // units per ms; the slowest there is, drawing without a graphics chip, does more
const FIRST_GRANT = { direct: 4000, delta: 1500, live: 300 }; // units per frame for a formula never seen before
const AT_REST = 26; // ms of work per frame while nothing on screen is moving, on computers
// Frames that keep coming slower than this may be a slow display, or our own doing. Taking them for the
// first and working longer would make them the second, so no frame ever gets more work than one this long.
const FRAME = 1000 / 60;
const LEAST = 3; // ms of work per frame that aren't mostly overhead
const AGES = 150; // ms after which work that isn't back means the GPU is in trouble
const STUCK = 250; // ms after which nothing more is sent until it is
const RECHECK = { soonest: 30, latest: 2000 }; // ms between looks at the clock
const REMEMBERED = 24; // latest frames' work to be able to tell about

const clamp = (v, low, high) => Math.max(low, Math.min(high, v));

function remembered() {
    try {
        return JSON.parse(localStorage.getItem(MEMORY)) || {};
    } catch {
        return {};
    }
}

export class Pace {
    constructor(gl, rates = { ...FIRST_GUESS, ...remembered() }) {
        this.gl = gl;
        this.rates = rates; // units per ms
        this.granted = new Map(); // most units each formula may be given per frame
        this.interval = 16.7; // the display's frame time, as measured from
        this.recent = []; // the latest frame times
        this.share = 1; // how much of its time a moving picture can spare us
        this.last = 0; // when the last frame came
        this.lastGap = 0; // and how long after the one before
        this.steady = false; // whether frames are following each other

        this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
        this.moved = { frames: 0, late: 0 }; // how smoothly the picture has been moving
        this.done = []; // the latest frames' work: [kinds, units, ms it took]
        this.queries = []; // timed work that isn't back yet
        // where there is no timer:
        this.pixel = new Pixel(gl); // to wait for the GPU with
        this.untimed = {}; // units handed out this frame
        this.risk = 0; // ms they may take at most
        this.fences = []; // earlier frames' work that the GPU hasn't finished yet
        this.checked = new Set(); // what work has been timed: which kinds, on which formulas
        this.recheck = RECHECK.soonest; // ms from one look at the clock to the next
        this.nextCheck = 0;
        this.since = 0; // when the work being timed was started, or 0 while none is
        this.delay = 0; // ms it takes to hear of work that takes no time
        this.finishing = 0.3 * FRAME; // ms the GPU needs per frame to colour the picture and put it together
        this.lastDone = 0;
        this.alarmed = 0;
        this.compiling = false;
    }

    // ---- the clock ----

    /** Frames are about to start, after a rest. */
    start() {
        this.last = performance.now();
        this.steady = false;
    }

    /** What was under way before a long break says nothing any more. */
    forget() {
        const { gl, queries, fences } = this;
        queries.forEach(({ query }) => gl.deleteQuery(query));
        fences.forEach(({ sync }) => gl.deleteSync(sync));
        Object.assign(this, { queries: [], fences: [], untimed: {}, risk: 0, since: 0 });
    }

    /** A frame has come. Returns the ms since the last one. `moving` tells whether the picture was in motion. */
    tick(now, moving) {
        const gap = clamp(now - this.last, 1, 100);
        // Some browsers deliver frames in pairs when they're busy, a very short one after a long one, so
        // it's the average of neighbours that counts.
        const frameTime = this.steady ? (gap + this.lastGap) / 2 : gap;
        if (this.steady) {
            // the display's own frame time is about the shortest lately (timestamps jitter, so not the very shortest)
            this.recent.push(frameTime);
            if (this.recent.length > 40) this.recent.shift();
            if (this.recent.length > 8) this.interval = clamp([...this.recent].sort((x, y) => x - y)[2], 4, 34);
            // our share shrinks when frames come late and recovers after
            if (moving) {
                const late = frameTime > this.interval * 1.5;
                this.share = clamp(late ? this.share * 0.85 : this.share + 0.02, 0.3, 1);
                this.moved.frames++;
                if (gap > this.interval * 1.5) this.moved.late++;
            }
        }
        this.last = now;
        this.lastGap = gap;
        this.steady = true;
        return gap;
    }

    // ---- how much ----

    /** Whether enough is on its way to the GPU already. Small jobs may overlap, as displays run a few frames behind. */
    get swamped() {
        const { queries, fences, last, nextCheck, isDue } = this;
        return (
            queries.length >= 3 ||
            fences.length >= 3 ||
            (fences.length > 0 && last - fences[0].sent > STUCK) ||
            (fences.length > 1 && fences.reduce((ms, f) => ms + f.expected, 0) > 1.5 * AT_REST) ||
            // work to be timed has to have the GPU to itself, but some browsers are slow to tell that it's free
            (fences.length > 0 && isDue && last < nextCheck + 100)
        );
    }

    get waiting() {
        return this.queries.length > 0 || this.fences.length > 0;
    }

    /** Steps per ms and block that this scene's formula can be expected to manage. */
    speed(kind, scene) {
        return this.rates[kind] / scene.program.weight;
    }

    /** How many ms of work to hand out this frame. */
    allowance(moving) {
        const { finishing, timer } = this;
        const frame = Math.min(FRAME, this.interval);
        const most = 0.8 * frame; // leaving some air, for frames to come on time
        // There's nothing to keep smooth while the picture holds still, but phones cut off whoever keeps the
        // display waiting for the GPU.
        if (!moving) return timer ? AT_REST : most;
        // Where a picture takes that long to put together, frames are late anyway, so there may as well be
        // something new in them.
        if (finishing > most) return most;
        return Math.max(LEAST, Math.min(most - finishing, 0.65 * frame) * this.share * (this.isDue ? 0.6 : 1));
    }

    /** Whether it's time to look at the clock. That takes a few ms itself. */
    get isDue() {
        return !this.timer && this.last > this.nextCheck;
    }

    /** How many ms of tile work to hand out this frame. */
    budget(kind, scene, moving) {
        return Math.min(this.allowance(moving), this.grant(kind, scene) / this.rates[kind]);
    }

    /** How many units' worth of steps a live picture can afford, as it has to be drawn in one go. */
    liveBudget(scene) {
        return Math.min(this.rates.live * 1.4 * this.allowance(true), this.grant('live', scene)) / scene.program.weight;
    }

    /**
     * The most units to give the GPU in one frame. Speeds are only guesses, the remembered ones and the
     * weight of a formula alike, and phones cut off whoever gets them badly wrong. So a formula never
     * gets more than three times what it has already been seen to finish promptly.
     */
    grant(kind, scene) {
        return this.granted.get(`${kind}|${scene.program.shape}`) ?? FIRST_GRANT[kind];
    }

    /** A frame's work on one formula took about `ms`, waiting included. */
    judge(kind, scene, units, ms) {
        const grant = this.grant(kind, scene);
        const prompt = Math.max(45, 3 * this.interval);
        let next = grant;
        if (ms < prompt) next = Math.max(grant, units * Math.min(3, (1.5 * prompt) / ms));
        else if (ms > 2 * prompt) next = Math.max(FIRST_GRANT[kind] / 4, Math.min(grant, (units * prompt) / ms));
        if (next !== grant) this.granted.set(`${kind}|${scene.program.shape}`, Math.min(1e8, next));
    }

    scale(kinds, by) {
        for (const kind of kinds) this.rates[kind] = clamp(this.rates[kind] * by, SLOWEST, 1e6);
    }

    /** The browser has cut us off, most likely for asking too much: ask for a lot less from now on. */
    backOff() {
        this.scale(Object.keys(this.rates), 1 / 6);
        this.granted.clear();
        this.checked.clear();
        this.remember();
    }

    record(kinds, units, ms) {
        this.done.push([kinds, Math.round(units), Math.round(ms)]);
        if (this.done.length > REMEMBERED) this.done.shift();
    }

    describe() {
        const { rates, granted, share, interval, finishing, delay, timer, done, fences, last } = this;
        return {
            rates: { ...rates },
            granted: [...granted].slice(-4),
            share,
            interval,
            finishing,
            delay,
            timed: !!timer,
            done: [...done],
            // ms it should take, may take at most, and has taken
            underway: fences.map((f) => [f.kinds.join(), ...[f.expected, f.risk, last - f.sent].map(Math.round)]),
        };
    }

    remember() {
        try {
            localStorage.setItem(MEMORY, JSON.stringify(this.rates));
        } catch {
            /* private browsing */
        }
    }

    // ---- how it went ----

    /**
     * Has `draw` do so many steps' worth of work, or `most` if every guess about it is wrong, and finds
     * out how long that takes.
     */
    spend(kind, scene, steps, program, draw, most = steps) {
        const { gl, timer } = this;
        const units = steps * scene.program.weight;
        if (!program.used) program.used = this.compiling = true;
        if (!timer) {
            this.lookAtClock(`${kind}|${scene.program.shape}`);
            this.untimed[kind] = (this.untimed[kind] || 0) + units;
            this.risk += (most / steps) * (units / this.rates[kind]);
            draw();
            return;
        }
        const query = gl.createQuery();
        gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
        draw();
        gl.endQuery(timer.TIME_ELAPSED_EXT);
        this.queries.push({ query, kind, units, scene });
    }

    /** Picks up what the GPU has finished since last time. */
    collect(now) {
        this.readFences(now);
        const { gl, timer, queries } = this;
        const disjoint = timer && gl.getParameter(timer.GPU_DISJOINT_EXT);
        while (queries.length && gl.getQueryParameter(queries[0].query, gl.QUERY_RESULT_AVAILABLE)) {
            const { query, kind, units, scene } = queries.shift();
            const ms = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
            gl.deleteQuery(query);
            if (disjoint || !(ms > 0.05)) continue;
            this.record(kind, units, ms);
            this.judge(kind, scene, units, ms);
            this.learn(kind, units / this.rates[kind] / ms);
        }
    }

    /** Work of this kind went `faster` times as fast as expected. */
    learn(kind, faster) {
        this.scale([kind], 1 + (Math.min(2, faster) - 1) * (faster < 1 ? 0.8 : 0.25));
    }

    // Not every browser lets us time the GPU: Safari doesn't, nor any other on an iPhone. When frames come
    // and when work turns out to be finished says little about how long it took. So there, every now and
    // then, the page waits for a frame's work to be done and looks at the clock. That's a few ms a second
    // at most, and the only thing that tells.

    /** Work is about to be handed out. Starts the clock if it's time for that. */
    lookAtClock(work) {
        // compiling a program the first time it draws takes long, and says nothing about the work itself
        if (this.compiling) return;
        if (!this.checked.has(work)) {
            this.checked.add(work);
            this.nextCheck = 0;
            this.recheck = RECHECK.soonest;
        }
        if (this.since || !this.isDue) return;
        this.pixel.check(); // whatever is still under way
        const from = performance.now();
        this.pixel.check();
        this.since = performance.now();
        this.delay = this.since - from;
    }

    /** All of the frame's work has been handed out, and only the picture remains to be put together. */
    endWork() {
        const { since, untimed, rates, delay } = this;
        if (!since) return;
        this.pixel.check();
        const ms = Math.max(0.5, performance.now() - since - delay);
        const kinds = Object.keys(untimed);
        const expected = kinds.reduce((sum, kind) => sum + untimed[kind] / rates[kind], 0);
        if (!this.compiling) {
            // too short a time to tell anything by
            if (Math.max(expected, ms) > 1.5) kinds.forEach((kind) => this.learn(kind, expected / ms));
            // work differs from place to place, and the clock isn't that exact either
            const right = ms < 2 * expected + 1 && expected < 2 * ms + 1;
            this.recheck = right ? Math.min(RECHECK.latest, 2 * this.recheck) : RECHECK.soonest;
        }
        this.nextCheck = this.last + this.recheck;
    }

    // Work can also pile up until the phone cuts us off. So the end of each frame's work is marked with a
    // fence, and one that takes ages to come back is a warning.

    /** The frame is all handed out. `drawn` tells whether that included the picture. */
    endFrame(now, scene, drawn = true) {
        const { gl, untimed } = this;
        const kinds = Object.keys(untimed);
        if (this.timer || !kinds.length) return;
        if (this.since && drawn) {
            const from = performance.now();
            this.pixel.check();
            this.finishing += 0.3 * (Math.max(0, performance.now() - from - this.delay) - this.finishing);
        }
        this.since = 0;
        this.untimed = {};
        this.fences.push({
            sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0),
            sent: now,
            kinds,
            units: untimed,
            expected: kinds.reduce((ms, kind) => ms + untimed[kind] / this.rates[kind], 0),
            risk: this.risk,
            fair: !this.compiling,
            scene,
        });
        this.compiling = false;
        this.risk = 0;
        gl.flush();
    }

    readFences(now) {
        const { gl, fences, interval } = this;
        while (fences.length) {
            const { sync, sent, kinds, units, expected, fair, scene } = fences[0];
            const done = gl.getSyncParameter(sync, gl.SYNC_STATUS) === gl.SIGNALED;
            if (!done && now - sent < 5000) return;
            const took = now - Math.max(sent, this.lastDone);
            gl.deleteSync(sync);
            fences.shift();
            this.lastDone = now;
            this.record(kinds.join(), Math.max(...Object.values(units)), took);
            // what was sent before an alarm went off is late for the same reason, and no news
            if ((!fair && took < 1000) || sent < this.alarmed) continue;
            for (const kind of kinds) this.judge(kind, scene, units[kind], took);
            const ages = Math.max(AGES, 6 * interval, 3 * expected);
            if (took > ages) {
                this.alarmed = now;
                this.scale(kinds, Math.max(0.1, (0.5 * ages) / took));
            }
        }
    }
}
