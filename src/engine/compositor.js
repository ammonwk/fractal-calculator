// Colours the samples and puts the picture together from whatever tiles there are.
import { Program } from './gl.js';
import { ANIMATED, SCHEMES, SHADE_FRAGMENT, SHADE_VERTEX } from './palettes.js';
import { COMPOSE_FRAGMENT, COMPOSE_VERTEX } from './shaders.js';
import { STORED } from './tiles.js';
import { TILE, offset } from './view.js';

const FADE = 220; // ms for new detail to dissolve in
const ANCESTORS = 16; // levels up to look for something rougher to show meanwhile
const NOTHING = 7; // how many levels too coarse a place with nothing to show counts as

/** Whether a tile has enough known samples to stand on its own. */
const isSolid = (t) => t?.slot >= 0 && (t.gap ?? 0) < 0.25;

export class Compositor {
    constructor({ gl, view, tiles, live }) {
        Object.assign(this, { gl, view, tiles, live });
        this.scheme = 0;
        this.relief = 0;
        this.start = performance.now(); // of the animated palettes
        this.colouredAs = null; // what the tiles' colours were worked out for
        this.colouredCap = 0;
        this.blur = 0; // how many octaves too coarse the picture is on average
        this.holes = 0; // share of it with nothing to show at all

        this.shade = new Program(gl, SHADE_VERTEX, SHADE_FRAGMENT);
        this.composer = new Program(gl, COMPOSE_VERTEX, COMPOSE_FRAGMENT);
        // both draw many quads at once, of 4 + 4 + 2 numbers
        this.quads = gl.createBuffer();
        this.layout = gl.createVertexArray();
        gl.bindVertexArray(this.layout);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quads);
        for (const [attribute, size, start] of [
            [0, 4, 0],
            [1, 4, 4],
            [2, 2, 8],
        ]) {
            gl.enableVertexAttribArray(attribute);
            gl.vertexAttribPointer(attribute, size, gl.FLOAT, false, 40, 4 * start);
            gl.vertexAttribDivisor(attribute, 1);
        }
    }

    ready() {
        return this.shade.ready() && this.composer.ready();
    }

    /** `name` is one of SCHEMES, `relief` how strongly the picture is lit from the side, 0 to 1. */
    setLook(name, relief) {
        this.scheme = Math.max(0, SCHEMES.indexOf(name));
        this.relief = relief;
    }

    /** Whether the colours drift on their own, so that frames never stop. */
    get animated() {
        return ANIMATED.has(SCHEMES[this.scheme]);
    }

    /**
     * Draws the frame, to the screen unless there's a `target`, a picture of LivePicture's. `cap` is the
     * iteration limit at this depth. Returns true when nothing is missing or still fading in.
     */
    draw(now, scene, L, cap, target = null) {
        if (!this.ready()) return false;
        const { gl, view, live, animated } = this;
        const layout = scene.live ? { quads: [], used: new Set(), covered: true, still: true } : this.arrange(now, L);
        const { quads, used, covered, still } = layout;
        this.tiles.shown = this.tiles.frame;

        // shading works in screen pixels, so it follows the zoom in steps too small to see
        const look = `${this.scheme}|${this.relief}|${Math.round(view.density * 12)}`;
        if (!scene.live) this.colourTiles(now, scene, used, cap, look);
        const backdrop = live.picture?.view && (scene.live || !covered) ? live.picture : null;
        if (backdrop && !backdrop.copied && (animated || backdrop.shadedAs !== look)) {
            this.colourBackdrop(now, scene, backdrop, look);
        }

        gl.bindFramebuffer(gl.FRAMEBUFFER, target && target.fbo);
        gl.viewport(0, 0, target ? target.w : view.width, target ? target.h : view.height);
        gl.clearColor(0.004, 0.004, 0.008, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        const u_half = [view.width / 2, view.height / 2];
        if (backdrop) {
            const { w, h, used: filled, color, density } = backdrop;
            const k = 2 ** Math.min(200, view.density - density);
            const [dx, dy] = offset(view, backdrop.view, view.density);
            const [hw, hh] = filled.map((v) => (v / 2) * k);
            this.composer.use({ u_color: color, u_half, u_screen: !target, u_aspect: filled[1] / h / (filled[0] / w) });
            this.drawQuads([dx - hw, dy - hh, dx + hw, dy + hh, 0, 0, filled[0] / w, 0, 1, 1 / k]);
        } else if (!scene.live && !target) {
            live.drop(); // it has served its purpose
        }
        if (quads.length) {
            this.composer.use({ u_color: this.tiles.colors, u_half, u_screen: !target, u_aspect: 1 });
            this.drawQuads(quads);
        }
        return still && covered;
    }

    drawQuads(numbers) {
        const { gl } = this;
        gl.bindVertexArray(this.layout);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.quads);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(numbers), gl.STREAM_DRAW);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, numbers.length / 10);
    }

    // ---- which tiles go where ----

    /** Works out the quads to draw for level L, with rougher and finer tiles standing in where one is missing. */
    arrange(now, L) {
        const { tiles } = this;
        const { sheet, frame } = tiles;
        const level = tiles.level(L);
        const finer = tiles.levels.get(L + 1);
        const rougher = tiles.byDetail().filter((l) => l.L < L && l.L > L - ANCESTORS);
        const range = tiles.range(level);
        const { cx, cy, r, x0, x1, y0, y1 } = range;
        const quads = [];
        const used = new Set();
        let covered = true;
        let still = true;
        let blur = 0;
        let holes = 0;

        const X = (x) => (x * TILE - cx) / r;
        const Y = (y) => (y * TILE - cy) / r;
        const opacityOf = (t) => {
            const a = Math.min(1, (now - t.birth) / FADE);
            if (a < 1) still = false;
            return a * a * (3 - 2 * a);
        };
        /** Puts a piece of a tile, `size` samples from (u, v), over tile (x, y) of the level or a fraction `part` of it. */
        const put = (t, x, y, part, u, v, size, opacity, samples) => {
            t.seen = frame;
            used.add(t);
            const s = tiles.slotOf(t);
            quads.push(
                X(x),
                Y(y),
                X(x + part),
                Y(y + part),
                (s.x + 1 + u) / sheet,
                (s.y + 1 + v) / sheet,
                size / sheet,
                s.layer,
                opacity,
                samples,
            );
        };

        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const t = level.get(x, y);
                const ready = t?.slot >= 0;
                const opacity = ready ? opacityOf(t) : 0;
                if (!isSolid(t)) {
                    const next = rougher.find((l) => isSolid(l.parentAt(level, x, y)));
                    blur += Math.max(0, (next ? Math.min(NOTHING, L - next.L) : NOTHING) - Math.log2(Math.max(1, r)));
                }
                if (!ready || opacity < 1 || t.unfinished || t.block) {
                    // from the roughest ancestor needed down to the finest one available
                    const stack = [];
                    for (const l of rougher) {
                        const at = l.parentOf(level, x, y);
                        const p = l.get(at.x, at.y);
                        if (!(p?.slot >= 0)) continue;
                        const o = opacityOf(p);
                        stack.unshift([p, at, o]);
                        if (o >= 1 && !p.unfinished && !p.block) break;
                    }
                    if (!stack.length || stack[0][2] < 1) covered = false;
                    if (!stack.length && !ready) holes++;
                    for (const [p, at, o] of stack) {
                        const size = TILE / at.n;
                        put(p, x, y, 1, at.fx * size, at.fy * size, size, o, r / at.n);
                    }
                    if (finer) {
                        for (let k = 0; k < 4; k++) {
                            const [i, j] = [k & 1, k >> 1];
                            const child = finer.childAt(level, x, y, i, j);
                            if (child?.slot >= 0) put(child, x + i / 2, y + j / 2, 0.5, 0, 0, TILE, 1, r * 2);
                        }
                    }
                }
                if (ready) put(t, x, y, 1, 0, 0, TILE, opacity, r);
            }
        }
        const cells = (x1 - x0 + 1) * (y1 - y0 + 1);
        this.blur = blur / cells;
        this.holes = holes / cells;
        return { quads, used, covered, still };
    }

    // ---- colour ----

    /** Colours whichever of these tiles need it. */
    colourTiles(now, scene, used, cap, look) {
        const { tiles, view, animated } = this;
        if (this.colouredAs !== look) {
            tiles.all.forEach((t) => {
                t.stale = true;
            });
            this.colouredAs = look;
        }
        const settled = cap === this.colouredCap;
        this.colouredCap = cap;
        const byLayer = new Map();
        for (const t of used) {
            if (!(animated || t.stale || (!settled && t.unfinished))) continue;
            t.stale = false;
            // Undecided samples let the rougher picture through where they leave a gap; otherwise they're
            // nearly always the set itself or its dust, and look right dark.
            const open = t.hard === undefined || (t.cap < cap && t.gap > 0.1);
            const { x, y, layer } = tiles.slotOf(t);
            if (!byLayer.has(layer)) byLayer.set(layer, []);
            byLayer.get(layer).push(x, y, STORED, STORED, 2 ** (t.level.L - view.density), open ? 1 : 0, 0, 0, 0, 0);
        }
        for (const [layer, rects] of byLayer) {
            this.colour(now, scene, tiles.values, layer, tiles.colorFbo[layer], tiles.sheet, tiles.sheet, rects);
        }
    }

    colourBackdrop(now, scene, picture, look) {
        const { w, h, used, counts, fbo, density } = picture;
        this.colour(now, scene, counts.values, 0, fbo, w, h, [
            0,
            0,
            ...used,
            2 ** (density - this.view.density),
            0,
            0,
            0,
            0,
            0,
        ]);
        picture.shadedAs = look;
    }

    /** Colours rectangles of `values`: x, y, w, h, samples per screen pixel, whether undecided samples may still change, and four numbers unused. */
    colour(now, scene, values, layer, fbo, w, h, rects) {
        const { gl, shade, scheme, relief, start } = this;
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.viewport(0, 0, w, h);
        gl.disable(gl.BLEND);
        shade.use({
            u_values: values,
            u_layer: layer,
            u_size: [w, h],
            u_scheme: scheme,
            u_time: ((now - start) / 1000) % 3600,
            u_shift: scene.shift,
            u_relief: relief * (scene.smooth.u_logDegree ? 1 : 0.6),
        });
        this.drawQuads(rects);
    }

    // ---- keeping what's on screen ----

    /** Copies the picture, as the backdrop for what comes next. */
    keep(now, scene, L, cap) {
        const { live, view } = this;
        const picture = live.room();
        // still showing an earlier one, or the view has jumped away from what was last drawn
        if (picture.view || Math.abs(L - view.density) > 3) return;
        this.draw(now, scene, L, cap, picture);
        Object.assign(picture, {
            scene: null,
            view: view.copy(),
            density: view.density + Math.log2(picture.fit),
            used: [picture.w, picture.h],
            copied: true,
        });
    }
}
