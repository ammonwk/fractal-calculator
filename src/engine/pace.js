// Decides how much work the GPU gets each frame.
//
// Work is counted in units: one step of z^2 + c for every sample of a block. How many units this GPU
// does per ms is learned as we go, separately for each kind of work ('direct', 'delta' and 'live'),
// and remembered for the next visit.
const MEMORY = 'juliascope.speed.2';
const FIRST_GUESS = { direct: 400, delta: 150, live: 300 };
// Slower than any graphics chip there is. Frames can be slow for reasons that aren't ours, and then giving
// ourselves ever less to do makes nothing faster, only the picture coarser.
const SLOWEST = { direct: 60, delta: 25, live: 60 };
const FIRST_GRANT = { direct: 4000, delta: 1500, live: 300 }; // units per frame for a formula never seen before
const AT_REST = 26; // ms of work per frame while nothing on screen is moving
const AGES = 150; // ms after which work that isn't back means the GPU is in trouble
const STUCK = 250; // ms after which nothing more is sent until it is
const RESIGNED = 1500; // ms of doing ever less in vain before it's taken for how things are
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
        this.untimed = {}; // units handed out this frame
        this.handed = null; // what the last frame got
        this.fences = []; // earlier frames' work that the GPU hasn't finished yet
        this.backlog = []; // how many there were at the latest frames that came on time
        this.untested = 30; // frames until what's usual is put to the test
        this.light = 0; // frames that are to get little to do, for that
        this.behind = 0; // for how many frames in a row there have been more than usual
        this.kept = 0; // when it last kept up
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
        Object.assign(this, { queries: [], fences: [], untimed: {}, handed: null });
    }

    /** A frame has come. Returns the ms since the last one. `moving` tells whether the picture was in motion. */
    tick(now, moving) {
        const gap = clamp(now - this.last, 1, 100);
        // Some browsers deliver frames in pairs when they're busy, a very short one after a long one, so
        // it's the average of neighbours that counts.
        const frameTime = this.steady ? (gap + this.lastGap) / 2 : gap;
        if (!this.timer) this.readFences(now);
        if (this.steady) {
            const late = frameTime > this.interval * 1.5;
            const ours = this.timer ? late : this.isBehind(now, late, moving);
            // The display's own frame time is about the shortest lately. (Timestamps jitter, so not the very
            // shortest.) Frames that we hold up say nothing about it, unless doing less doesn't help.
            if (this.timer || !ours || now - this.kept > RESIGNED) {
                this.recent.push(frameTime);
                if (this.recent.length > 40) this.recent.shift();
                if (this.recent.length > 8) this.interval = clamp([...this.recent].sort((x, y) => x - y)[2], 4, 34);
            }
            // our share shrinks when we make frames late and recovers after
            if (moving) {
                this.share = clamp(late && ours ? this.share * 0.85 : this.share + 0.02, 0.3, 1);
                this.moved.frames++;
                if (gap > this.interval * 1.5) this.moved.late++;
            }
        }
        this.last = now;
        this.lastGap = gap;
        this.steady = true;
        if (!this.timer) this.learnFromFrame(frameTime);
        return gap;
    }

    /**
     * Whether the GPU can't keep up: work of earlier frames has been unfinished at the start of two in a
     * row. Once may be because the page was busy and sent it late. This shows before frames come late,
     * and late ones without it are somebody else's doing.
     */
    isBehind(now, late, moving) {
        const { fences, backlog, handed } = this;
        if (!moving) {
            // it's given more than it can do in a frame then
            this.behind = 0;
            this.kept = now;
            return fences.length > 0;
        }
        if (!handed) return this.behind > 1;
        // some browsers always tell a frame or two later, but then the frames themselves are on time
        if (!late) backlog.push(fences.length);
        if (backlog.length > 60) backlog.shift();
        const usual = late ? 0 : Math.min(...backlog);
        this.behind = fences.length > usual ? this.behind + 1 : 0;
        if (this.behind < 2) this.kept = now;
        // Is it that, or a GPU that has never had time to finish? Two frames with little to do will show.
        this.light = Math.max(0, this.light - 1);
        if (this.untested-- < 0 && usual > 0) {
            this.light = 2;
            this.untested = 600;
            this.backlog = [];
        }
        return this.behind > 1;
    }

    // ---- how much ----

    /** Whether enough is on its way to the GPU already. Small jobs may overlap, as displays run a few frames behind. */
    get swamped() {
        const { queries, fences } = this;
        return (
            queries.length >= 3 ||
            fences.length >= 5 ||
            (fences.length > 0 && this.last - fences[0].sent > STUCK) ||
            (fences.length > 1 && fences.reduce((ms, f) => ms + f.expected, 0) > 1.5 * AT_REST)
        );
    }

    get waiting() {
        return this.queries.length > 0 || this.fences.length > 0;
    }

    /** Steps per ms and block that this scene's formula can be expected to manage. */
    speed(kind, scene) {
        return this.rates[kind] / scene.program.weight;
    }

    /** How many ms of tile work to hand out this frame. There's nothing to keep smooth while the picture holds still. */
    budget(kind, scene, moving) {
        const most = moving ? this.interval * 0.5 * this.share : AT_REST;
        return Math.min(this.light ? 1 : most, this.grant(kind, scene) / this.rates[kind]);
    }

    /** How many units' worth of steps a live picture can afford, as it has to be drawn in one go. */
    liveBudget(scene) {
        return (
            Math.min(this.rates.live * this.interval * 0.7 * this.share, this.grant('live', scene)) /
            scene.program.weight
        );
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
        for (const kind of kinds) this.rates[kind] = clamp(this.rates[kind] * by, SLOWEST[kind], 1e5);
    }

    /** The browser has cut us off, most likely for asking too much: ask for a lot less from now on. */
    backOff() {
        this.scale(Object.keys(this.rates), 1 / 6);
        this.granted.clear();
        this.remember();
    }

    record(kinds, units, ms) {
        this.done.push([kinds, Math.round(units), Math.round(ms)]);
        if (this.done.length > REMEMBERED) this.done.shift();
    }

    describe() {
        const { rates, granted, share, interval, timer, done, fences, last } = this;
        return {
            rates,
            granted: [...granted].slice(-4),
            share,
            interval,
            timed: !!timer,
            done,
            underway: fences.map((f) => [f.kinds.join(), Math.round(f.expected), Math.round(last - f.sent)]),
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

    /** Has `draw` do so many steps' worth of work, and finds out how long that takes. */
    spend(kind, scene, steps, program, draw) {
        const { gl, timer } = this;
        const units = steps * scene.program.weight;
        if (!program.used) program.used = this.compiling = true;
        if (!timer) {
            this.untimed[kind] = (this.untimed[kind] || 0) + units;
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
            const seen = units / ms;
            const rate = this.rates[kind];
            this.rates[kind] = clamp(rate + (Math.min(seen, rate * 2) - rate) * (seen < rate ? 0.6 : 0.25), 2, 1e6);
        }
    }

    // Not every browser lets us time the GPU: Safari doesn't, nor any other on an iPhone. There, frames
    // that come late say the work was a little too much, which is all the fine tuning there can be. But
    // frames can also stay on time while work piles up behind them, until the phone cuts us off. So the
    // end of each frame's work is marked with a fence, and one that takes ages to come back is a warning.

    /** The frame's work is all handed out. */
    endFrame(now, scene, moving) {
        const { gl, untimed } = this;
        const kinds = Object.keys(untimed);
        this.handed = null;
        if (this.timer || !kinds.length) return;
        this.untimed = {};
        const expected = kinds.reduce((ms, kind) => ms + untimed[kind] / this.rates[kind], 0);
        // compiling a program the first time it draws takes long, but says nothing about the work itself
        const fair = !this.compiling;
        this.compiling = false;
        this.handed = { kinds, expected, fair, moving: moving || scene.live };
        this.fences.push({
            sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0),
            sent: now,
            kinds,
            units: untimed,
            expected,
            fair,
            scene,
        });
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
            } else if (expected > 0.6 * interval && took > 3 * interval + 2 * expected) {
                // a sizeable job this late tells roughly how fast things really go
                this.scale(kinds, Math.max(0.3, (1.5 * expected) / took));
            }
        }
    }

    /** How the last frame's work went, going by when this frame came and what has been finished by then. */
    learnFromFrame(frameTime) {
        const { handed, interval, behind } = this;
        if (!handed?.fair) return;
        const { kinds, expected, moving } = handed;
        const late = frameTime > Math.max(interval * 1.6, expected * 1.35);
        if (moving) {
            // every late frame is a stutter, so without probing for them
            if (behind > 1) this.scale(kinds, 0.9);
            else if (!late && !behind && expected > 2) this.scale(kinds, 1.005);
        } else if (late) {
            // boldly while the picture holds still, on the strength of a job big enough to tell
            if (expected > 3) this.scale(kinds, 0.8);
        } else if (expected > 0.6 * interval && this.fences.length < 3) {
            this.scale(kinds, 1.1);
        }
    }
}
