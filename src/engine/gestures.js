// Turns mouse, touch, trackpad and keyboard into camera motion. Everything eases, and everything goes
// through the exact view, so there's no depth at which dragging gets coarse.
const WHEEL = 0.0032;            // octaves per pixel of wheel travel
const EASE = 75;                 // ms for a zoom to cover most of its remaining distance
const GLIDE = 320;               // ms for a flick to slow down
const MIN_ZOOM = -6;

export class Gestures {
    constructor(engine, element) {
        this.engine = engine;
        this.element = element;
        this.pointers = new Map();
        this.cursor = null;              // last position, device pixels from the centre, y down
        this.pending = 0;                // octaves still to zoom
        this.anchor = [0, 0];
        this.velocity = [0, 0];          // device pixels per ms
        this.drive = 0;                  // octaves per second of continuous zoom
        this.aim = null;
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

    stop() { this.pending = 0; this.velocity = [0, 0]; }

    /** Zoom continuously at `rate` octaves per second; 0 stops. */
    setDrive(rate) { this.drive = rate; if (!rate) this.aim = null; this.engine.wake(); }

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
        if (!before) return;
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
            const at = this.cursor || this.steer(dt);
            // if it ever strays into empty space, back out until there's something to aim for again
            const lost = !this.cursor && this.drive > 0 && (this.lost = this.aim.empty > 700 || (this.lost && this.aim.empty > 0));
            const part = ((lost ? -1.5 : this.drive * this.pace) * dt) / 1000;
            this.applyZoom(part, at);
            this.anchor = at;
            zoomed += part;
        }
        if (this.pointers.size === 0 && (this.velocity[0] || this.velocity[1])) {
            const decay = Math.exp(-dt / GLIDE), reach = GLIDE * (1 - decay);
            engine.view.pan(this.velocity[0] * reach, this.velocity[1] * reach);
            this.velocity = this.velocity.map((v) => v * decay);
            if (Math.hypot(...this.velocity) < 0.01) this.velocity = [0, 0];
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

    /**
     * With no cursor to follow, a continuous zoom picks its own way: towards the summits of the
     * iteration count, re-aiming as new detail comes into view. Zooming at a fixed point always ends
     * in flat colour; this never does.
     */
    steer(dt) {
        const { engine } = this, { view } = engine;
        const aim = this.aim ||= { at: [0, 0], goal: null, next: 0, empty: 0 };
        if (engine.found) { aim.goal = engine.found; engine.found = null; }
        aim.next -= dt;
        if (aim.next <= 0 && this.drive > 0) {
            engine.seek(aim.goal ? engine.carry(aim.goal) : [0, 0]);
            aim.next = 600 / Math.max(0.5, this.drive);
            aim.barren = engine.barren;
            if (aim.barren) aim.goal = null; else aim.empty = 0;
        }
        if (aim.barren) aim.empty += dt;
        const goal = this.drive > 0 && aim.goal ? engine.carry(aim.goal) : [0, 0];
        // glide the anchor onto the goal, and the goal towards the middle of the screen
        const turn = 1 - Math.exp(-dt / 260), centre = 1 - Math.exp((-dt / 900) * Math.max(0.4, Math.abs(this.drive)));
        aim.at = [aim.at[0] + (goal[0] - aim.at[0]) * turn, aim.at[1] + (goal[1] - aim.at[1]) * turn];
        const move = goal.map((v) => -v * centre);
        view.pan(move[0], move[1]);
        aim.at = [aim.at[0] + move[0], aim.at[1] + move[1]];
        return aim.at;
    }

    dispose() { this.listeners.forEach((off) => off()); this.engine.motion = null; }
}
