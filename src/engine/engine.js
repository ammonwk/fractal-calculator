// The renderer. Samples live on an infinite sheet of tiles fixed to the complex plane, not to the
// screen: each is computed once, so sliding the picture reuses exactly the same samples and can't
// shimmer, and work per frame is bounded however deep the view is.
//
// This part runs the show. Refiner makes the tiles, LivePicture draws formulas that are changing,
// Compositor colours all that and puts it on screen, and Pace says how much of it fits in a frame.
//
// The GPU is only ever given work from within a frame, and there are none while the page is out of
// sight. Phones forbid apps in the background to draw, and one that does it anyway too often gets no
// more drawing done at all, not even after a reload, until somebody closes it.
import { Compositor } from './compositor.js';
import { getContext, responds } from './gl.js';
import { LivePicture } from './live.js';
import { Pace } from './pace.js';
import { DetailProbe } from './probes.js';
import { FormulaPrograms } from './programs.js';
import { References } from './references.js';
import { Refiner } from './refiner.js';
import { createScene } from './scene.js';
import { Survey } from './survey.js';
import { Tiles } from './tiles.js';
import { TILE, View } from './view.js';

const SETTLE = 300; // ms after a value last changed that it counts as holding still
const MERCY = 1500; // ms the browser gets to give the GPU back
const UNHURRIED = 30; // ms between pictures on a phone while nothing in them moves and only detail is coming in
const WAKING = 3000; // ms after coming back into sight during which losing the GPU isn't our work's fault

const nothing = () => {};

export class Engine {
    /**
     * `size` fixes the picture's size in pixels, for canvases that aren't on the page. `frugal` has it
     * make do with little memory, as on phones.
     *   onView      the view has changed
     *   onFinished  a frame left nothing to improve
     *   onError     the formula can't be drawn
     *   onLost      the browser took the GPU away, and may give it back. Gets its reason, if it has one
     *   onBack      it did
     *   onGone      it didn't; it takes a new canvas to go on
     */
    constructor(
        canvas,
        {
            size = null,
            frugal = false,
            onView = nothing,
            onFinished = nothing,
            onError = nothing,
            onLost = nothing,
            onBack = nothing,
            onGone = nothing,
        } = {},
    ) {
        Object.assign(this, { canvas, size, frugal, onView, onFinished, onError, onLost, onBack, onGone });
        this.view = new View();
        this.motion = null; // set by Gestures: moves the view each frame, and says whether it did
        this.focus = [0, 0]; // where attention is, in pixels from the centre
        this.zoomSpeed = 0; // octaves per second, for looking ahead
        this.scene = null; // what's being drawn
        this.next = null; // what will be, once its programs are ready
        this.settings = null; // what it was made from
        this.settleAt = 0; // when a changing formula will count as settled
        this.L = 0; // the level of tiles on screen
        this.moving = false;
        this.raf = 0;
        this.drawnAt = -Infinity; // when the picture was last put together
        this.lost = false;
        this.emptied = false; // whether it was, and everything on the GPU has to be made again
        this.asleep = document.hidden; // nobody can see the page
        this.wokeAt = -Infinity;
        this.disposed = false;

        this.look = ['Rainbow', 0.6];
        this.quality = 1;

        this.tick = this.tick.bind(this);
        this.listeners = [
            [canvas, 'webglcontextlost', (e) => this.handleLoss(e)],
            [canvas, 'webglcontextrestored', () => this.handleReturn()],
            [document, 'visibilitychange', () => this.handleVisibility()],
        ];
        this.listeners.forEach(([target, type, handler]) => target.addEventListener(type, handler));
        this.setup();
        this.observer = new ResizeObserver(() => this.resize());
        this.observer.observe(canvas);
        this.resize();
    }

    /** Makes everything that lives on the GPU. */
    setup() {
        const { canvas, view } = this;
        const gl = getContext(canvas);
        // phones have little memory and patience
        const small = (this.small = this.frugal || Math.min(screen.width, screen.height) < 600);
        const sound = this.asleep || responds(gl);
        this.gl = gl;
        this.references?.dispose();
        this.references = new References(gl, view, () => this.wake());
        this.pace = new Pace(gl, this.pace?.rates);
        this.programs = new FormulaPrograms(gl, view);
        this.tiles = new Tiles(gl, view, small);
        const detail = new DetailProbe(gl);
        this.survey = new Survey(gl, this.tiles, detail);
        const { references, pace, programs, tiles, survey } = this;
        this.live = new LivePicture({ gl, view, small, pace, programs, references, detail });
        this.refiner = new Refiner({ gl, view, small, pace, programs, references, tiles, survey });
        this.compositor = new Compositor({ gl, view, tiles, live: this.live });
        this.compositor.setLook(...this.look);
        this.emptied = false;
        this.responsive = this.asleep || (sound && responds(gl)); // whether the GPU does what it's told
        this.dead = this.responsive ? null : sound ? 'since it was set up' : 'from the start';
        this.lost = !this.responsive;
    }

    handleLoss(e) {
        e.preventDefault();
        this.lost = true;
        cancelAnimationFrame(this.raf);
        this.raf = 0;
        if (!this.asleep && performance.now() - this.wokeAt > WAKING) this.pace.backOff();
        this.onLost(e.statusMessage);
        this.awaitReturn();
    }

    awaitReturn() {
        clearTimeout(this.waiting);
        if (this.lost && !this.asleep) this.waiting = setTimeout(() => this.onGone(), MERCY);
    }

    handleReturn() {
        this.lost = false;
        this.emptied = this.returning = true;
        clearTimeout(this.waiting);
        this.wake();
    }

    handleVisibility() {
        this.asleep = document.hidden;
        cancelAnimationFrame(this.raf);
        this.raf = 0;
        this.awaitReturn();
        if (this.asleep) return;
        this.wokeAt = performance.now();
        this.pace.forget();
        this.resize();
        this.wake();
    }

    resize() {
        const { canvas, view } = this;
        // phones try other sizes on a page they've just put away, to have pictures of it for later
        if (this.asleep && canvas.width === view.width) return;
        const ratio = window.devicePixelRatio || 1;
        const [w, h] = this.size
            ? [this.size, this.size]
            : [canvas.clientWidth, canvas.clientHeight].map((n) => Math.max(1, Math.round(n * ratio)));
        if (w === view.width && h === view.height && canvas.width === w) return;
        canvas.width = view.width = w;
        canvas.height = view.height = h;
        this.ratio = ratio;
        this.live.drop();
        this.wake();
    }

    // ---- what to draw ----

    /**
     * settings: see createScene, and `animating`, whether a value is being changed right now. Such a
     * formula is redrawn every frame at whatever resolution keeps up, and tiles take over once it holds still.
     */
    setFormula(settings) {
        const before = this.settings;
        const same =
            !!before && ['ast', 'julia', 'cutoff', 'iterations', 'legacyTan'].every((k) => before[k] === settings[k]);
        const valuesOf = ({ params, julia, c }) => JSON.stringify([params, julia ? c : 0]);
        const changed = same && valuesOf(before) !== valuesOf(settings);
        if (same && !changed && !!before.animating === !!settings.animating) return;
        this.settings = settings;
        const live = changed || !!settings.animating;
        this.next = createScene(settings, live);
        this.settleAt = live ? performance.now() + SETTLE : 0;
        this.wake();
    }

    setView(x, y, zoom) {
        this.view.set(x, y, zoom);
        this.onView();
        this.wake();
    }

    setScheme(name) {
        this.look[0] = name;
        this.compositor.setLook(...this.look);
        this.wake();
    }

    /** How strongly the picture is lit from the side, 0 to 1. */
    setRelief(relief) {
        this.look[1] = relief;
        this.compositor.setLook(...this.look);
        this.wake();
    }

    /** About how many samples to take along a pixel's edge. */
    setQuality(quality) {
        this.quality = quality;
        this.wake();
    }

    // ---- the frame ----

    wake() {
        this.drawnAt = -Infinity;
        if (this.raf || this.disposed || this.asleep || this.lost) return;
        this.pace.start();
        this.raf = requestAnimationFrame(this.tick);
    }

    tick(now) {
        this.raf = 0;
        if (this.disposed || this.lost || this.asleep) return;
        const gap = this.pace.tick(now, this.moving || !!this.scene?.live);
        try {
            if (this.emptied) this.setup();
            if (this.lost) {
                this.onGone();
                return;
            }
            if (this.returning) this.onBack();
            this.returning = false;
            if (this.frame(now, gap)) this.raf = requestAnimationFrame(this.tick);
            else if (this.scene) this.pace.remember();
        } catch (error) {
            console.error(error);
            this.onError(error);
        }
    }

    /** Returns whether another frame is needed. */
    frame(now, gap) {
        const { view, tiles, pace, survey, refiner, live, compositor, references } = this;
        tiles.frame++;
        this.moving = !!this.motion?.(gap);
        if (this.moving) this.onView();

        pace.collect(now);
        references.collect();
        refiner.collect(now);
        live.collect();
        if (survey.collect() && this.scene && !this.scene.live) refiner.learn(this.scene, this.L);

        if (this.settleAt && now > this.settleAt && !this.settings.animating) {
            this.next = createScene(this.settings, false);
            this.settleAt = 0;
        }
        if (this.next && !this.isHalfway && this.canShow(this.next)) this.adopt(now);
        const { scene, moving } = this;
        if (!scene) return !!this.next;

        // samples per pixel edge stay within [bias, 2 bias), capped so that the tiles on screen fit the cache twice
        const most = Math.sqrt((0.5 * tiles.capacity * TILE * TILE) / (view.width * view.height)) / 2;
        const bias = Math.min(this.quality * (this.ratio > 1.6 ? 0.75 : 1.08), most);
        this.L = Math.ceil(view.density + Math.log2(bias));

        const working = scene.live
            ? live.draw(scene)
            : refiner.advance(now, scene, this.L, { focus: this.focus, zooming: this.zoomSpeed, moving });
        pace.endWork();
        const drawn = moving || !working || !this.small || compositor.animated || now - this.drawnAt > UNHURRIED;
        const complete = drawn && compositor.draw(now, scene, this.L, refiner.cap);
        if (drawn) this.drawnAt = now;
        pace.endFrame(now, scene, drawn);

        const busy = moving || working || !complete || !!this.next || !!this.settleAt || survey.busy || pace.waiting;
        if (!busy) this.onFinished();
        return busy || compositor.animated;
    }

    /** Whether the programs a scene needs have been compiled. */
    canShow(scene) {
        const { programs, compositor } = this;
        const program = programs.get(scene, programs.kindAt(Math.ceil(this.view.density), scene));
        const { measure } = scene.live ? this.live : this.refiner;
        // all of them, to have the browser compile them side by side
        return [program, measure, compositor].map((p) => p.ready()).every(Boolean);
    }

    /**
     * Whether a scene with a changing value is still waiting to be seen. There's always a newer one by
     * then, and if that took over at once, none would ever make it to the screen.
     */
    get isHalfway() {
        const { scene, next, live, references } = this;
        return !!scene?.live && next.live && !live.shows(scene) && references.serves(scene);
    }

    /** Switches formulas, keeping the old picture underneath until the new one has dissolved in. */
    adopt(now) {
        const { scene, next } = this;
        if (scene && !scene.live && !next.live) this.compositor.keep(now, scene, this.L, this.refiner.cap);
        this.scene = next;
        this.next = null;
        this.refiner.cancel();
        this.tiles.clear();
    }

    // ---- the picture ----

    /** Draws it again right away. The canvas can be copied until the browser next shows it, and is empty after that. */
    redraw() {
        if (!this.scene || this.lost || this.emptied || this.asleep) return;
        this.compositor.draw(performance.now(), this.scene, this.L, this.refiner.cap);
    }

    /** The picture as a PNG blob. */
    capture() {
        if (!this.scene) return Promise.resolve(null);
        this.redraw();
        return new Promise((resolve) => {
            this.canvas.toBlob(resolve, 'image/png');
        });
    }

    /** How many octaves too coarse the picture is on average. Continuous zooms pace themselves by it. */
    get blur() {
        return this.compositor.blur;
    }

    /** Whether the picture has been worse than it should be for as long as nothing is changing. */
    get catchingUp() {
        return !!this.raf && !!this.scene && !this.scene.live && (this.blur > 0.05 || this.compositor.holes > 0);
    }

    /** Whether there's a decent picture of the latest formula on screen, if not a perfect one. */
    get presentable() {
        return !!this.scene && !this.next && (this.scene.live || (this.blur < 0.9 && !this.compositor.holes));
    }

    /**
     * Which patches of the screen hold detail: a Map of {x, y, rough}, in pixels from the centre with y
     * down, keyed so that neighbours are 65536 (across) and 1 (down) apart. Null while unknown.
     */
    detailMap() {
        return this.scene?.live ? this.live.detailMap() : this.survey.detailMap(this.L);
    }

    /** What it's up to, for finding out later what went wrong. */
    describe() {
        const { view, scene, tiles, references, refiner, live, pace } = this;
        const { width, height, zoom } = view;
        return {
            zoom,
            size: [width, height],
            moving: this.moving,
            live: scene?.live && live.picture?.scale,
            tiles: tiles.all.size,
            orbit: references.current?.length,
            iterations: refiner.cap,
            dead: this.dead,
            typical: scene?.typical,
            ...pace.describe(),
        };
    }

    dispose() {
        this.disposed = true;
        cancelAnimationFrame(this.raf);
        clearTimeout(this.waiting);
        this.observer.disconnect();
        this.references.dispose();
        this.listeners.forEach(([target, type, handler]) => target.removeEventListener(type, handler));
        // hand the memory back now rather than whenever the canvas gets collected
        this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
}
