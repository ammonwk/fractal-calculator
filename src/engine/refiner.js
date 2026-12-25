// Makes tiles: decides which are worth having, and iterates them in slices small enough for a frame.
//
// A tile being worked on occupies a block of the working area, a pair of textures that hold how far
// each of its samples has got. Every pass reads one of the pair and writes the other.
import { Program, drawInto, drawQuad, framebuffer, texture } from './gl.js';
import { iterationLimit } from './scene.js';
import { QUAD_VERTEX, measureShader } from './shaders.js';
import { STORED } from './tiles.js';
import { TILE } from './view.js';

const BLOCK = TILE + 4; // the samples of a tile, its border, and one more so gradients exist at the border
const OVERHEAD = 12; // what a pass over a block costs besides its steps, in steps per sample
const ROUNDS = 12; // most passes over the working area per frame
// Phones cut off a browser that keeps the display waiting for the GPU, and nothing helps then but closing
// it. The display gets its turn between samples, not in the middle of one. So no sample may take more than
// RUN units in one go, even if it's the only one left, and no frame's work more than LEASH times as long as
// planned, however wrong the guesses about it are.
const RUN = 4000;
const LEASH = 10;
const WORTHWHILE = 8 * OVERHEAD; // steps for a pass to be mostly about them
const FEWEST = 16; // and for it to be any use at all
const PATIENCE = 220; // ms after which a tile is shown though some of its samples aren't done
const REPEAT = 700; // ms between showing it again while they're still not

class Block {
    constructor(x, y) {
        this.x = x;
        this.y = y;
        this.side = 0; // which of the pair holds the latest
        this.tile = null;
        this.query = null; // whether any of its samples are still running, if that's been asked
        this.ref = null; // the reference orbit it's iterated against
    }

    start(tile, job) {
        Object.assign(this, { tile, passes: 0, steps: 0, published: 0, lastPass: 0, cap: tile.goal }, job);
        tile.block = this;
    }
}

export class Refiner {
    constructor({ gl, view, tiles, survey, pace, programs, references, small }) {
        Object.assign(this, { gl, view, tiles, survey, pace, programs, references });
        this.measure = new Program(gl, QUAD_VERTEX, measureShader(false));
        const columns = small ? 5 : 8;
        this.edge = columns * BLOCK;
        this.pair = [0, 1].map(() => {
            const textures = ['rgba32ui', 'rgba32ui', 'rg32ui'].map((format) =>
                texture(gl, format, this.edge, this.edge),
            );
            return {
                textures,
                fbo: framebuffer(
                    gl,
                    textures.map((tex) => ({ tex })),
                ),
            };
        });
        this.blocks = Array.from(
            { length: columns ** 2 },
            (_, i) => new Block((i % columns) * BLOCK, Math.floor(i / columns) * BLOCK),
        );
        this.blocks.forEach((b) => {
            b.release = () => this.release(b);
        });
        this.queue = []; // tiles that want a block
        this.held = false; // whether some tiles wait to hear if they're worth it
        this.cap = 0; // iterations after which a sample is given up on, at this depth
        this.inside = 0; // and those after which it's clear that one is inside, if known
        this.stamp = 0; // tells one job in a block from the next
        this.pass = 0;
        this.asked = 0; // the frame blocks were last asked whether they're done
    }

    get busy() {
        return this.held || this.queue.length > 0 || this.blocks.some((b) => b.tile);
    }

    /**
     * One frame's worth of progress on the picture at level L. `focus` is where attention is, in pixels
     * from the centre, and `zooming` how fast the view is going there, in octaves per second. Returns
     * whether there's more to do.
     */
    advance(now, scene, L, { focus, zooming, moving }) {
        // points inside a Julia set can be told once the orbit of 0 has settled, and a little later at the latest
        this.inside = scene.program.julia ? 1.2 * (this.references.usable(scene)?.settles || 0) : 0;
        this.cap = Math.max(iterationLimit(scene, this.view.zoom), Math.ceil(this.inside));
        this.queue = [];
        this.held = false;
        this.plan(scene, L, focus, zooming);
        this.cancel((t) => t.wanted !== this.tiles.frame);
        if (this.tiles.frame % 64 === 0) this.tiles.tidy();
        this.queue.sort((a, b) => a.priority - b.priority);

        const { programs, references } = this;
        // have the deep-zoom program and an orbit ready before floats run out
        const deepSoon = programs.kindAt(L + 6, scene) === 'delta';
        if (deepSoon) {
            programs.get(scene, 'delta').ready();
            references.ensure(scene, this.cap);
        }
        const blocked = this.work(now, scene, L, moving);
        return blocked || this.busy || !!references.pending;
    }

    // ---- which tiles ----

    /**
     * Something rough everywhere first, a little beyond the edges so sliding never uncovers nothing;
     * then about one sample per pixel; then, only where there's detail, the anti-aliased version.
     */
    plan(scene, L, focus, zooming) {
        const { tiles, view } = this;
        const cover = (level, margin, base, rougher = null) => {
            const g = tiles.range(level, margin);
            const fx = g.cx + focus[0] * g.r;
            const fy = g.cy - focus[1] * g.r;
            for (let y = g.y0; y <= g.y1; y++) {
                for (let x = g.x0; x <= g.x1; x++) {
                    const visible =
                        x >= g.x0 + margin && x <= g.x1 - margin && y >= g.y0 + margin && y <= g.y1 - margin;
                    const distance = Math.hypot((x + 0.5) * TILE - fx, (y + 0.5) * TILE - fy) / g.r / view.width;
                    this.want(scene, level, x, y, base + distance + (visible ? 0 : 6), rougher);
                }
            }
        };
        const fine = tiles.level(L);
        const { r } = tiles.range(fine);
        // a handful of very coarse tiles reach far past the edges, for sudden moves and for zooming out
        const coarse = tiles.level(L - 6);
        const leaving = zooming < -0.3;
        cover(coarse, leaving ? 1 : 0, -1);
        if (leaving) cover(tiles.level(L - 9 - 3 * Math.round(Math.min(40, -zooming) * 0.12)), 0, -2);
        for (const t of coarse.tiles.values()) if (t.wanted === tiles.frame) t.keep = L % 3 === 0;
        if (r > 1.5) {
            const rough = tiles.level(L - 3);
            const middle = tiles.level(L - 1);
            cover(rough, 1, 0);
            cover(middle, 1, 2, rough);
            cover(fine, 1, 4, middle);
        } else {
            const rough = tiles.level(L - 2);
            cover(rough, 1, 0);
            cover(fine, 1, 3, rough);
        }
        if (zooming > 0.4 && r < 1.5) {
            // diving: start on the next level around the focus before it's needed
            const next = tiles.level(L + 1);
            const g = tiles.range(next);
            const fx = Math.floor((g.cx + focus[0] * g.r) / TILE);
            const fy = Math.floor((g.cy - focus[1] * g.r) / TILE);
            for (let y = fy - 4; y <= fy + 4; y++) {
                for (let x = fx - 5; x <= fx + 5; x++) {
                    this.want(scene, next, x, y, 6 + Math.hypot(x - fx, y - fy) / 10, fine);
                }
            }
        }
    }

    /**
     * Ask for a tile. With `rougher`, a level that has been asked for too, the tile waits until that
     * level's samples show whether there's any detail here worth a finer look.
     */
    want(scene, level, x, y, priority, rougher) {
        const { tiles, survey, cap, inside } = this;
        const t = tiles.at(level, x, y);
        t.wanted = tiles.frame;
        if (t.slot >= 0) {
            t.seen = tiles.frame;
        } else if (rougher && !t.block) {
            const smooth = survey.smoothAt(rougher, level, x, y);
            t.skip = smooth === true;
            if (smooth === null) this.held = true;
            if (smooth !== false) return;
        }
        if (t.block || !(t.slot < 0 || (t.unfinished && t.cap < cap))) return;
        // Every tile gets a modest iteration allowance first; those with samples still undecided come
        // back for four times as many. Specks and the edges of black areas can wait until everything else
        // is done, but a real gap goes ahead of finer detail.
        t.goal = Math.min(cap, t.cap ? Math.max(t.cap * 4, inside) : survey.allowance(t, scene.typical, inside));
        t.priority = priority;
        if (t.cap) t.priority += t.gap > 0.05 ? 0.5 : 8 + Math.log2(t.goal / 600);
        this.queue.push(t);
    }

    // ---- working on them ----

    /** Spends this frame's share of GPU time, reusing blocks as they finish. Returns whether some tiles wait for a program or an orbit. */
    work(now, scene, L, moving) {
        const { pace, programs, blocks } = this;
        if (pace.swamped) return true; // let it catch up
        const main = programs.kindAt(L, scene);
        const budget = pace.budget(main, scene, moving);
        let spent = 0;
        let leash = LEASH * budget;
        let blocked = false;
        for (let round = 0; round < ROUNDS && spent < budget * 0.9 && leash > budget * 0.1; round++) {
            blocked = this.fillBlocks(now, scene, (budget - spent) * pace.speed(main, scene) - this.underway());
            if (!blocks.some((b) => b.tile)) break;
            for (const kind of ['direct', 'delta']) {
                const group = blocks.filter((b) => b.tile && b.kind === kind);
                const speed = pace.speed(kind, scene);
                if (!group.length) continue;
                const { cost, most } = this.iterate(scene, kind, group, (budget - spent) * speed, leash * speed);
                spent += cost / speed;
                leash -= most / speed;
            }
            for (const b of blocks) if (b.tile && b.steps >= b.cap) this.complete(b, now);
        }
        // a few stubborn samples shouldn't hold back a tile that's otherwise finished
        for (const b of blocks) {
            if (!b.tile || !(b.published ? now - b.published > REPEAT : b.tile.slot < 0 && now - b.since > PATIENCE)) {
                continue;
            }
            this.publish(b, now);
            b.published = now;
            if (!b.tile.cap) {
                // only partly known, should it get interrupted
                b.tile.unfinished = true;
                b.tile.hard = b.tile.gap = 1;
            }
        }
        return blocked;
    }

    /** Moves queued tiles into free blocks, as far as `room` steps go. Returns whether some have to wait for a program or an orbit. */
    fillBlocks(now, scene, room) {
        const { programs, references, survey } = this;
        const ref = references.usable(scene);
        const free = this.blocks.filter((b) => !b.tile);
        let blocked = false;
        this.queue = this.queue.filter((t) => {
            const kind = programs.kindAt(t.level.L, scene);
            if (!programs.get(scene, kind).ready() || (kind === 'delta' && !ref)) {
                blocked = true;
                return true;
            }
            if (room <= 0 || !free.length) return true;
            room -= OVERHEAD + survey.expect(t, 0, t.goal);
            this.stamp = (this.stamp + 1) & 0xffffff;
            const own = kind === 'delta' ? references.retain(ref) : null;
            free.shift().start(t, { kind, ref: own, since: now, stamp: this.stamp, uniforms: this.place(t, own) });
            return false;
        });
        return blocked;
    }

    /** What the blocks at work still have to do before only their stragglers are left, in steps. */
    underway() {
        const { survey } = this;
        let sum = 0;
        for (const { tile, cap, steps } of this.blocks) {
            if (!tile) continue;
            sum += OVERHEAD;
            const known = survey.known(tile);
            if (!known || known === tile) continue;
            const main = Math.min(cap, survey.usual(tile));
            if (main > steps) sum += survey.expect(tile, steps, main);
        }
        return sum;
    }

    /** Where a tile's samples are, in the units its program wants. */
    place({ level, x, y }, ref) {
        const { L } = level;
        const corner = (origin, i) => origin + i * TILE - 1.5; // centre of the first sample, two beyond the edge
        if (!ref) {
            const [ox, oy] = level.offsetFrom(0n, 0n, 64);
            const dx = 2 ** -L;
            return { u_org: [corner(ox, x) * dx, corner(oy, y) * dx], u_dx: dx };
        }
        const [ox, oy] = level.offsetFrom(ref.x, ref.y, ref.P);
        const org = [corner(ox, x), corner(oy, y)];
        const furthest = Math.hypot(...org.map((v) => Math.max(Math.abs(v), Math.abs(v + BLOCK))));
        return { u_org: org, u_dx: 1, u_scale: -L, u_top: Math.log2(furthest) - L <= ref.log2dc ? ref.top : 0 };
    }

    /**
     * Advances blocks, as many of a group as makes sense, by one pass worth about `budget` steps for every
     * sample of a block, and no more than `leash` whatever happens. Returns how many it's expected to be,
     * and may be at most.
     */
    iterate(scene, kind, group, budget, leash) {
        const { survey, pace, programs, tiles } = this;
        const total = (stepsOf) => group.reduce((sum, b) => sum + OVERHEAD + stepsOf(b), 0);
        const costOf = (steps) => total((b) => survey.expect(b.tile, b.steps, Math.min(b.steps + steps, b.cap)));
        const mostOf = (steps) => total((b) => survey.atMost(b.tile) * Math.min(steps, b.cap - b.steps));
        const affordable = () => {
            let steps = Math.min(RUN / scene.program.weight, Math.max(...group.map((b) => b.cap - b.steps)));
            const cost = costOf(steps);
            if (cost > budget) steps *= budget / cost;
            for (let most = mostOf(steps); most > leash && steps > FEWEST; most = mostOf(steps)) steps *= leash / most;
            return Math.floor(steps);
        };
        let steps = affordable();
        // some a good way rather than all of them a little, those that were first before the others
        while (steps < WORTHWHILE && group.length > 1) {
            group = [...group].sort((a, b) => a.since - b.since).slice(0, group.length >> 1);
            steps = affordable();
        }
        steps = Math.max(FEWEST, steps);
        const planned = { cost: costOf(steps), most: mostOf(steps) };
        const program = programs.get(scene, kind);
        const ask = this.asked !== tiles.frame; // one completion query per block and frame is plenty
        this.asked = tiles.frame;
        this.pass++;
        const draw = () => {
            for (const side of [0, 1]) {
                const from = group.filter((b) => b.side === side && b.lastPass !== this.pass);
                this.drawBlocks(scene, program, from, side, steps, ask);
            }
        };
        pace.spend(kind, scene, planned.cost, program, draw, planned.most);
        return planned;
    }

    /** Draws blocks whose latest state is on `side` into the other. */
    drawBlocks(scene, program, blocks, side, steps, ask) {
        if (!blocks.length) return;
        const { gl, edge, tiles, programs } = this;
        const [u_s0, u_s1, u_s2] = this.pair[side].textures;
        const size = (2 * BLOCK) / edge;
        drawInto(gl, this.pair[1 - side].fbo, edge, edge);
        let ref;
        for (const b of blocks) {
            if (b.ref !== ref) {
                ref = b.ref;
                program.use({ u_s0, u_s1, u_s2, u_known: tiles.values, ...programs.uniforms(program, scene, ref) });
            }
            const s = b.tile.slot >= 0 ? tiles.slotOf(b.tile) : null;
            program.set({
                ...b.uniforms,
                u_steps: steps,
                u_maxIter: b.cap,
                u_pass: b.passes,
                u_stamp: b.stamp,
                u_knownAt: s ? [s.x, s.y, s.layer] : [0, 0, -1],
                u_slot: [b.x, b.y],
                u_rect: [(b.x / edge) * 2 - 1, (b.y / edge) * 2 - 1, size, size],
            });
            if (ask && !b.query && b.passes > 0 && b.steps + steps < b.cap) {
                b.query = gl.createQuery();
                gl.beginQuery(gl.ANY_SAMPLES_PASSED, b.query);
                drawQuad(gl);
                gl.endQuery(gl.ANY_SAMPLES_PASSED);
            } else {
                drawQuad(gl);
            }
            b.side = 1 - side;
            b.lastPass = this.pass;
            b.passes++;
            b.steps += steps;
        }
    }

    // ---- when they're done ----

    /** Finds out which blocks have finished early. */
    collect(now) {
        const { gl } = this;
        for (const b of this.blocks) {
            if (!b.query || !gl.getQueryParameter(b.query, gl.QUERY_RESULT_AVAILABLE)) continue;
            const running = gl.getQueryParameter(b.query, gl.QUERY_RESULT);
            gl.deleteQuery(b.query);
            b.query = null;
            if (!running && b.tile) this.complete(b, now);
        }
    }

    complete(b, now) {
        const { tile } = b;
        this.publish(b, now);
        if (!tile.cap) {
            tile.unfinished = false;
            tile.hard = tile.gap = undefined;
        }
        tile.cap = b.cap;
        this.survey.waiting.push(tile);
        this.release(b);
    }

    /** Measures a block and puts the result in the cache. */
    publish(b, now) {
        const { gl, tiles, measure } = this;
        const { tile } = b;
        if (!tiles.store(tile, now)) return;
        const s = tiles.slotOf(tile);
        const k = 2 / tiles.sheet;
        const [u_s0, u_s1] = this.pair[b.side].textures;
        drawInto(gl, tiles.valueFbo[s.layer], tiles.sheet, tiles.sheet);
        measure.use({
            u_s0,
            u_s1,
            u_stamp: b.stamp,
            u_from: [b.x + 1, b.y + 1],
            u_to: [s.x, s.y],
            u_size: [STORED, STORED],
            u_rect: [s.x * k - 1, s.y * k - 1, STORED * k, STORED * k],
        });
        drawQuad(gl);
        tile.stale = true;
        tile.smooth = null;
    }

    release(b) {
        if (b.query) this.gl.deleteQuery(b.query);
        this.references.release(b.ref);
        b.tile.block = null;
        b.tile = b.query = b.ref = null;
    }

    /** Stops work on the tiles that `test` picks out, or all of it. */
    cancel(test = () => true) {
        for (const { tile } of this.blocks) {
            if (!tile || !test(tile)) continue;
            if (tile.slot < 0) this.tiles.drop(tile);
            else tile.block.release();
        }
    }

    // ---- learning how many iterations this region needs ----

    /**
     * Many samples escaping just before the limit, or still undecided at it, mean it's too low: what's
     * truly inside the set is recognised as such long before.
     */
    learn(scene, L) {
        let seen = 0;
        let late = 0;
        let open = 0;
        let total = 0;
        for (const t of this.tiles.all) {
            if (t.wanted < this.tiles.frame - 1 || t.late === undefined) continue;
            seen++;
            total += t.mean;
            if (t.cap < this.cap) continue;
            late += t.late;
            open += t.gap;
        }
        if (!seen) return;
        scene.typical = total / seen;
        const share = open / seen;
        const futile = scene.raised?.L === L && share > 0.85 * scene.raised.share; // the last raise made no difference
        if ((late > 0.003 * seen || (share > 0.01 && !futile)) && iterationLimit(scene, this.view.zoom) < 4e7) {
            scene.boost *= 2;
            scene.raised = { L, share };
            this.cap = iterationLimit(scene, this.view.zoom);
        }
    }
}
