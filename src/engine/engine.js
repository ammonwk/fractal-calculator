// The renderer. Samples live on an infinite sheet of tiles fixed to the complex plane, not to the
// screen: each is computed once, so sliding the picture reuses exactly the same samples and can't
// shimmer, and work per frame is bounded however deep the view is.
import { compileFormula, evalTrees } from './formula.js';
import { deltaCode } from './codegen.js';
import { Program, framebuffer, getContext, texture } from './gl.js';
import { ANIMATED, SCHEMES, SHADE_FRAGMENT, SHADE_VERTEX } from './palettes.js';
import { References } from './references.js';
import { COMPOSE_FRAGMENT, COMPOSE_VERTEX, HEAD, QUAD_VERTEX, STATUS, deltaShader, directShader, measureShader } from './shaders.js';
import { Level, TILE, View, tileKey, toDouble } from './view.js';

const STORED = TILE + 2;                 // a tile in the cache carries a 1-sample border for filtering
const BLOCK = TILE + 4;                  // while iterating, one more so gradients exist at the border
const FADE = 220;                        // ms for new detail to dissolve in
const DIRECT_LIMIT = 17;                 // finest level (samples 2^-17 apart) that plain floats can draw

// What the scheduler wants to know about a finished tile, squeezed into STATS_BITS bits:
//   0-5  2 log2 of the average iteration count      6-8  share of samples still undecided
//   9-10 share that escaped only just before the limit
const STATS_BITS = 11, MEAN_BITS = 6;
const SHARES = [0, 0.01, 0.04, 0.1, 0.2, 0.35, 0.6, 0.9];
const STATS_FRAGMENT = `${HEAD}${STATUS}
uniform usampler2DArray u_values;
uniform ivec4 u_at[64];       // x, y, layer, iteration limit
layout(location = 0) out uvec4 o_stats;
void main() {
  ivec4 tile = u_at[int(gl_FragCoord.x)];
  uint late = 0u, open = 0u, count = 0u;
  float sum = 0.0;
  for (int i = 0; i < 100; i++) {
    uint v = texelFetch(u_values, tile.xyz + ivec3((i % 10) * 13 + 5, (i / 10) * 13 + 5, 0), 0).x, n = v & 0x0fffffffu;
    uint st = v >> 28;
    if (st == ESCAPED) { if (n > uint(tile.w) / 2u) late++; sum += float(n); count++; }
    else if (st != INSIDE) open++;
  }
  uint mean = uint(min(63.0, 2.0 * log2(1.0 + sum / max(float(count), 1.0))));
  uint o = open == 0u ? 0u : open < 3u ? 1u : open < 7u ? 2u : open < 15u ? 3u : open < 28u ? 4u : open < 48u ? 5u : open < 75u ? 6u : 7u;
  uint l = late < 1u ? 0u : late < 3u ? 1u : late < 7u ? 2u : 3u;
  o_stats = uvec4(mean | (o << 6) | (l << 9), 0, 0, 0);
}`;
// Draws something only where a tile holds detail finer than its samples. In smooth stretches the
// distance estimate guarantees nothing is hiding between samples, so finer tiles can be skipped.
const DETAIL_FRAGMENT = `${HEAD}${STATUS}
uniform usampler2DArray u_values;
uniform ivec3 u_at;
layout(location = 0) out uvec4 o;
void main() {
  ivec3 p = u_at + ivec3(ivec2(gl_FragCoord.xy), 0);
  uvec2 v = texelFetch(u_values, p, 0).xy;
  uint st = v.x >> 28;
  uvec2 a = texelFetch(u_values, p + ivec3(1, 0, 0), 0).xy, b = texelFetch(u_values, p + ivec3(0, 1, 0), 0).xy;
  if ((st == ESCAPED || st == INSIDE) && a.x >> 28 == st && b.x >> 28 == st) {
    if (st == INSIDE) discard;
    uint lm = (v.y >> 10) & 2047u;
    float slope = lm == 0u ? 0.0 : exp2(float(lm) / 48.0 - 14.0), angle = float(v.y >> 21) / 2048.0 * 6.283185307;
    // smooth means gentle, and the neighbours are where the slope says they should be
    vec2 d = vec2(float(int(a.x) - int(v.x)), float(int(b.x) - int(v.x))) + vec2(float(a.y & 1023u) - float(v.y & 1023u), float(b.y & 1023u) - float(v.y & 1023u)) / 1024.0;
    d = abs(d - slope * vec2(cos(angle), sin(angle)));
    if (slope < 0.125 && max(d.x, d.y) < 0.012 + 0.25 * slope) discard;
  }
  o = uvec4(1);
}`;
const PROBE_FRAGMENT = `${HEAD}
uniform usampler2D u_stats;
uniform int u_index, u_bit;
layout(location = 0) out uvec4 o;
void main() {
  if (((texelFetch(u_stats, ivec2(u_index, 0), 0).x >> u_bit) & 1u) == 0u) discard;
  o = uvec4(1);
}`;

// The most promising sample to dive towards: near where we're heading, with an iteration count that
// suits the depth. Low counts are empty space; the highest are dust that takes forever and looks like
// noise; between them are the spirals and miniatures. One pixel per tile, then one for the best of
// them: weight (16 bits, always odd) | tile (8 bits) | sample (8 bits).
const SUMMIT_TILES = 120;
const SUMMIT_FRAGMENT = `${HEAD}${STATUS}
uniform usampler2DArray u_values;
uniform ivec4 u_at[${SUMMIT_TILES}];     // x, y, layer, unused
uniform vec2 u_place[${SUMMIT_TILES}];   // tile corner relative to where we're heading, in screen heights
uniform float u_step, u_target;
layout(location = 0) out uvec4 o;
void main() {
  int k = int(gl_FragCoord.x);
  uint best = 0u;
  for (int i = 0; i < 225; i++) {
    ivec2 q = ivec2(i % 15, i / 15) * 8 + 8;
    uvec2 v = texelFetch(u_values, ivec3(u_at[k].xy + q, u_at[k].z), 0).xy;
    if (v.x >> 28 != ESCAPED) continue;
    float n = float(v.x & 0x0fffffffu), d = length(u_place[k] + vec2(q) * u_step);
    float w = 3.0 * min(n / u_target, 1.0) - 1.5 * max(0.0, log2(n / u_target) - 0.6) - 4.0 * d;
    best = max(best, ((uint(clamp((w + 12.0) * 4000.0, 1.0, 65534.0)) | 1u) << 16) | (uint(k) << 8) | uint(i));
  }
  o = uvec4(best, 0, 0, 0);
}`;
const BEST_FRAGMENT = `${HEAD}
uniform usampler2D u_stats;
uniform int u_count;
layout(location = 0) out uvec4 o;
void main() { uint b = 0u; for (int i = 0; i < u_count; i++) b = max(b, texelFetch(u_stats, ivec2(i, 0), 0).x); o = uvec4(b, 0, 0, 0); }`;

// How fast this GPU turned out to be last time, so the first frames are sized right.
const MEMORY = 'juliascope.speed';
const remembered = () => { try { return JSON.parse(localStorage.getItem(MEMORY)) || {}; } catch { return {}; } };

export class Engine {
    constructor(canvas, { onView = () => {}, onError = () => {}, size = null } = {}) {
        this.canvas = canvas;
        this.size = size;                // fixed pixel size, for canvases that aren't on the page
        this.onView = onView;
        this.onError = onError;
        this.view = new View();
        this.motion = null;              // set by the gesture controller; moves the view each frame
        this.focus = [0, 0];             // where attention is, in pixels from the centre
        this.zoomSpeed = 0;              // octaves per second, for looking ahead
        this.quality = 1;
        this.scheme = 0;
        this.relief = 0.6;
        this.programs = new Map();
        this.scene = this.next = null;
        this.sceneId = 0;
        this.frameId = this.passId = 0;
        this.raf = 0;
        this.last = performance.now();
        this.start = this.last;
        this.interval = 16.7;
        this.share = 1;
        this.rates = { direct: 400, delta: 150, live: 300, ...remembered() };   // units of work per ms, measured as we go
        this.shaded = null;
        this.disposed = false;
        this.tick = this.tick.bind(this);

        canvas.addEventListener('webglcontextlost', this.onLost = (e) => { e.preventDefault(); this.lost = true; });
        canvas.addEventListener('webglcontextrestored', this.onRestored = () => { this.lost = false; this.setup(); this.wake(); });
        this.setup();
        this.observer = new ResizeObserver(() => this.resize());
        this.observer.observe(canvas);
        this.resize();
    }

    // ---- GPU resources ----

    setup() {
        const gl = this.gl = getContext(this.canvas);
        gl.getExtension('EXT_color_buffer_float');
        this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
        this.programs.clear();
        this.vao = gl.createVertexArray();
        this.instances = gl.createBuffer();
        this.instanceVao = gl.createVertexArray();
        gl.bindVertexArray(this.instanceVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
        [[0, 4, 0], [1, 4, 16], [2, 2, 32]].forEach(([i, n, off]) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 40, off); gl.vertexAttribDivisor(i, 1); });

        const small = Math.min(screen.width, screen.height) < 600;
        // working area: tiles being iterated right now
        this.columns = small ? 5 : 8;
        const edge = this.columns * BLOCK;
        this.state = [0, 1].map(() => {
            const t = [texture(gl, 'rgba32ui', edge, edge), texture(gl, 'rgba32ui', edge, edge), texture(gl, 'rg32ui', edge, edge)];
            return { t, fbo: framebuffer(gl, t.map((tex) => ({ tex }))) };
        });
        this.edge = edge;
        this.blocks = Array.from({ length: this.columns ** 2 }, (_, i) => ({ x: (i % this.columns) * BLOCK, y: Math.floor(i / this.columns) * BLOCK, tile: null, side: 0, query: null, passes: 0, ref: null }));

        // finished tiles: raw values, and the same tiles coloured
        this.sheet = 2048;
        this.perRow = Math.floor(this.sheet / STORED);
        this.layers = small ? 3 : 5;
        this.values = texture(gl, 'rg32ui', this.sheet, this.sheet, { layers: this.layers });
        this.colors = texture(gl, 'rgb10', this.sheet, this.sheet, { layers: this.layers, linear: true });
        const each = (tex) => Array.from({ length: this.layers }, (_, layer) => framebuffer(gl, [{ tex, layer }]));
        this.valueFbo = each(this.values);
        this.colorFbo = each(this.colors);
        this.capacity = this.layers * this.perRow ** 2;
        this.free = Array.from({ length: this.capacity }, (_, i) => this.capacity - 1 - i);
        this.levels = new Map();
        this.tiles = new Set();

        this.statsTex = texture(gl, 'rgba32ui', 64, 1);
        this.statsFbo = framebuffer(gl, [{ tex: this.statsTex }]);
        this.statsQueue = [];
        this.statsReads = [];
        this.summitTex = texture(gl, 'rgba32ui', SUMMIT_TILES, 1);
        this.bestTex = texture(gl, 'rgba32ui', 1, 1);
        this.summitFbo = framebuffer(gl, [{ tex: this.summitTex }]);
        this.bestFbo = framebuffer(gl, [{ tex: this.bestTex }]);
        this.probeFbo = framebuffer(gl, [{ tex: texture(gl, 'rgba32ui', 256, 256) }]);
        this.detailReads = [];

        this.measure = new Program(gl, QUAD_VERTEX, measureShader(false));
        this.measureLive = new Program(gl, QUAD_VERTEX, measureShader(true));
        this.shade = new Program(gl, SHADE_VERTEX, SHADE_FRAGMENT);
        this.stats = new Program(gl, QUAD_VERTEX, STATS_FRAGMENT);
        this.summit = new Program(gl, QUAD_VERTEX, SUMMIT_FRAGMENT);
        this.best = new Program(gl, QUAD_VERTEX, BEST_FRAGMENT);
        this.detail = new Program(gl, QUAD_VERTEX, DETAIL_FRAGMENT);
        this.probe = new Program(gl, QUAD_VERTEX, PROBE_FRAGMENT);
        this.composer = new Program(gl, COMPOSE_VERTEX, COMPOSE_FRAGMENT);
        this.live = null;
        this.queries = [];
        this.references?.dispose();
        this.references = new References(gl, () => this.wake());
    }

    resize() {
        const ratio = window.devicePixelRatio || 1;
        const [w, h] = this.size || [this.canvas.clientWidth, this.canvas.clientHeight].map((n) => Math.max(1, Math.round(n * ratio)));
        if (w === this.view.width && h === this.view.height && this.canvas.width === w) return;
        this.canvas.width = w; this.canvas.height = h;
        this.view.width = w; this.view.height = h;
        this.ratio = ratio;
        this.live?.dispose();
        this.live = null;
        this.wake();
    }

    // ---- what to draw ----

    /**
     * settings: {ast, params, julia, c: [x, y], iterations, cutoff, animating}. Values that are
     * changing continuously take the live path: the whole view is redrawn every frame at whatever
     * resolution keeps up, and tiles take over once things hold still.
     */
    setFormula(settings) {
        settings = { animating: false, ...settings };
        const { ast, params, julia, c, iterations, cutoff, animating, legacyTan } = settings;
        const same = this.settings && this.settings.ast === ast && this.settings.julia === julia && this.settings.cutoff === cutoff && this.settings.iterations === iterations && this.settings.legacyTan === legacyTan;
        const values = JSON.stringify([params, julia ? c : 0]);
        if (same && values === this.settingsValues && animating === this.settings.animating) return;
        const moving = same && values !== this.settingsValues;
        this.settings = settings;
        this.settingsValues = values;
        const now = performance.now();
        if (moving) this.liveUntil = now + 250;
        const live = moving || animating;
        // integer exponents get exact repeated multiplication, but only once the value has settled
        const program = compileFormula(ast, params, { specialize: !live, julia: julia ? c : null, legacyTan });
        const asked = Math.max(1.01, Math.min(cutoff || 100, 1e9)), degree = program.degree > 1.05 ? program.degree : 0;
        // Low powers grow so slowly that the smooth count shows its seams unless they get further out.
        const radius = degree && degree < 1.95 && asked >= 50 ? Math.max(asked, 1e6) : asked, lnR = Math.log(radius);
        this.next = {
            id: ++this.sceneId, program, radius, live, iterations: Math.max(1, iterations || 500), boost: 1,
            smooth: { u_R2: radius * radius, u_lnR: lnR, u_logDegree: degree ? Math.log(degree) : 0 },
            // keeps colours where they have always been, whatever the radius
            shift: 1 + Math.log2(Math.max(Math.log(asked), 0.05)) + (degree ? Math.log(lnR / Math.log(asked)) / Math.log(degree) : 0),
            constants: new Float32Array(program.consts.flatMap((k) => k.value.map((v) => (Number.isFinite(v) ? v : 0)))),
        };
        if (!live) this.settleAt = 0; else this.settleAt = now + 300;
        this.wake();
    }

    setView(x, y, zoom) { this.view.set(x, y, zoom); this.onView(); this.wake(); }
    setScheme(name) { this.scheme = Math.max(0, SCHEMES.indexOf(name)); this.shaded = null; this.wake(); }
    setRelief(v) { this.relief = v; this.shaded = null; this.wake(); }
    setQuality(v) { this.quality = v; this.wake(); }

    program(scene, kind, live) {
        const key = `${kind}|${live}|${scene.program.julia ? 1 : 0}|${scene.program.shape}`;
        let p = this.programs.get(key);
        if (!p) {
            p = new Program(this.gl, QUAD_VERTEX, (kind === 'direct' ? directShader : deltaShader)(scene.program, live));
            if (kind === 'delta') p.trees = deltaCode(scene.program).trees;
            this.programs.set(key, p);
            if (this.programs.size > 24) { const [old] = this.programs.keys(); this.programs.get(old).dispose(); this.programs.delete(old); }
        }
        return p;
    }

    isDirect(L, scene) {
        const [x, y] = this.view.toDoubles();
        return !(scene.program.nodes[scene.program.root].dep & 1) || L + Math.max(0, Math.log2(Math.max(Math.abs(x), Math.abs(y)))) <= DIRECT_LIMIT;
    }

    maxIter(scene = this.scene) {
        // grows with depth in steps, so that "reached the limit" means the same for tiles made moments apart
        const depth = Math.max(0, this.view.zoom - 3), growth = 2 ** (Math.ceil(2 * Math.log2(1 + depth / 8)) / 2);
        return Math.min(5e7, Math.round(scene.iterations * growth * scene.boost));
    }

    // ---- frame ----

    wake() { if (!this.raf && !this.disposed) { this.chained = false; this.last = performance.now(); this.raf = requestAnimationFrame(this.tick); } }

    tick(now) {
        this.raf = 0;
        if (this.disposed || this.lost) return;
        const dt = Math.min(100, Math.max(1, now - this.last));
        this.last = now;
        // The display's own frame time is the shortest seen lately. While something is moving, our
        // share of it shrinks when frames arrive late and recovers after.
        if (this.chained) {
            this.interval = dt < this.interval && dt > 3 ? dt : Math.min(16.7, this.interval * 1.002);
            if (this.moving || this.scene?.live) this.share = Math.max(0.3, Math.min(1, dt > this.interval * 1.5 ? this.share * 0.85 : this.share + 0.02));
        }
        this.chained = true;
        let busy = true;
        try { busy = this.frame(now, dt); } catch (error) { console.error(error); this.onError(error); return; }
        if (busy) this.raf = requestAnimationFrame(this.tick);
        else if (this.scene) {
            try { localStorage.setItem(MEMORY, JSON.stringify(this.rates)); } catch { /* private browsing */ }
            this.onIdle?.();
        }
    }

    frame(now, dt) {
        this.frameId++;
        const moving = this.moving = this.motion ? this.motion(dt) : false;
        if (moving) this.onView();
        this.collect(now);

        if (this.settleAt && now > this.settleAt && !this.settings.animating) { this.settleAt = 0; const s = this.settings; this.settings = null; this.setFormula(s); }
        if (this.next && this.readyToShow(this.next)) this.adopt(now);
        const { scene } = this;
        if (!scene) return !!this.next;

        const { view } = this;
        const pixels = view.width * view.height;
        // samples per pixel edge stays within [bias, 2 bias), capped so the visible tiles fit the cache
        const bias = Math.min(this.quality * (this.ratio > 1.6 ? 0.75 : 1.08), Math.sqrt((0.5 * this.capacity * TILE * TILE) / pixels) / 2);
        const L = Math.ceil(view.density + Math.log2(bias));
        this.L = L;

        let working = false;
        if (scene.live) working = this.drawLive(now, scene);
        else working = this.fillTiles(now, scene, L, moving);
        const still = this.compose(now, scene, L);
        return moving || working || !still || !!this.next || !!this.settleAt || this.statsReads.length > 0 || this.queries.length > 0;
    }

    readyToShow(scene) {
        if (scene.live) return this.program(scene, this.isDirect(Math.ceil(this.view.density), scene) ? 'direct' : 'delta', true).ready() && this.measureLive.ready() && this.shade.ready();
        const direct = this.isDirect(Math.ceil(this.view.density), scene);
        const p = this.program(scene, direct ? 'direct' : 'delta', false);
        return p.ready() && this.measure.ready() && this.shade.ready() && this.composer.ready();
    }

    // Switch formulas, keeping the old picture underneath until the new one has dissolved in.
    adopt(now) {
        const old = this.scene, next = this.next;
        this.next = null;
        if (old && !next.live && !old.live && this.L !== undefined) this.snapshot(now);
        this.scene = next;
        this.cancelBlocks(() => true);
        this.tiles.forEach((t) => this.drop(t));
        this.levels.clear();
        this.shaded = null;
    }

    // ---- iterating tiles ----

    level(L) {
        let level = this.levels.get(L);
        if (level) { const [x, y] = level.locate(this.view); if (Math.abs(x) > 2 ** 31 || Math.abs(y) > 2 ** 31) { level.tiles.forEach((t) => this.drop(t)); level = null; } }
        if (!level) { level = new Level(L, this.view); this.levels.set(L, level); }
        return level;
    }

    /** Whether a level is close enough to the view's scale to list the tiles covering it. */
    near(level) { return level.L - this.view.density < 6; }

    /** Tile coordinates covering the view at a level, grown by `margin` tiles. */
    range(level, margin = 0) {
        if (!this.near(level)) throw new Error(`level ${level.L} is far too fine for a view at ${this.view.density}`);
        const { view } = this, [cx, cy] = level.locate(view), r = 2 ** (level.L - view.density);
        const hw = (view.width / 2) * r, hh = (view.height / 2) * r;
        return { cx, cy, r, x0: Math.floor((cx - hw) / TILE) - margin, x1: Math.floor((cx + hw) / TILE) + margin, y0: Math.floor((cy - hh) / TILE) - margin, y1: Math.floor((cy + hh) / TILE) + margin };
    }

    tileAt(level, x, y) {
        const key = tileKey(x, y);
        let t = level.tiles.get(key);
        if (!t) { t = { level, x, y, key, slot: -1, birth: 0, block: null, cap: 0, goal: 0, unfinished: false, seen: 0, priority: 0, wanted: 0, smooth: null, asking: false }; level.tiles.set(key, t); this.tiles.add(t); }
        return t;
    }

    /**
     * Ask for a tile. With `under`, a rougher level that has been asked for too, the tile waits until
     * that level's samples show whether there's any detail here worth a finer look.
     */
    want(level, x, y, priority, under = null) {
        const t = this.tileAt(level, x, y);
        t.wanted = this.frameId;
        t.priority = priority;
        if (t.slot >= 0) t.seen = this.frameId;
        else if (under && !t.block) {
            const at = under.parentOf(level, x, y), p = under.tiles.get(tileKey(at.x, at.y));
            t.skip = false;
            if (p?.skip && p.slot < 0) { t.skip = true; return t; }
            if (!p || p.slot < 0) { this.held = true; return t; }
            if (!p.unfinished && !p.block) {
                const parts = Math.min(4, at.n), k = parts / at.n;
                if (!p.smooth || p.smooth.parts < parts) { this.held = true; if (!p.asking) this.askDetail(p, parts); return t; }
                const n = p.smooth.parts, i = Math.floor(at.fx * k * (n / parts)) , j = Math.floor(at.fy * k * (n / parts));
                let smooth = true;
                for (let v = 0; v < n / parts; v++) for (let u = 0; u < n / parts; u++) smooth &&= p.smooth.map[(j + v) * n + i + u];
                if (smooth) { t.skip = true; return t; }
            }
        }
        // Every tile gets a modest iteration allowance first; those with samples still undecided come
        // back for four times as many, after everything else, so a hard spot never holds up the rest.
        if (!t.block && (t.slot < 0 || (t.unfinished && t.cap < this.cap))) {
            t.goal = Math.min(this.cap, t.cap ? t.cap * 4 : this.allowance(t));
            if (t.cap) t.priority += 8 + Math.log2(t.goal / 600);
            this.queue.push(t);
        }
        return t;
    }

    askDetail(t, parts) {
        const { gl } = this;
        if (!this.detail.ready() || this.detailReads.length > 64) return;
        const s = this.slotAt(t.slot), size = TILE / parts, bits = [];
        t.asking = true;
        gl.bindVertexArray(this.vao);
        gl.disable(gl.BLEND);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.probeFbo);
        gl.viewport(0, 0, 256, 256);
        this.detail.use({ u_values: this.values, u_rect: [-1, -1, size / 128, size / 128] });
        for (let j = 0; j < parts; j++) for (let i = 0; i < parts; i++) {
            const q = gl.createQuery();
            this.detail.set({ u_at: [s.x + 1 + i * size, s.y + 1 + j * size, s.layer] });
            gl.beginQuery(gl.ANY_SAMPLES_PASSED, q);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            gl.endQuery(gl.ANY_SAMPLES_PASSED);
            bits.push(q);
        }
        this.detailReads.push({ t, parts, bits });
    }

    readDetail() {
        const { gl } = this;
        while (this.detailReads.length) {
            const { t, parts, bits } = this.detailReads[0];
            if (!gl.getQueryParameter(bits[bits.length - 1], gl.QUERY_RESULT_AVAILABLE)) return;
            this.detailReads.shift();
            t.asking = false;
            t.smooth = { parts, map: bits.map((q) => { const rough = gl.getQueryParameter(q, gl.QUERY_RESULT); gl.deleteQuery(q); return !rough; }) };
        }
    }

    drop(t) {
        if (t.block) { this.releaseBlock(t.block); }
        if (t.slot >= 0) { this.free.push(t.slot); t.slot = -1; }
        t.level.tiles.delete(t.key);
        this.tiles.delete(t);
    }

    fillTiles(now, scene, L, moving) {
        const cap = this.cap = this.maxIter();
        this.above = [...this.levels.values()].sort((a, b) => b.L - a.L);
        this.queue = [];
        const { focus } = this;
        this.held = false;
        const plan = (level, margin, base, under) => {
            const g = this.range(level, margin), fx = g.cx + focus[0] * g.r, fy = g.cy - focus[1] * g.r;
            for (let y = g.y0; y <= g.y1; y++) for (let x = g.x0; x <= g.x1; x++) {
                const inner = margin === 0 || (x >= g.x0 + margin && x <= g.x1 - margin && y >= g.y0 + margin && y <= g.y1 - margin);
                const d = Math.hypot((x + 0.5) * TILE - fx, (y + 0.5) * TILE - fy) / g.r / this.view.width;
                this.want(level, x, y, base + d + (inner ? 0 : 6), under);
            }
        };
        // Something rough everywhere first, a little beyond the edges so sliding never uncovers nothing;
        // then about one sample per pixel; then, only where there's detail, the anti-aliased version.
        const fine = this.level(L), { r } = this.range(fine);
        // a handful of very coarse tiles reach far past the edges, for sudden moves and for zooming out
        const leaving = this.zoomSpeed < -0.3;
        plan(this.level(L - 6), leaving ? 1 : 0, -1);
        if (leaving) plan(this.level(L - 9 - 3 * Math.round(Math.min(40, -this.zoomSpeed) * 0.12)), 0, -2);
        for (const t of this.level(L - 6).tiles.values()) if (t.wanted === this.frameId) t.keep = L % 3 === 0;
        if (r > 1.5) {
            const rough = this.level(L - 3), middle = this.level(L - 1);
            plan(rough, 1, 0); plan(middle, 1, 2, rough); plan(fine, 1, 4, middle);
        } else {
            const rough = this.level(L - 2);
            plan(rough, 1, 0); plan(fine, 1, 3, rough);
        }
        if (this.zoomSpeed > 0.4 && r < 1.5) {
            // diving: start on the next level around the cursor before it's needed
            const next = this.level(L + 1), g = this.range(next, 0), fx = Math.floor((g.cx + focus[0] * g.r) / TILE), fy = Math.floor((g.cy - focus[1] * g.r) / TILE);
            for (let y = fy - 4; y <= fy + 4; y++) for (let x = fx - 5; x <= fx + 5; x++) this.want(next, x, y, 6 + Math.hypot(x - fx, y - fy) / 10, fine);
        }
        this.cancelBlocks((t) => t.wanted !== this.frameId);
        if (this.frameId % 64 === 0) this.tiles.forEach((t) => { if (t.slot < 0 && !t.block && t.wanted < this.frameId - 60) this.drop(t); });
        this.queue.sort((a, b) => a.priority - b.priority);

        if (!this.isDirect(L, scene)) this.references.ensure(scene, this.view, cap);
        else if (!this.isDirect(L + 6, scene)) {
            // have the deep-zoom program and an orbit ready before floats run out
            this.program(scene, 'delta', false).ready();
            this.references.ensure(scene, this.view, cap);
        }
        const waiting = this.work(now, scene, moving);
        return waiting || this.held || this.queue.length > 0 || this.blocks.some((b) => b.tile) || !!this.references.pending;
    }

    /** Moves queued tiles into free blocks. Returns false if some have to wait for a program or orbit. */
    fillBlocks(now, scene, room) {
        const rest = [];
        let blocked = false;
        const ref = References.covers(this.references.current, scene, this.view) ? this.references.current : null;
        for (const t of this.queue) {
            const direct = this.isDirect(t.level.L, scene), kind = direct ? 'direct' : 'delta';
            if (!this.program(scene, kind, false).ready() || (!direct && !ref)) { blocked = true; rest.push(t); continue; }
            const b = room > 0 ? this.blocks.find((q) => !q.tile) : null;
            if (!b) { rest.push(t); continue; }
            room -= this.expect(t, t.goal);
            Object.assign(b, { tile: t, passes: 0, steps: 0, published: 0, cap: t.goal, since: now, kind, ref: direct ? null : this.references.retain(ref) });
            t.block = b;
            this.place(b, scene);
        }
        this.queue = rest;
        return blocked;
    }

    /** The nearest rougher tile above this one whose statistics are known. */
    hint(t) {
        if (t.hint && t.hint.slot >= 0 && t.hint.mean !== undefined && t.hintFrame === this.statsFrame) return t.hint;
        t.hint = null;
        t.hintFrame = this.statsFrame;
        for (const l of this.above) {
            if (l.L >= t.level.L) continue;
            const at = l.parentOf(t.level, t.x, t.y), p = l.tiles.get(tileKey(at.x, at.y));
            if (p?.mean !== undefined && p.slot >= 0) { t.hint = p; break; }
        }
        return t.hint;
    }

    /** How many iterations to allow a tile's samples at first. */
    allowance(t) {
        const p = this.hint(t);
        if (!p) return Math.max(600, 3 * (this.scene.typical || 0)) | 0;
        return Math.max(600, 4 * p.mean, p.hard > 0.08 ? 2.5 * p.cap : 0) | 0;
    }

    // Average steps a tile's samples will take, judging by the tile itself or the rougher ones above it.
    expect(t, steps) {
        const own = t.hard !== undefined, from = own ? t : this.hint(t);
        if (!from) return steps;
        const hard = Math.min(1, from.hard * 1.3 + 0.03);
        return own ? steps * hard : Math.min(steps, from.mean * 1.3 + 30) * (1 - hard) + steps * hard;
    }

    // Spend this frame's share of GPU time on tiles, recycling blocks as they finish.
    work(now, scene, moving) {
        if (this.queries.length >= 3) return true;           // the GPU is behind; let it catch up
        // nothing to keep smooth while the picture holds still, so work in bigger slices
        const budget = moving ? this.interval * 0.5 * this.share : 26;
        let spent = 0, blocked = false;
        for (let round = 0; round < 12 && spent < budget * 0.9; round++) {
            const deep = !this.isDirect(this.L, scene), rate = this.rates[deep ? 'delta' : 'direct'];
            blocked = this.fillBlocks(now, scene, (budget - spent) * rate - this.blocks.reduce((sum, b) => sum + (b.tile ? 16 : 0), 0));
            let any = false;
            for (const kind of ['direct', 'delta']) {
                const group = this.blocks.filter((b) => b.tile && b.kind === kind);
                if (!group.length) continue;
                any = true;
                spent += this.iterate(now, scene, kind, group, (budget - spent) * this.rates[kind]) / this.rates[kind];
            }
            if (!any) break;
            for (const b of this.blocks) if (b.tile && b.steps >= b.cap) this.complete(b, now);
        }
        this.spentLog = +spent.toFixed(1);
        // a few stubborn samples shouldn't hold back a tile that's otherwise finished
        for (const b of this.blocks) if (b.tile && (b.published ? now - b.published > 700 : b.tile.slot < 0 && now - b.since > 220)) {
            this.publish(b, now);
            b.published = now;
            if (!b.tile.cap) { b.tile.unfinished = true; b.tile.hard = 1; }    // only partly known, should it get interrupted
        }
        return blocked;
    }

    // Where a block's samples are, in the units its program wants.
    place(b, scene) {
        const { tile: t } = b, { level } = t, { L } = level;
        const shiftBy = (o, v) => o + v * TILE - 2 + 0.5;
        if (!b.ref) {
            const [x, y] = level.offsetFrom(0n, 0n, 64), s = 2 ** -L;
            b.uniforms = { u_org: [shiftBy(x, t.x) * s, shiftBy(y, t.y) * s], u_dx: s };
        } else {
            const { ref } = b, [x, y] = level.offsetFrom(ref.x, ref.y, ref.P);
            const ox = shiftBy(x, t.x), oy = shiftBy(y, t.y), far = Math.hypot(Math.max(Math.abs(ox), Math.abs(ox + BLOCK)), Math.max(Math.abs(oy), Math.abs(oy + BLOCK)));
            b.uniforms = { u_org: [ox, oy], u_dx: 1, u_scale: -L, u_top: Math.log2(far) - L <= ref.log2dc ? ref.top : 0 };
        }
    }

    sceneUniforms(scene, kind, program, ref) {
        const u = { ...scene.smooth, ...(scene.constants.length ? { u_k: scene.constants } : {}) };
        if (kind === 'delta') {
            Object.assign(u, ref.uniforms);
            const c = [toDouble(ref.x, ref.P, 0), toDouble(ref.y, ref.P, 0)];
            u.u_c = c;
            if (program.trees.length) u.u_tree = new Float32Array(evalTrees(scene.program, program.trees, c).flat().map((v) => (Number.isFinite(v) ? v : 0)));
        }
        return u;
    }

    /** Advances a group of blocks by one pass worth about `units` sample-steps per sample of a block. */
    iterate(now, scene, kind, group, units) {
        const { gl } = this, p = this.program(scene, kind, false);
        const estimate = (steps) => group.reduce((sum, b) => sum + this.expect(b.tile, Math.min(steps, b.cap - b.steps)), 0);
        let steps = Math.max(...group.map((b) => b.cap - b.steps)), cost = estimate(steps);
        if (cost > units) { steps = Math.max(16, Math.floor((steps * units) / cost)); cost = estimate(steps); }
        gl.bindVertexArray(this.vao);
        gl.disable(gl.BLEND);
        const time = this.beginTimer(kind, cost), pass = ++this.passId;
        const query = !this.asked || this.asked !== this.frameId;
        for (const side of [0, 1]) {
            const src = this.state[side].t;
            let ref;
            for (const b of group) {
                if (b.side !== side || b.ran === pass) continue;
                if (ref === undefined || ref !== b.ref) {
                    if (ref === undefined) { gl.bindFramebuffer(gl.FRAMEBUFFER, this.state[1 - side].fbo); gl.viewport(0, 0, this.edge, this.edge); }
                    ref = b.ref;
                    p.use({ u_s0: src[0], u_s1: src[1], u_s2: src[2], u_known: this.values, ...this.sceneUniforms(scene, kind, p, ref) });
                }
                b.ran = pass;
                const s = b.tile.slot >= 0 ? this.slotAt(b.tile.slot) : null;
                p.set({ ...b.uniforms, u_steps: steps, u_maxIter: b.cap, u_pass: b.passes, u_knownAt: s ? [s.x, s.y, s.layer] : [0, 0, -1], u_slot: [b.x, b.y], u_rect: [(b.x / this.edge) * 2 - 1, (b.y / this.edge) * 2 - 1, (BLOCK / this.edge) * 2, (BLOCK / this.edge) * 2] });
                const ask = query && !b.query && b.passes > 0 && b.steps + steps < b.cap;
                if (ask) { b.query = gl.createQuery(); gl.beginQuery(gl.ANY_SAMPLES_PASSED, b.query); }
                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
                if (ask) gl.endQuery(gl.ANY_SAMPLES_PASSED);
                b.side = 1 - side;
                b.passes++; b.steps += steps;
            }
        }
        this.asked = this.frameId;
        this.endTimer(time);
        return cost;
    }

    complete(b, now) {
        this.publish(b, now);
        if (!b.tile.cap) { b.tile.unfinished = false; b.tile.hard = undefined; }
        b.tile.cap = b.cap;
        this.statsQueue.push(b.tile);
        this.releaseBlock(b);
    }

    beginTimer(kind, units) {
        const { gl, timer } = this;
        if (!timer) return null;
        const q = { query: gl.createQuery(), kind, units };
        gl.beginQuery(timer.TIME_ELAPSED_EXT, q.query);
        return q;
    }
    endTimer(q) { if (q) { this.gl.endQuery(this.timer.TIME_ELAPSED_EXT); this.queries.push(q); } }

    // Pick up answers the GPU has finished since last frame.
    collect(now) {
        const { gl, timer } = this;
        const disjoint = timer && gl.getParameter(timer.GPU_DISJOINT_EXT);
        while (this.queries.length && gl.getQueryParameter(this.queries[0].query, gl.QUERY_RESULT_AVAILABLE)) {
            const q = this.queries.shift(), ms = gl.getQueryParameter(q.query, gl.QUERY_RESULT) / 1e6;
            gl.deleteQuery(q.query);
            if (disjoint || !(ms > 0.05)) continue;
            this.gpuMs = ms;
            const seen = q.units / ms, r = this.rates[q.kind];
            this.rates[q.kind] = Math.min(1e6, Math.max(2, r + (Math.min(seen, r * 2) - r) * (seen < r ? 0.6 : 0.25)));
        }
        if (!timer && this.interval) for (const k in this.rates) this.rates[k] = Math.max(5, Math.min(2000, this.rates[k] * (this.interval > 24 ? 0.93 : 1.01)));
        for (const b of this.blocks) {
            if (!b.query || !gl.getQueryParameter(b.query, gl.QUERY_RESULT_AVAILABLE)) continue;
            const running = gl.getQueryParameter(b.query, gl.QUERY_RESULT);
            gl.deleteQuery(b.query);
            b.query = null;
            if (!running && b.tile) this.complete(b, now);
        }
        this.readDetail();
        this.readLiveDetail();
        this.readSummit();
        this.readStats();
    }

    cancelBlocks(test) {
        for (const b of this.blocks) if (b.tile && test(b.tile)) { const t = b.tile; this.releaseBlock(b); if (t.slot < 0) this.drop(t); }
    }

    releaseBlock(b) {
        if (b.query) { this.gl.deleteQuery(b.query); b.query = null; }
        if (b.ref) { this.references.release(b.ref); b.ref = null; }
        if (b.tile) { b.tile.block = null; b.tile = null; }
    }

    slotAt(slot) {
        const per = this.perRow ** 2, i = slot % per;
        return { layer: Math.floor(slot / per), x: (i % this.perRow) * STORED, y: Math.floor(i / this.perRow) * STORED };
    }

    // Measure a block and put it in the cache.
    publish(b, now) {
        const { gl } = this, t = b.tile;
        if (t.slot < 0) {
            if (!this.free.length) this.evict();
            if (!this.free.length) return;
            t.slot = this.free.pop();
            t.birth = now;
            t.seen = this.frameId;
        }
        const s = this.slotAt(t.slot);
        gl.bindVertexArray(this.vao);
        gl.disable(gl.BLEND);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.valueFbo[s.layer]);
        gl.viewport(0, 0, this.sheet, this.sheet);
        const src = this.state[b.side].t, k = 2 / this.sheet;
        this.measure.use({ u_s0: src[0], u_s1: src[1], u_from: [b.x + 1, b.y + 1], u_to: [s.x, s.y], u_size: [STORED, STORED], u_rect: [s.x * k - 1, s.y * k - 1, STORED * k, STORED * k] });
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        t.stale = true;
        t.smooth = null;
    }

    evict() {
        // least recently seen first, except for the sparse trail of coarse tiles that zooming out will want
        const idle = [...this.tiles].filter((t) => t.slot >= 0 && !t.block && t.seen < this.frameId - 1);
        const trail = idle.filter((t) => t.keep).sort((a, b) => b.seen - a.seen).slice(0, this.capacity >> 2), kept = new Set(trail);
        const old = idle.filter((t) => !kept.has(t)).sort((a, b) => a.seen - b.seen);
        old.slice(0, 64).forEach((t) => this.drop(t));
        for (const [L, level] of this.levels) if (!level.tiles.size && Math.abs(L - this.L) > 8) this.levels.delete(L);
    }

    // ---- learning how many iterations this region needs ----

    // Reading GPU memory back stalls the page until the GPU has caught up. Occlusion queries don't,
    // and each can answer one yes/no question, so the answers come back a bit at a time.
    readStats() {
        const { gl } = this;
        while (this.statsReads.length) {
            const { tiles, bits, first, scene } = this.statsReads[0];
            if (!gl.getQueryParameter(bits[bits.length - 1], gl.QUERY_RESULT_AVAILABLE)) break;
            this.statsReads.shift();
            this.statsFrame = this.frameId;
            let at = 0;
            tiles.forEach((t, i) => {
                let v = 0;
                for (let k = first[i]; k < STATS_BITS; k++) { const q = bits[at++]; if (gl.getQueryParameter(q, gl.QUERY_RESULT)) v |= 1 << k; gl.deleteQuery(q); }
                if (first[i] === 0) t.mean = 2 ** (((v & 63) + 0.5) / 2);
                t.hard = SHARES[(v >> 6) & 7];
                if (t.hard > 0 || t.unfinished) t.stale = true;      // what its undecided samples look like may change
                t.unfinished = t.hard > 0;
                t.late = [0, 0.012, 0.04, 0.1][v >> 9];
            });
            if (scene !== this.scene) continue;
            // Many samples escaping just before the limit, or still undecided at it, mean it's too low:
            // what's truly inside the set is recognised as such long before.
            let late = 0, open = 0, seen = 0, sum = 0;
            let means = 0;
            for (const t of this.tiles) if (t.wanted >= this.frameId - 1 && t.late !== undefined) {
                seen++;
                if (t.mean !== undefined) { sum += t.mean; means++; }
                if (t.cap >= this.cap) { late += t.late; open += t.hard; }
            }
            if (means) scene.typical = sum / means;
            // (unless the last raise already made no difference)
            const share = open / Math.max(1, seen), futile = scene.raisedAt === this.L && share > 0.85 * scene.raisedShare;
            if ((late > 0.01 * seen || (share > 0.05 && !futile)) && this.maxIter() < 4e7 && !scene.live) {
                Object.assign(scene, { boost: scene.boost * 2, raisedAt: this.L, raisedShare: share });
                this.cap = this.maxIter();
            }
        }
        if (this.statsReads.length > 2 || !this.stats.ready() || !this.probe.ready()) return;
        const batch = this.statsQueue.splice(0, 32).filter((t) => t.slot >= 0);
        if (!batch.length) return;
        const at = new Int32Array(256), bits = [];
        batch.forEach((t, i) => { const s = this.slotAt(t.slot); at.set([s.x + 1, s.y + 1, s.layer, t.cap], 4 * i); });
        gl.bindVertexArray(this.vao);
        gl.disable(gl.BLEND);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.statsFbo);
        gl.viewport(0, 0, 64, 1);
        this.stats.use({ u_values: this.values, u_at: at, u_rect: [-1, -1, batch.length / 32, 2] });
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.probeFbo);
        gl.viewport(0, 0, 1, 1);
        this.probe.use({ u_stats: this.statsTex, u_rect: [-1, -1, 2, 2] });
        // only the rough tiles' averages are needed: they predict the cost of the fine ones
        const first = batch.map((t) => (t.level.L < this.L ? 0 : MEAN_BITS));
        for (let i = 0; i < batch.length; i++) for (let k = first[i]; k < STATS_BITS; k++) {
            const q = gl.createQuery();
            this.probe.set({ u_index: i, u_bit: k });
            gl.beginQuery(gl.ANY_SAMPLES_PASSED, q);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            gl.endQuery(gl.ANY_SAMPLES_PASSED);
            bits.push(q);
        }
        this.statsReads.push({ tiles: batch, bits, first, scene: this.scene });
    }

    // ---- live path: one screen-sized pass per frame ----

    liveTarget() {
        if (this.live) return this.live;
        const { gl } = this, { width: w, height: h } = this.view;
        const raw = texture(gl, 'rg32ui', w, h), value = texture(gl, 'rg32ui', w, h, { layers: 1 }), color = texture(gl, 'rgb10', w, h, { layers: 1, linear: true });
        const fbos = [framebuffer(gl, [{ tex: raw }]), framebuffer(gl, [{ tex: value, layer: 0 }]), framebuffer(gl, [{ tex: color, layer: 0 }])];
        this.live = { raw, value, color, fbos, w, h, scale: 0.75, view: null, dispose: () => { [raw, value, color].forEach((t) => gl.deleteTexture(t.tex)); fbos.forEach((f) => gl.deleteFramebuffer(f)); } };
        return this.live;
    }

    drawLive(now, scene) {
        const { gl, view } = this, key = `${scene.id}|${view.key}`;
        const live = this.liveTarget();
        if (live.key === key && !this.queries.length) return false;
        const cap = Math.min(this.maxIter(), 20000);
        // resolution follows how long the last frames took
        const want = Math.sqrt(Math.min(1, (this.rates.live * this.interval * 0.7 * this.share * 1000) / (view.width * view.height)));
        live.scale += (Math.max(0.25, Math.min(1, want)) - live.scale) * 0.15;
        // in steps, so the picture doesn't breathe
        const q = live.scale > 0.94 ? 1 : Math.ceil(live.scale * 8) / 8, w = Math.max(2, Math.round(view.width * q)), h = Math.max(2, Math.round(view.height * q));
        const density = view.density + Math.log2(q), direct = this.isDirect(Math.ceil(density), scene);
        const p = this.program(scene, direct ? 'direct' : 'delta', true);
        if (!p.ready()) return true;
        let u, ref = null;
        if (direct) {
            const [x, y] = view.toDoubles(), dx = 2 ** -density;
            u = { u_org: [x - (w / 2 - 0.5) * dx, y - (h / 2 - 0.5) * dx], u_dx: dx };
        } else {
            ref = this.references.ensure(scene, view, cap);
            if (!ref) return true;
            const e = -Math.floor(density), dx = 2 ** (-density - e), P = Math.max(ref.P, view.P), up = (v, from) => v << BigInt(P - from);
            const ox = toDouble(up(view.x, view.P) - up(ref.x, ref.P), P, -e), oy = toDouble(up(view.y, view.P) - up(ref.y, ref.P), P, -e);
            u = { u_org: [ox - (w / 2 - 0.5) * dx, oy - (h / 2 - 0.5) * dx], u_dx: dx, u_scale: e, u_top: ref.top };
        }
        gl.bindVertexArray(this.vao);
        gl.disable(gl.BLEND);
        const area = (W, H) => [-1, -1, (2 * w) / W, (2 * h) / H];
        const time = this.beginTimer('live', (w * h) / 1000);
        gl.bindFramebuffer(gl.FRAMEBUFFER, live.fbos[0]);
        gl.viewport(0, 0, live.w, live.h);
        p.use({ ...this.sceneUniforms(scene, direct ? 'direct' : 'delta', p, ref), ...u, u_slot: [0, 0], u_steps: cap, u_maxIter: cap, u_pass: 0, u_rect: area(live.w, live.h) });
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, live.fbos[1]);
        this.measureLive.use({ u_raw: live.raw, u_from: [0, 0], u_to: [0, 0], u_size: [w, h], u_rect: area(live.w, live.h) });
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        this.endTimer(time);
        if (this.frameId % 6 === 0) this.askLiveDetail(live, w, h, density);
        Object.assign(live, { key, view: view.copy(), density, uw: w, uh: h, shadeKey: null, frozen: false });
        return true;
    }

    // The live path has no tiles to know where detail is, so ask about patches of its picture directly.
    askLiveDetail(live, w, h, density) {
        const { gl } = this;
        if (this.livePatches?.bits || !this.detail.ready()) return;
        const size = Math.min(128, Math.max(16, Math.ceil(h / 14))), nx = Math.floor((w - 1) / size), ny = Math.floor((h - 1) / size), bits = [];
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.probeFbo);
        gl.viewport(0, 0, 256, 256);
        this.detail.use({ u_values: live.value, u_rect: [-1, -1, size / 128, size / 128] });
        for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
            const q = gl.createQuery();
            this.detail.set({ u_at: [i * size, j * size, 0] });
            gl.beginQuery(gl.ANY_SAMPLES_PASSED, q);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            gl.endQuery(gl.ANY_SAMPLES_PASSED);
            bits.push(q);
        }
        this.livePatches = { bits, nx, size, w, h, density, view: this.view.copy(), ready: this.livePatches?.ready };
    }

    readLiveDetail() {
        const { gl } = this, p = this.livePatches;
        if (!p?.bits || !gl.getQueryParameter(p.bits[p.bits.length - 1], gl.QUERY_RESULT_AVAILABLE)) return;
        const rough = p.bits.map((q) => { const r = !!gl.getQueryParameter(q, gl.QUERY_RESULT); gl.deleteQuery(q); return r; });
        this.livePatches = { ready: { ...p, bits: null, rough } };
    }

    /**
     * Which patches of the screen hold detail: a Map of {x, y, rough}, in pixels from the centre with y
     * down, keyed so that neighbours are 65536 (across) and 1 (down) apart. Null while unknown.
     */
    detailMap() {
        const map = new Map();
        if (this.scene?.live) {
            const p = this.livePatches?.ready;
            if (!p) return null;
            const { view } = this, k = 2 ** (view.density - p.density), P = Math.max(view.P, p.view.P), up = (v, from) => v << BigInt(P - from);
            const dx = toDouble(up(p.view.x, p.view.P) - up(view.x, view.P), P, view.density), dy = toDouble(up(p.view.y, p.view.P) - up(view.y, view.P), P, view.density);
            p.rough.forEach((rough, n) => {
                const i = n % p.nx, j = Math.floor(n / p.nx);
                map.set((i + 1) * 65536 + j + 1, { x: ((i + 0.5) * p.size - p.w / 2) * k + dx, y: -(((j + 0.5) * p.size - p.h / 2) * k + dy), rough });
            });
            return map;
        }
        for (const L of [this.L - 1, this.L - 2, this.L - 3]) {
            const level = this.levels.get(L);
            if (!level || !this.near(level)) continue;
            const g = this.range(level);
            for (let y = g.y0; y <= g.y1; y++) for (let x = g.x0; x <= g.x1; x++) {
                const t = level.tiles.get(tileKey(x, y)), n = t?.smooth?.parts || (t?.skip ? 2 : 0);
                for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
                    const px = (x * TILE + ((i + 0.5) * TILE) / n - g.cx) / g.r, py = -(y * TILE + ((j + 0.5) * TILE) / n - g.cy) / g.r;
                    map.set(((x - g.x0) * n + i + 1) * 65536 + (y - g.y0) * n + j + 1, { x: px, y: py, rough: !t.skip && !t.smooth.map[j * n + i] });
                }
            }
            if (map.size > 12) return map;
            map.clear();
        }
        return null;
    }

    /**
     * Look for somewhere worth diving to near `near` (pixels from the centre, y down). The answer
     * arrives a few frames later in `this.found` as {view, x, y}, positioned in that earlier view.
     */
    seek(near) {
        const { gl, view, scene } = this;
        if (this.seeking || !scene || scene.live || !this.summit.ready() || !this.best.ready() || !this.probe.ready()) return;
        const level = this.levels.get(this.L - 1);
        if (!level || !this.near(level)) return;
        const g = this.range(level), tiles = [];
        for (let y = g.y0; y <= g.y1; y++) for (let x = g.x0; x <= g.x1; x++) {
            const t = level.tiles.get(tileKey(x, y));
            if (t && t.slot >= 0) tiles.push({ t, x: (x * TILE - g.cx) / g.r - near[0], y: (y * TILE - g.cy) / g.r + near[1] });
        }
        if (tiles.length < 4) return;
        const middle = TILE / 2 / g.r;
        tiles.sort((a, b) => Math.hypot(a.x + middle, a.y + middle) - Math.hypot(b.x + middle, b.y + middle)).splice(SUMMIT_TILES);
        const at = new Int32Array(4 * SUMMIT_TILES), place = new Float32Array(2 * SUMMIT_TILES);
        tiles.forEach(({ t, x, y }, i) => { const s = this.slotAt(t.slot); at.set([s.x + 1, s.y + 1, s.layer, 0], 4 * i); place.set([x / view.height, y / view.height], 2 * i); });
        gl.bindVertexArray(this.vao);
        gl.disable(gl.BLEND);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.summitFbo);
        gl.viewport(0, 0, SUMMIT_TILES, 1);
        this.summit.use({ u_values: this.values, u_at: at, u_place: place, u_step: 1 / g.r / view.height, u_target: 250 + 45 * Math.max(0, view.zoom), u_rect: [-1, -1, (2 * tiles.length) / SUMMIT_TILES, 2] });
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.bestFbo);
        gl.viewport(0, 0, 1, 1);
        this.best.use({ u_stats: this.summitTex, u_count: tiles.length, u_rect: [-1, -1, 2, 2] });
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.probeFbo);
        this.probe.use({ u_stats: this.bestTex, u_index: 0, u_rect: [-1, -1, 2, 2] });
        const bits = Array.from({ length: 17 }, (_, k) => {
            const q = gl.createQuery();
            this.probe.set({ u_bit: k });
            gl.beginQuery(gl.ANY_SAMPLES_PASSED, q);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            gl.endQuery(gl.ANY_SAMPLES_PASSED);
            return q;
        });
        this.seeking = { bits, tiles, near, r: g.r, view: view.copy() };
    }

    readSummit() {
        const { gl } = this, s = this.seeking;
        if (!s || !gl.getQueryParameter(s.bits[16], gl.QUERY_RESULT_AVAILABLE)) return;
        this.seeking = null;
        let v = 0;
        s.bits.forEach((q, k) => { if (gl.getQueryParameter(q, gl.QUERY_RESULT)) v |= 1 << k; gl.deleteQuery(q); });
        const tile = s.tiles[(v >> 8) & 255], i = v & 255;
        if (v >> 16 && tile) this.found = { view: s.view, x: tile.x + s.near[0] + ((i % 15) * 8 + 8) / s.r, y: -(tile.y - s.near[1] + (Math.floor(i / 15) * 8 + 8) / s.r) };
    }

    /** True once it's certain that no detail is in view. */
    get barren() { const map = this.detailMap(); return !!map && map.size > 12 && ![...map.values()].some((b) => b.rough); }

    /** Where a point given in pixels of an earlier view is now, in pixels from the centre, y down. */
    carry({ view: then, x, y }) {
        const { view } = this, P = Math.max(view.P, then.P), up = (v, from) => v << BigInt(P - from), k = 2 ** Math.min(60, view.density - then.density);
        return [
            x * k + toDouble(up(then.x, then.P) - up(view.x, view.P), P, view.density),
            y * k - toDouble(up(then.y, then.P) - up(view.y, view.P), P, view.density),
        ];
    }

    // Keep what's on screen as a backdrop.
    snapshot(now) {
        const live = this.liveTarget();
        // still showing an earlier one, or the view has jumped away from what was last drawn
        if (live.view || Math.abs(this.L - this.view.density) > 3) return;
        this.compose(now, this.scene, this.L, live.fbos[2]);
        Object.assign(live, { key: null, view: this.view.copy(), density: this.view.density, uw: live.w, uh: live.h, frozen: true });
    }

    // ---- colouring and composing ----

    shadeRects(texture, fbo, layer, w, h, rects, scene, now) {
        const { gl } = this;
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.viewport(0, 0, w, h);
        gl.disable(gl.BLEND);
        gl.bindVertexArray(this.instanceVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
        const data = new Float32Array(rects.length * 10);
        rects.forEach((r, i) => data.set(r, i * 10));
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
        this.shade.use({ u_values: texture, u_layer: layer, u_size: [w, h], u_scheme: this.scheme, u_time: ((now - this.start) / 1000) % 3600, u_shift: scene.shift, u_relief: this.relief * (scene.smooth.u_logDegree ? 1 : 0.6) });
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, rects.length);
    }

    /** Draws the frame, to the screen by default. Returns true when nothing is still fading or animating. */
    compose(now, scene, L, target = null) {
        const { gl, view } = this;
        if (!this.composer.ready() || !this.shade.ready()) return false;
        const animated = ANIMATED.has(SCHEMES[this.scheme]);
        // shading works in screen pixels, so it follows the zoom in steps too small to see
        const palette = `${this.scheme}|${this.relief}|${Math.round(view.density * 12)}`;
        const quads = [], used = new Set();
        let covered = true, still = !animated, blur = 0, cells = 0, holes = 0;
        const { live } = this;
        const add = (x0, y0, x1, y1, u, v, size, layer, alpha, r) => quads.push(x0, y0, x1, y1, u / this.sheet, v / this.sheet, size / this.sheet, layer, alpha, r);

        if (!scene.live) {
            const level = this.level(L), g = this.range(level), finer = this.levels.get(L + 1);
            const above = this.above.filter((l) => l.L < L && l.L > L - 16);
            const inner = finer && { dx: Number(finer.ox - 2n * level.ox), dy: Number(finer.oy - 2n * level.oy) };
            const X = (x) => (x * TILE - g.cx) / g.r, Y = (y) => (y * TILE - g.cy) / g.r;
            const alphaOf = (t) => { const a = Math.min(1, (now - t.birth) / FADE); if (a < 1) still = false; return a * a * (3 - 2 * a); };
            const use = (t) => { t.seen = this.frameId; used.add(t); return this.slotAt(t.slot); };
            for (let y = g.y0; y <= g.y1; y++) for (let x = g.x0; x <= g.x1; x++) {
                const x0 = X(x), x1 = X(x + 1), y0 = Y(y), y1 = Y(y + 1);
                const t = level.tiles.get(tileKey(x, y)), ready = t && t.slot >= 0, a = ready ? alphaOf(t) : 0;
                cells++;
                const solid = (q) => q && q.slot >= 0 && (q.hard ?? 0) < 0.25;
                if (!solid(t)) {
                    let up = 7;
                    for (const l of above) { const at = l.parentOf(level, x, y); if (solid(l.tiles.get(tileKey(at.x, at.y)))) { up = Math.min(7, Math.log2(at.n)); break; } }
                    blur += Math.max(0, up - Math.log2(Math.max(1, g.r)));
                }
                if (a < 1 || t.unfinished || t.block || t.slot < 0) {
                    // from the roughest ancestor needed down to the finest one available
                    const stack = [];
                    for (const l of above) {
                        const at = l.parentOf(level, x, y), p = l.tiles.get(tileKey(at.x, at.y));
                        if (!p || p.slot < 0) continue;
                        const pa = alphaOf(p);
                        stack.push([p, at, pa]);
                        if (pa >= 1 && !p.unfinished && !p.block) break;
                    }
                    if (!stack.length || stack[stack.length - 1][2] < 1) covered = false;
                    if (!stack.length && !ready) holes++;

                    for (const [p, at, pa] of stack.reverse()) {
                        const s = use(p), size = TILE / at.n;
                        add(x0, y0, x1, y1, s.x + 1 + at.fx * size, s.y + 1 + at.fy * size, size, s.layer, pa, g.r / at.n);
                    }
                    if (finer) for (let i = 0; i < 4; i++) {
                        const cx = 2 * x + (i & 1), cy = 2 * y + (i >> 1), ch = finer.tiles.get(tileKey(cx - inner.dx, cy - inner.dy));
                        if (!ch || ch.slot < 0) continue;
                        const s = use(ch);
                        add(X(cx / 2), Y(cy / 2), X((cx + 1) / 2), Y((cy + 1) / 2), s.x + 1, s.y + 1, TILE, s.layer, 1, g.r * 2);
                    }
                }
                if (ready) { const s = use(t); add(x0, y0, x1, y1, s.x + 1, s.y + 1, TILE, s.layer, a, g.r); }
            }
            // how many octaves too coarse the picture is on average; continuous zooms pace themselves by it
            this.blur = cells ? blur / cells : 0;
            this.holes = cells ? holes / cells : 0;
            if (this.shaded !== palette) { this.tiles.forEach((t) => { t.stale = true; }); this.shaded = palette; }
        }

        // colour whatever changed
        const byLayer = new Map();
        const settled = this.cap === this.shadedCap;
        this.shadedCap = this.cap;
        for (const t of used) if (animated || t.stale || (!settled && t.unfinished)) {
            const s = this.slotAt(t.slot);
            if (!byLayer.has(s.layer)) byLayer.set(s.layer, []);
            byLayer.get(s.layer).push([s.x, s.y, STORED, STORED, 2 ** (t.level.L - view.density), t.cap < this.cap || t.hard === undefined ? 1 : 0]);
            t.stale = false;
        }
        for (const [layer, rects] of byLayer) this.shadeRects(this.values, this.colorFbo[layer], layer, this.sheet, this.sheet, rects, scene, now);

        const backdrop = live?.view && (scene.live || !covered);
        if (backdrop && !live.frozen && (animated || live.shadeKey !== palette)) { this.shadeRects(live.value, live.fbos[2], 0, live.w, live.h, [[0, 0, live.uw, live.uh, 2 ** (live.density - view.density)]], scene, now); live.shadeKey = palette; }

        gl.bindFramebuffer(gl.FRAMEBUFFER, target);
        gl.viewport(0, 0, view.width, view.height);
        gl.clearColor(0.004, 0.004, 0.008, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindVertexArray(this.instanceVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
        const half = [view.width / 2, view.height / 2];
        if (backdrop) {
            const P = Math.max(view.P, live.view.P), up = (v, from) => v << BigInt(P - from), k = 2 ** Math.min(200, view.density - live.density);
            const dx = toDouble(up(live.view.x, live.view.P) - up(view.x, view.P), P, view.density), dy = toDouble(up(live.view.y, live.view.P) - up(view.y, view.P), P, view.density);
            const hw = (live.uw / 2) * k, hh = (live.uh / 2) * k;
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([dx - hw, dy - hh, dx + hw, dy + hh, 0, 0, live.uw / live.w, 0, 1, 1 / k]), gl.STREAM_DRAW);
            this.composer.use({ u_color: live.color, u_half: half, u_screen: !target, u_aspect: (live.uh / live.h) / (live.uw / live.w) });
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1);
        } else if (live && !scene.live && covered) { live.view = null; live.key = null; live.frozen = false; }
        if (quads.length) {
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(quads), gl.STREAM_DRAW);
            this.composer.use({ u_color: this.colors, u_half: half, u_screen: !target, u_aspect: 1 });
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, quads.length / 10);
        }
        return still && (scene.live || covered);
    }

    /** The picture as a PNG blob. */
    capture() {
        if (!this.scene) return Promise.resolve(null);
        this.compose(performance.now(), this.scene, this.L);
        return new Promise((resolve) => this.canvas.toBlob(resolve, 'image/png'));
    }

    info() {
        const ref = this.references.current, active = this.blocks.filter((b) => b.tile).length;
        return { zoom: this.view.zoom, L: this.L, maxIter: this.scene ? this.maxIter() : 0, active, queued: this.queue?.length || 0, tiles: this.tiles.size, rates: { ...this.rates }, gpuMs: this.gpuMs, orbit: ref && { length: ref.length, ms: ref.ms, P: ref.P, top: ref.top }, computing: this.references.pending?.progress ?? null, live: this.live?.scale, blur: this.blur, holes: this.holes, interval: this.interval };
    }

    dispose() {
        this.disposed = true;
        cancelAnimationFrame(this.raf);
        this.observer.disconnect();
        this.references.dispose();
        this.canvas.removeEventListener('webglcontextlost', this.onLost);
        this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    }
}
