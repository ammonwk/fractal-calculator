// The renderer. Samples live on an infinite sheet of tiles fixed to the complex plane, not to the
// screen: each is computed once, so sliding the picture reuses exactly the same samples and can't
// shimmer, and work per frame is bounded however deep the view is.
//
// This part runs the show. Refiner makes the tiles, LivePicture draws formulas that are changing,
// Compositor colours all that and puts it on screen, and Pace says how much of it fits in a frame.
import { Compositor } from './compositor.js';
import { getContext } from './gl.js';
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

const nothing = () => {};

export class Engine {
    /**
     * `size` fixes the picture's size in pixels, for canvases that aren't on the page.
     *   onView      the view has changed
     *   onFinished  a frame left nothing to improve
     *   onError     the formula can't be drawn
     *   onGone      the browser took the GPU away for good; it takes a new canvas to go on
     */
    constructor(
        canvas,
        { size = null, onView = nothing, onFinished = nothing, onError = nothing, onGone = nothing } = {},
    ) {
        Object.assign(this, { canvas, size, onView, onFinished, onError, onGone });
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
        this.lost = false;
        this.disposed = false;

        this.look = ['Rainbow', 0.6];
        this.quality = 1;

        this.tick = this.tick.bind(this);
        this.onLost = this.onLost.bind(this);
        this.onRestored = this.onRestored.bind(this);
        canvas.addEventListener('webglcontextlost', this.onLost);
        canvas.addEventListener('webglcontextrestored', this.onRestored);
        this.setup();
        this.observer = new ResizeObserver(() => this.resize());
        this.observer.observe(canvas);
        this.resize();
    }

    /** Makes everything that lives on the GPU. */
    setup() {
        const { canvas, view } = this;
        const gl = getContext(canvas);
        const small = Math.min(screen.width, screen.height) < 600; // phones have little memory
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
    }

    onLost(e) {
        e.preventDefault();
        this.lost = true;
        this.pace.backOff();
        this.waiting = setTimeout(() => {
            if (this.lost && !this.disposed) this.onGone();
        }, MERCY);
    }

    onRestored() {
        this.lost = false;
        clearTimeout(this.waiting);
        this.setup();
        this.wake();
    }

    resize() {
        const { canvas, view } = this;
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
        if (this.raf || this.disposed) return;
        this.pace.start();
        this.raf = requestAnimationFrame(this.tick);
    }

    tick(now) {
        this.raf = 0;
        if (this.disposed || this.lost) return;
        const gap = this.pace.tick(now, this.moving || !!this.scene?.live);
        try {
            if (this.frame(now, gap)) this.raf = requestAnimationFrame(this.tick);
            else if (this.scene) this.pace.remember();
        } catch (error) {
            console.error(error);
            this.onError(error);
        }
    }

    /** Returns whether another frame is needed. */
    frame(now, gap) {
        const { view, tiles, pace, survey, refiner, live, compositor } = this;
        tiles.frame++;
        this.moving = !!this.motion?.(gap);
        if (this.moving) this.onView();

        pace.collect(now);
        refiner.collect(now);
        live.collect();
        if (survey.collect() && this.scene && !this.scene.live) refiner.learn(this.scene, this.L);

        if (this.settleAt && now > this.settleAt && !this.settings.animating) {
            this.next = createScene(this.settings, false);
            this.settleAt = 0;
        }
        if (this.next && this.canShow(this.next)) this.adopt(now);
        const { scene, moving } = this;
        if (!scene) return !!this.next;

        // samples per pixel edge stay within [bias, 2 bias), capped so that the tiles on screen fit the cache twice
        const most = Math.sqrt((0.5 * tiles.capacity * TILE * TILE) / (view.width * view.height)) / 2;
        const bias = Math.min(this.quality * (this.ratio > 1.6 ? 0.75 : 1.08), most);
        this.L = Math.ceil(view.density + Math.log2(bias));

        const working = scene.live
            ? live.draw(scene, tiles.frame)
            : refiner.advance(now, scene, this.L, { focus: this.focus, zooming: this.zoomSpeed, moving });
        const complete = compositor.draw(now, scene, this.L, refiner.cap);
        pace.endFrame(now, scene, moving);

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

    dispose() {
        this.disposed = true;
        cancelAnimationFrame(this.raf);
        this.observer.disconnect();
        this.references.dispose();
        this.canvas.removeEventListener('webglcontextlost', this.onLost);
        this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
        // hand the memory back now rather than whenever the canvas gets collected
        this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
}
