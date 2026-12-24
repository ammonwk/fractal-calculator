// Turns mouse, touch, trackpad and keyboard into camera motion. Everything eases, and everything goes
// through the exact view, so there's no depth at which dragging gets coarse.
import { Pilot } from './pilot.js';

const WHEEL = 0.0032; // octaves per pixel of wheel travel
const EASE = 75; // ms for a zoom to cover most of its remaining distance
const GLIDE = 320; // ms for a flick to slow down
const SLIDE = 110; // ms for a move asked for by the page to cover most of its distance
const MIN_ZOOM = -6;
const NUDGE = 24; // CSS pixels the mouse has to move for a dive to turn that way

export class Gestures {
    constructor(engine, element) {
        this.engine = engine;
        this.element = element;
        this.pointers = new Map();
        this.cursor = null; // last position, device pixels from the centre, y down
        this.pending = 0; // octaves still to zoom
        this.anchor = [0, 0];
        this.velocity = [0, 0]; // device pixels per ms
        this.slide = [0, 0]; // device pixels still to go of a move asked for by the page
        this.drive = 0; // octaves per second of continuous zoom
        this.target = null; // where a continuous zoom goes straight to, if it doesn't pick its own way
        this.pace = 1; // how much of that the picture keeps up with
        this.pilot = null; // flies dives, once there has been one
        this.rest = null; // where the mouse was when a dive last turned
        this.touched = false; // whether the picture was dragged since the last frame
        this.lastMove = 0;
        this.pull = null; // detail being drawn in under the cursor, pixels from it
        this.pullAge = Infinity; // ms since that was looked for
        this.listeners = [];
        engine.motion = (dt) => this.step(dt);
        element.style.touchAction = 'none';

        this.on(element, 'wheel', (e) => this.wheel(e), { passive: false });
        this.on(element, 'pointerdown', (e) => this.down(e));
        this.on(element, 'pointermove', (e) => this.move(e));
        this.on(element, 'pointerup', (e) => this.up(e));
        this.on(element, 'pointercancel', (e) => this.up(e));
        this.on(element, 'pointerleave', (e) => {
            if (!this.pointers.size && e.pointerType === 'mouse') this.cursor = null;
        });
        this.on(element, 'dblclick', (e) => {
            this.stop();
            this.zoom(e.shiftKey ? -1.6 : 1.6, this.locate(e));
        });
        this.on(window, 'keydown', (e) => this.key(e));
    }

    on(target, type, handler, options) {
        target.addEventListener(type, handler, options);
        this.listeners.push(() => target.removeEventListener(type, handler, options));
    }

    locate(e) {
        const box = this.element.getBoundingClientRect();
        const k = this.engine.view.width / box.width;
        return [(e.clientX - box.left - box.width / 2) * k, (e.clientY - box.top - box.height / 2) * k];
    }

    /** Zoom by `amount` octaves about a point, smoothly. */
    zoom(amount, at = this.cursor || [0, 0]) {
        this.anchor = at;
        this.pending += amount;
        this.engine.wake();
    }

    /** Move the picture by (dx, dy) device pixels, smoothly. */
    shift(dx, dy) {
        this.slide = [this.slide[0] + dx, this.slide[1] + dy];
        this.engine.wake();
    }

    stop() {
        this.pending = 0;
        this.velocity = [0, 0];
        this.slide = [0, 0];
    }

    /** Zoom continuously at `rate` octaves per second; 0 stops. It goes straight at `target`; inwards without one, it picks its own way. */
    setDrive(rate, target = null) {
        if (rate > 0 && !(this.drive > 0) && !target) {
            this.pilot ||= new Pilot(this.engine);
            this.pilot.begin();
            this.rest = this.cursor;
        }
        this.drive = rate;
        this.target = target;
        this.engine.wake();
    }

    wheel(e) {
        e.preventDefault();
        const scale = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? this.element.clientHeight : 1;
        const travel = Math.max(-400, Math.min(400, e.deltaY * scale));
        this.velocity = [0, 0];
        // trackpad pinches arrive as ctrl+wheel with much smaller numbers
        this.zoom(-travel * WHEEL * (e.ctrlKey ? 4 : 1), (this.cursor = this.locate(e)));
    }

    down(e) {
        if (e.button > 0) return;
        this.element.setPointerCapture(e.pointerId);
        this.pointers.set(e.pointerId, this.locate(e));
        this.stop();
        this.lastMove = performance.now();
        this.engine.wake();
    }

    move(e) {
        const at = this.locate(e);
        const before = this.pointers.get(e.pointerId);
        this.cursor = at;
        if (!before) {
            if (this.isDiving && e.pointerType === 'mouse') this.point(at);
            return;
        }
        const { view } = this.engine;
        if (this.pointers.size === 1) {
            const dx = at[0] - before[0];
            const dy = at[1] - before[1];
            const now = performance.now();
            const dt = Math.max(1, now - this.lastMove);
            view.pan(dx, dy);
            const k = 1 - Math.exp(-dt / 40);
            this.velocity = [
                this.velocity[0] + (dx / dt - this.velocity[0]) * k,
                this.velocity[1] + (dy / dt - this.velocity[1]) * k,
            ];
            this.lastMove = now;
        } else if (this.pointers.size === 2) {
            const [other] = [...this.pointers].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
            const mid = (p) => [(p[0] + other[0]) / 2, (p[1] + other[1]) / 2];
            const gap = (p) => Math.max(8, Math.hypot(p[0] - other[0], p[1] - other[1]));
            const from = mid(before);
            const to = mid(at);
            view.pan(to[0] - from[0], to[1] - from[1]);
            this.applyZoom(Math.log2(gap(at) / gap(before)), to);
            this.anchor = to;
            this.velocity = [0, 0];
        }
        this.pointers.set(e.pointerId, at);
        this.touched = true;
        this.engine.wake();
    }

    /** Pointing somewhere during a dive turns it that way. */
    point(at) {
        const { rest } = this;
        if (rest && Math.hypot(at[0] - rest[0], at[1] - rest[1]) <= NUDGE * this.engine.ratio) return;
        if (rest) this.pilot.steer(at);
        this.rest = at;
    }

    up(e) {
        if (!this.pointers.delete(e.pointerId)) return;
        if (this.pointers.size || performance.now() - this.lastMove > 60 || Math.hypot(...this.velocity) < 0.15) {
            this.velocity = [0, 0];
        }
        if (e.pointerType !== 'mouse') this.cursor = null;
        this.lastMove = performance.now();
        this.engine.wake();
    }

    key(e) {
        const focused = document.activeElement;
        if (e.ctrlKey || e.metaKey || e.altKey || focused.isContentEditable || focused.matches('input, textarea')) {
            return;
        }
        const v = (0.12 * this.engine.view.height) / GLIDE;
        const pans = { ArrowLeft: [v, 0], ArrowRight: [-v, 0], ArrowUp: [0, v], ArrowDown: [0, -v] }[e.key];
        if (pans) this.velocity = pans;
        else if (e.key === '+' || e.key === '=') this.zoom(0.6);
        else if (e.key === '-' || e.key === '_') this.zoom(-0.6);
        else return;
        e.preventDefault();
        this.engine.wake();
    }

    applyZoom(amount, at) {
        const { view } = this.engine;
        const room = Math.max(amount, MIN_ZOOM - view.zoom);
        if (room) view.zoomAt(at[0], at[1], room);
    }

    /** One frame of motion, `dt` ms after the last. Returns whether anything moved. */
    step(dt) {
        const { engine } = this;
        const free = this.pointers.size === 0; // nobody is holding on to the picture
        const speed = this.velocity.some(Boolean);
        const zoomed = this.easeZoom(dt, free) + (free ? this.keepZooming(dt) : 0);
        const moved =
            this.touched ||
            !free ||
            zoomed !== 0 ||
            (free && this.isDiving) ||
            (free && speed) ||
            this.slide.some(Boolean);
        this.touched = false;
        if (free) this.glide(dt);
        this.slideOver(dt);
        engine.zoomSpeed += ((zoomed / dt) * 1000 - engine.zoomSpeed) * (1 - Math.exp(-dt / 120));
        if (Math.abs(engine.zoomSpeed) < 0.02 && !zoomed) engine.zoomSpeed = 0;
        engine.focus = engine.zoomSpeed > 0.1 ? this.anchor : [0, 0];
        return moved;
    }

    /** Whether it's zooming in and picking its own way. */
    get isDiving() {
        return this.drive > 0 && !this.target;
    }

    /** Some of what a wheel or a button has asked for. Returns the octaves zoomed, as does the next. */
    easeZoom(dt, free) {
        if (!this.pending) return 0;
        const part = Math.abs(this.pending) < 0.002 ? this.pending : this.pending * (1 - Math.exp(-dt / EASE));
        this.pending -= part;
        this.applyZoom(part, this.anchor);
        if (free) this.attract(part, dt);
        return part;
    }

    keepZooming(dt) {
        if (!this.drive) return 0;
        // never outrun the picture: ease off while it's still catching up
        const lag = Math.max(0, this.engine.blur - 0.7);
        this.pace += (1 / (1 + 2.5 * lag * lag) - this.pace) * (1 - Math.exp(-dt / 250));
        const rate = this.drive * this.pace;
        if (this.isDiving) {
            const zoomed = this.pilot.step(dt, rate);
            this.anchor = this.pilot.at || [0, 0];
            return zoomed;
        }
        const part = (rate * dt) / 1000;
        this.anchor = this.target || [0, 0];
        this.applyZoom(part, this.anchor);
        return part;
    }

    /** Lets a flick run out. */
    glide(dt) {
        if (!this.velocity.some(Boolean)) return;
        const decay = Math.exp(-dt / GLIDE);
        this.engine.view.pan(...this.velocity.map((v) => v * GLIDE * (1 - decay)));
        this.velocity = this.velocity.map((v) => v * decay);
        if (Math.hypot(...this.velocity) < 0.01) this.velocity = [0, 0];
    }

    /** Some of a move the page has asked for. */
    slideOver(dt) {
        if (!this.slide.some(Boolean)) return;
        const part = Math.hypot(...this.slide) < 0.3 ? 1 : 1 - Math.exp(-dt / SLIDE);
        this.engine.view.pan(...this.slide.map((v) => v * part));
        this.slide = this.slide.map((v) => v * (1 - part));
    }

    /**
     * Zooming in beside some detail would leave it behind and end in flat colour, so the detail
     * nearest the cursor is drawn in under it as you go.
     */
    attract(amount, dt) {
        if (amount <= 0) {
            this.pull = null;
            return;
        }
        const { view, ratio } = this.engine;
        this.pullAge += dt;
        const map = this.pullAge > 100 && this.engine.detailMap();
        if (map) {
            this.pullAge = 0;
            this.pull = null;
            let best = 0.8 * view.height;
            let here = false;
            for (const [key, b] of map) {
                if (!b.rough) continue;
                const x = b.x - this.anchor[0];
                const y = b.y - this.anchor[1];
                const d = Math.hypot(x, y);
                // rich patches count as nearer than lone wisps
                let around = 0;
                for (let j = -1; j <= 1; j++) {
                    for (let i = -1; i <= 1; i++) if (map.get(key + i * 65536 + j)?.rough) around++;
                }
                if (d < 44 * ratio && around > 3) here = true;
                const cost = d * (1.6 - around / 9);
                if (cost < best) {
                    best = cost;
                    this.pull = [x, y];
                }
            }
            if (here) this.pull = null;
        }
        if (!this.pull) return;
        const k = 1 - Math.exp(-2.2 * amount);
        const grown = this.pull.map((v) => v * 2 ** amount);
        view.pan(-grown[0] * k, -grown[1] * k);
        this.pull = grown.map((v) => v * (1 - k));
    }

    dispose() {
        this.listeners.forEach((off) => off());
        this.engine.motion = null;
        this.pilot?.dispose();
    }
}
