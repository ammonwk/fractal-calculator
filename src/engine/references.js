// Owns the reference orbit the deep-zoom shaders iterate against, and decides when a fresh one is
// worth computing. An old reference stays correct while a new one is on its way, so a swap is never
// visible.
import { dataTexture } from './gl.js';
import { offset } from './view.js';

const REACH = 6000; // furthest a reference may be from the centre of the view, in pixels
const SPARE_BITS = 56; // precision it needs beyond that of a pixel
const MOST_ITERATIONS = 4e6;
const PATIENCE = 150; // ms that a Julia set gets to show what becomes of its inside
const HURRY = 400; // ms an orbit for a changing formula is waited for before it's overtaken by a newer one

export class References {
    constructor(gl, view, onUpdate) {
        this.gl = gl;
        this.view = view;
        this.onUpdate = onUpdate;
        this.current = null;
        this.pending = null;
        this.arrived = null; // the worker's latest answer, until the next frame
        this.id = 0;
        this.worker = new Worker(new URL('./orbit.worker.js', import.meta.url), { type: 'module' });
        this.worker.onmessage = ({ data }) => {
            this.arrived = data;
            this.onUpdate();
        };
    }

    /** Whether a reference, finished or not, is right for the view as it is now. */
    covers(ref, scene) {
        return ref?.scene === scene && ref.P >= this.view.density + SPARE_BITS && this.distance(ref) < REACH;
    }

    distance(ref) {
        return Math.hypot(...offset(this.view, ref, this.view.density));
    }

    /** The reference to draw this view with, or null while there is none. */
    usable(scene) {
        return this.covers(this.current, scene) ? this.current : null;
    }

    /** The same, asking for a better one when that's worth it. */
    ensure(scene, maxIter) {
        const usable = this.usable(scene);
        if (!(usable && this.isFresh(usable, maxIter)) && !this.isComing(scene, maxIter)) this.request(scene, maxIter);
        return usable;
    }

    /** Whether a new one wouldn't be any faster or more precise. */
    isFresh(ref, maxIter) {
        const { density, width, height } = this.view;
        return (
            density < ref.density + 5 &&
            density > ref.density - 0.8 &&
            this.distance(ref) < 0.6 * Math.max(width, height) &&
            (ref.maxIter >= maxIter || ref.complete)
        );
    }

    /** Whether a scene is about to get one, or has just got it. */
    serves(scene) {
        const { pending, current } = this;
        if (pending?.scene === scene) return performance.now() - pending.since < HURRY;
        return current?.scene === scene;
    }

    /** Whether the one being computed is worth waiting for. */
    isComing(scene, maxIter) {
        const { pending } = this;
        if (!pending) return false;
        if (pending.scene !== scene) return pending.scene.live && this.serves(pending.scene);
        return this.covers(pending, scene) && (pending.maxIter >= maxIter || !!this.usable(scene));
    }

    request(scene, maxIter) {
        const view = this.view.copy();
        view.fit();
        const { x, y, P, density, width, height } = view;
        const job = {
            program: scene.program,
            radius: scene.radius,
            P,
            cx: x,
            cy: y,
            maxIter: Math.min(MOST_ITERATIONS, Math.max(2048, 2 * maxIter)),
            resolution: Math.ceil(density) + 40,
            log2dc: Math.log2(Math.hypot(width, height) / 2) - density + 1.2,
            patience: PATIENCE,
        };
        this.pending = {
            id: ++this.id,
            scene,
            x,
            y,
            P,
            density,
            maxIter: job.maxIter,
            log2dc: job.log2dc,
            since: performance.now(),
        };
        this.worker.postMessage({ id: this.id, job });
    }

    /** Takes in what the worker has finished since the last frame. */
    collect() {
        const { pending, arrived } = this;
        this.arrived = null;
        if (!arrived || arrived.id !== pending?.id) return;
        const { result, error } = arrived;
        this.pending = null;
        if (error) {
            console.error('Reference orbit failed:', error);
        } else {
            this.release(this.current);
            this.current = { ...pending, ...this.upload(result) };
        }
    }

    /** Hands an orbit to the GPU, and says what shaders need to know about it. */
    upload({ orbit, rare, ab, bla, parts }) {
        const { gl } = this;
        const [fromZero, own = fromZero] = parts;
        const textures = {
            u_orbit: dataTexture(gl, orbit),
            u_rare: dataTexture(gl, rare),
            u_coef: dataTexture(gl, bla.coef),
            u_square: dataTexture(gl, bla.square),
            u_meta: dataTexture(gl, bla.meta),
        };
        if (ab) textures.u_ab = dataTexture(gl, ab);
        const path = ({ start, end, loop }) => [start, end, loop];
        const offsets = new Int32Array(32);
        offsets.set(bla.offsets);
        return {
            users: 1,
            textures,
            length: own.end - own.start,
            complete: parts.every((q) => q.escaped || q.loop >= 0),
            top: bla.top,
            settles: fromZero.settles, // how many iterations it takes until others can be told to share its fate
            uniforms: {
                ...textures,
                u_off: offsets,
                u_from0: path(fromZero),
                u_fromZ: path(own),
                u_first: [...orbit.subarray(0, 4)],
                u_ended: [+fromZero.escaped, +own.escaped],
                u_trap: [fromZero.trap, own.trap],
            },
        };
    }

    retain(ref) {
        ref.users++;
        return ref;
    }

    release(ref) {
        if (ref && --ref.users === 0) Object.values(ref.textures).forEach((t) => this.gl.deleteTexture(t.tex));
    }

    dispose() {
        this.worker.terminate();
    }
}
