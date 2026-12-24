// Turns mouse, touch, trackpad and keyboard into camera motion. Everything eases, and everything goes
// through the exact view, so there's no depth at which dragging gets coarse.
import { Pilot } from './pilot.js';

const WHEEL = 0.0032;            // octaves per pixel of wheel travel
const EASE = 75;                 // ms for a zoom to cover most of its remaining distance
const GLIDE = 320;               // ms for a flick to slow down
const SLIDE = 110;               // ms for a move asked for by the page to cover most of its distance
const MIN_ZOOM = -6;
const NUDGE = 24;               // CSS pixels the mouse has to move for a dive to turn that way

export class Gestures {
    /** `frame` tells which part of the canvas is in plain sight (see Pilot); all of it by default. */
    constructor(engine, element, frame = () => ({ x: 0, y: 0, w: engine.view.width / 2, h: engine.view.height / 2 })) {
        this.engine = engine;
        this.element = element;
        this.pointers = new Map();
        this.cursor = null;              // last position, device pixels from the centre, y down
        this.pending = 0;                // octaves still to zoom
        this.anchor = [0, 0];
        this.velocity = [0, 0];          // device pixels per ms
        this.slide = [0, 0];             // device pixels still to go of a move asked for by the page
        this.drive = 0;                  // octaves per second of continuous zoom
        this.frame = frame;
        this.pilot = null;               // flies continuous zooms in, once there has been one
        this.listeners = [];
        engine.motion = (dt) => this.step(dt);
        element.style.touchAction = 'none';

        this.on(element, 'wheel', (e) => this.wheel(e), { passive: false });
        this.on(element, 'pointerdown', (e) => this.down(e));
        this.on(element, 'pointermove', (e) => this.move(e));
        this.on(element, 'pointerup', (e) => this.up(e));
        this.on(element, 'pointercancel', (e) => this.up(e));
        this.on(element, 'pointerleave', (e) => { if (!this.pointers.size && e.pointerType === 'mouse') this.cursor = null; });
        this.on(element, 'dblclick', (e) => { this.stop(); this.zoom(e.shiftKey ? -1.6 : 1.6, this.locate(e)); });
        this.on(window, 'keydown', (e) => this.key(e));
    }

    on(target, type, handler, options) { target.addEventListener(type, handler, options); this.listeners.push(() => target.removeEventListener(type, handler, options)); }

    locate(e) {
        const box = this.element.getBoundingClientRect(), k = this.engine.view.width / box.width;
        return [(e.clientX - box.left - box.width / 2) * k, (e.clientY - box.top - box.height / 2) * k];
    }

    /** Zoom by `amount` octaves about a point, smoothly. */
    zoom(amount, at = this.cursor || [0, 0]) {
        this.anchor = at;
        this.pending += amount;
        this.engine.wake();
    }

    /** Move the picture by (dx, dy) device pixels, smoothly. */
    shift(dx, dy) { this.slide = [this.slide[0] + dx, this.slide[1] + dy]; this.engine.wake(); }

    stop() { this.pending = 0; this.velocity = [0, 0]; this.slide = [0, 0]; }

    /** Zoom continuously at `rate` octaves per second; 0 stops. Inwards it picks its own way, unless told to go `straight`. */
    setDrive(rate, straight = false) {
        if (rate > 0 && !(this.drive > 0) && !straight) { this.pilot ||= new Pilot(this.engine, this.frame); this.pilot.begin(); this.rest = this.cursor; }
        this.drive = rate;
        this.straight = straight;
        this.engine.wake();
    }

    wheel(e) {
        e.preventDefault();
        const scale = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? this.element.clientHeight : 1;
        const travel = Math.max(-400, Math.min(400, e.deltaY * scale));
        this.velocity = [0, 0];
        // trackpad pinches arrive as ctrl+wheel with much smaller numbers
        this.zoom(-travel * WHEEL * (e.ctrlKey ? 4 : 1), this.cursor = this.locate(e));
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
        const at = this.locate(e), before = this.pointers.get(e.pointerId);
        this.cursor = at;
        if (!before) {
            // pointing somewhere during a dive turns it that way
            if (this.drive > 0 && !this.straight && e.pointerType === 'mouse' && Math.hypot(at[0] - (this.rest?.[0] ?? 1e9), at[1] - (this.rest?.[1] ?? 1e9)) > NUDGE * this.engine.ratio) {
                if (this.rest) this.pilot.steer(at);
                this.rest = at;
            }
            return;
        }
        const { view } = this.engine;
        if (this.pointers.size === 1) {
            const dx = at[0] - before[0], dy = at[1] - before[1], now = performance.now(), dt = Math.max(1, now - this.lastMove);
            view.pan(dx, dy);
            const k = 1 - Math.exp(-dt / 40);
            this.velocity = [this.velocity[0] + (dx / dt - this.velocity[0]) * k, this.velocity[1] + (dy / dt - this.velocity[1]) * k];
            this.lastMove = now;
        } else if (this.pointers.size === 2) {
            const [other] = [...this.pointers].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
            const mid = (p) => [(p[0] + other[0]) / 2, (p[1] + other[1]) / 2], gap = (p) => Math.max(8, Math.hypot(p[0] - other[0], p[1] - other[1]));
            const from = mid(before), to = mid(at);
            view.pan(to[0] - from[0], to[1] - from[1]);
            this.applyZoom(Math.log2(gap(at) / gap(before)), to);
            this.anchor = to;
            this.velocity = [0, 0];
        }
        this.pointers.set(e.pointerId, at);
        this.touched = true;
        this.engine.wake();
    }

    up(e) {
        if (!this.pointers.delete(e.pointerId)) return;
        if (this.pointers.size || performance.now() - this.lastMove > 60 || Math.hypot(...this.velocity) < 0.15) this.velocity = [0, 0];
        if (e.pointerType !== 'mouse') this.cursor = null;
        this.lastMove = performance.now();
        this.engine.wake();
    }

    key(e) {
        const el = document.activeElement;
        if (e.ctrlKey || e.metaKey || e.altKey || (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)))) return;
        const step = 0.12 * this.engine.view.height, v = step / GLIDE;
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

    /** One frame of motion. Returns whether anything moved. */
    step(dt) {
        const { engine } = this;
        let moved = this.touched || false, zoomed = 0;
        this.touched = false;
        if (this.pending) {
            const part = Math.abs(this.pending) < 0.002 ? this.pending : this.pending * (1 - Math.exp(-dt / EASE));
            this.pending -= part;
            this.applyZoom(part, this.anchor);
            if (this.pointers.size === 0) this.attract(part, dt);
            zoomed += part;
        }
        if (this.drive && this.pointers.size === 0) {
            // never outrun the picture: ease off while it's still catching up
            const lag = Math.max(0, (engine.blur || 0) - 0.7), pace = 1 / (1 + 2.5 * lag * lag);
            this.pace = (this.pace ?? 1) + (pace - (this.pace ?? 1)) * (1 - Math.exp(-dt / 250));
            const rate = this.drive * this.pace;
            if (rate > 0 && !this.straight) {
                zoomed += this.pilot.step(dt, rate);
                this.anchor = this.pilot.at || [0, 0];
                moved = true;
            } else {
                const { x, y } = this.frame(), part = (rate * dt) / 1000;
                this.applyZoom(part, [x, y]);
                this.anchor = [x, y];
                zoomed += part;
            }
        }
        if (this.pointers.size === 0 && (this.velocity[0] || this.velocity[1])) {
            const decay = Math.exp(-dt / GLIDE), reach = GLIDE * (1 - decay);
            engine.view.pan(this.velocity[0] * reach, this.velocity[1] * reach);
            this.velocity = this.velocity.map((v) => v * decay);
            if (Math.hypot(...this.velocity) < 0.01) this.velocity = [0, 0];
            moved = true;
        }
        if (this.slide[0] || this.slide[1]) {
            const part = Math.hypot(...this.slide) < 0.3 ? 1 : 1 - Math.exp(-dt / SLIDE), by = this.slide.map((v) => v * part);
            engine.view.pan(...by);
            this.slide = this.slide.map((v, i) => v - by[i]);
            moved = true;
        }
        engine.zoomSpeed += ((zoomed / dt) * 1000 - engine.zoomSpeed) * (1 - Math.exp(-dt / 120));
        engine.focus = engine.zoomSpeed > 0.1 ? this.anchor : [0, 0];
        if (Math.abs(engine.zoomSpeed) < 0.02 && !zoomed) engine.zoomSpeed = 0;
        return moved || zoomed !== 0 || this.pointers.size > 0;
    }

    /**
     * Zooming in beside some detail would leave it behind and end in flat colour, so the detail
     * nearest the cursor is drawn in under it as you go.
     */
    attract(amount, dt) {
        if (amount <= 0) { this.pull = null; return; }
        const { view, ratio } = this.engine;
        this.pullAge = (this.pullAge ?? 1e9) + dt;
        const map = this.pullAge > 100 && this.engine.detailMap();
        if (map) {
            this.pullAge = 0;
            this.pull = null;
            let best = 0.8 * view.height, here = false;
            for (const [key, b] of map) {
                if (!b.rough) continue;
                const x = b.x - this.anchor[0], y = b.y - this.anchor[1], d = Math.hypot(x, y);
                // rich patches count as nearer than lone wisps
                let around = 0;
                for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if (map.get(key + i * 65536 + j)?.rough) around++;
                if (d < 44 * ratio && around > 3) here = true;
                const cost = d * (1.6 - around / 9);
                if (cost < best) { best = cost; this.pull = [x, y]; }
            }
            if (here) this.pull = null;
        }
        if (!this.pull) return;
        const k = 1 - Math.exp(-2.2 * amount), grown = this.pull.map((v) => v * 2 ** amount);
        view.pan(-grown[0] * k, -grown[1] * k);
        this.pull = grown.map((v) => v * (1 - k));
    }

    dispose() { this.listeners.forEach((off) => off()); this.engine.motion = null; this.pilot?.dispose(); }
}
