// Flies a hands-off dive along the route the scout picks, one point after another. Only the picture's
// drift is ever steered, and always gradually, so changing course never shows as a jolt.
import { scaled, toDouble } from './view.js';

const STRIDE = 4;                        // octaves between choices
const REACH = 0.36;                      // how far from the middle the next point may be, as part of the visible half
const SURE = 8;                          // octaves past its start for which a plan is known to be full of detail
const LEAD = 0.7;                        // octaves; a plan this late would need too sharp a turn

export class Pilot {
    /** `frame()` gives the visible part of the canvas: {x, y} of its middle and {w, h}, half its size. */
    constructor(engine, frame) {
        this.engine = engine;
        this.frame = frame;
        this.id = 0;
        this.worker = new Worker(new URL('./scout.worker.js', import.meta.url), { type: 'module' });
        this.worker.onmessage = ({ data }) => this.receive(data);
        this.begin();
    }

    /** Forget the route and everything seen on it. */
    begin() {
        this.scene = null;
        this.course = null;              // the point being flown to: {x, y, P, zoom}
        this.before = null;              // the one until lately, and how far the turn has come
        this.turned = 1;
        this.next = null;                // the one after it
        this.asked = null;
        this.drift = [0, 0];             // how the picture moves at the middle, in pixels per second
        this.speed = 0;
        this.lost = false;               // whether the scout found nothing within reach
        this.triedAt = Infinity;         // the zoom at which it was last asked
        this.wish = 0;                   // when someone last pointed somewhere, until the scout has been told
    }

    /** Turn towards this spot on screen (pixels from the centre, y down), and to whatever is near it. */
    steer(at) {
        if (!this.scene) return;
        // good for a few octaves on its own, until the scout has found the best point around it
        this.turn({ ...this.point(at), zoom: this.engine.view.zoom + 3 - STRIDE - SURE });
        this.next = this.asked = null;   // whatever was being planned is for somewhere else
        this.wish = performance.now();
        this.engine.wake();
    }

    turn(course) {
        // from wherever a turn already under way has got to
        this.before = this.at ? this.point(this.at) : this.point([this.frame().x, this.frame().y]);
        this.turned = 0;
        this.course = course;
    }

    point([x, y]) {
        const { view } = this.engine;
        return { x: view.x + scaled(x, -view.density, view.P), y: view.y - scaled(y, -view.density, view.P), P: view.P };
    }

    receive({ id, plan }) {
        const { asked } = this;
        if (!asked || id !== asked.id) return;
        this.asked = null;
        this.took = (performance.now() - asked.since) / 1000;
        this.lost = !plan;
        if (plan) this.next = plan;
        this.engine.wake();
    }

    /** Where a point is on screen, in pixels from the centre, y down. */
    locate({ x, y, P }) {
        const { view } = this.engine, Q = Math.max(P, view.P), up = (v, from) => v << BigInt(Q - from);
        return [toDouble(up(x, P) - up(view.x, view.P), Q, view.density), -toDouble(up(y, P) - up(view.y, view.P), Q, view.density)];
    }

    ask(frame, rate) {
        const { engine, course, scene, wish } = this, { view } = engine, half = view.height / 2, first = !course;
        // far enough ahead for the answer to be back in time
        const soon = view.zoom + rate * Math.min(4, 1.4 * (this.took ?? 0.6)), zoom = first ? view.zoom : wish ? soon : Math.max(course.zoom + STRIDE, soon);
        // with no course to keep to, or only a rough idea of one, look further around
        const from = course || this.point([frame.x, frame.y]), reach = first || wish ? 0.8 : REACH;
        this.asked = { id: ++this.id, since: performance.now() };
        this.triedAt = view.zoom;
        this.wish = 0;
        this.worker.postMessage({
            id: this.id, x: from.x, y: from.y, P: from.P, zoom, stride: STRIDE, quick: first || wish > 0,
            reach: [(reach * frame.w) / half, (reach * frame.h) / half], extent: Math.sqrt(frame.w * frame.h) / half,
            ...(this.briefed ? {} : { begin: { program: scene.program, radius: scene.radius } }),
        });
        this.briefed = true;
    }

    navigate(frame, rate) {
        const { engine } = this, { zoom } = engine.view;
        if (this.scene !== engine.scene) { this.begin(); this.scene = engine.scene; this.briefed = false; }
        if (this.next && zoom >= this.next.zoom - 0.02) {
            if (zoom - this.next.zoom < LEAD || !this.course) this.turn(this.next);
            this.next = null;
        }
        // someone pointing has to hold still for a moment before it's worth planning for
        const still = this.wish && performance.now() - this.wish > 120;
        if (!this.asked && (still || (!this.wish && !this.next && (!this.lost || Math.abs(zoom - this.triedAt) > 0.5)))) this.ask(frame, rate);
    }

    /** Moves the view for one frame of a dive at `rate` octaves per second. Returns the octaves zoomed. */
    step(dt, rate) {
        const { engine } = this, { view } = engine, seconds = dt / 1000, frame = this.frame();
        // a formula that is still changing can't be scouted
        if (engine.scene && !engine.scene.live && !engine.next) this.navigate(frame, rate);
        else if (this.scene) this.begin();
        const sure = this.course ? this.course.zoom + STRIDE + SURE - view.zoom : 0;
        if (this.lost && sure < 0.5) this.course = null;
        // with nothing in reach, back out until there is; until the first plan is in, go a little way at most
        const waited = view.zoom - Math.min(this.triedAt, view.zoom);
        const want = this.course ? rate * Math.max(0, Math.min(1, sure / 2)) : !this.lost ? 0.6 * rate * Math.max(0, 1 - waited / 0.6) : view.zoom > -4 ? -1.5 : 0;
        this.speed += (want - this.speed) * (1 - Math.exp(-dt / 350));

        const grow = this.speed * Math.LN2, lag = Math.min(0.25, 0.4 / Math.max(1, Math.abs(grow)));
        // Seen from the middle, a point ahead moves away as fast as the zoom grows it, plus the drift.
        // This much pull brings it in as quickly as can be without swinging past.
        this.turned = Math.min(1, this.turned + seconds * Math.max(0.5, rate));
        const t = this.turned * this.turned * (3 - 2 * this.turned);
        const aim = () => {
            const to = this.locate(this.course);
            return t < 1 ? this.locate(this.before).map((v, i) => v + (to[i] - v) * t) : to;
        };
        const at = this.course ? aim() : [frame.x, frame.y], pull = ((1 / lag - grow) ** 2 * lag) / 4, ease = 1 - Math.exp(-seconds / lag);
        const off = [at[0] - frame.x, at[1] - frame.y];
        this.drift = this.drift.map((v, i) => v + (-(grow + pull) * off[i] - v) * ease);
        view.zoomAt(frame.x, frame.y, this.speed * seconds);
        view.pan(this.drift[0] * seconds, this.drift[1] * seconds);
        this.at = this.course ? aim() : at;
        return this.speed * seconds;
    }

    dispose() { this.worker.terminate(); }
}
