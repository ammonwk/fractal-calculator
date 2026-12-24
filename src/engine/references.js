// Owns the reference orbit the deep-zoom shaders iterate against, and decides when a fresh one is
// worth computing. An old reference stays correct while a new one is on its way, so a swap is never
// visible.
import { dataTexture } from './gl.js';
import { toDouble } from './view.js';

export class References {
    constructor(gl, onUpdate) {
        this.gl = gl;
        this.onUpdate = onUpdate;
        this.current = null;
        this.pending = null;
        this.id = 0;
        this.worker = new Worker(new URL('./orbit.worker.js', import.meta.url), { type: 'module' });
        this.worker.onmessage = ({ data }) => this.receive(data);
    }

    /** Distance from the view centre to a reference, in device pixels. */
    static distance(ref, view) {
        const P = Math.max(ref.P, view.P), up = (v, from) => v << BigInt(P - from);
        return Math.hypot(
            toDouble(up(view.x, view.P) - up(ref.x, ref.P), P, view.density),
            toDouble(up(view.y, view.P) - up(ref.y, ref.P), P, view.density),
        );
    }

    /** Can `ref` draw this view correctly? */
    static covers(ref, scene, view) {
        return !!ref && ref.scene === scene && ref.P >= view.density + 56 && References.distance(ref, view) < 6000;
    }

    /** Would a new one be faster or more precise? */
    static fresh(ref, scene, view, maxIter) {
        return References.covers(ref, scene, view)
            && view.density < ref.density + 5 && view.density > ref.density - 0.8
            && References.distance(ref, view) < 0.6 * Math.max(view.width, view.height)
            && (ref.maxIter >= maxIter || ref.complete);
    }

    /** Returns a usable reference or null, asking for a better one when needed. */
    ensure(scene, view, maxIter) {
        if (!References.fresh(this.current, scene, view, maxIter)) {
            const p = this.pending;
            if (!p || (p.scene !== scene ? !p.scene.live || performance.now() - p.since > 400 : !References.covers(p, scene, view) || (p.maxIter < maxIter && !References.covers(this.current, scene, view)))) this.request(scene, view, maxIter);
        }
        return References.covers(this.current, scene, view) ? this.current : null;
    }

    request(scene, view, maxIter) {
        const v = view.copy();
        v.fit();
        const d = v.density, job = {
            program: scene.program, P: v.P, cx: v.x, cy: v.y, radius: scene.radius,
            maxIter: Math.min(4e6, Math.max(2048, 2 * maxIter)),
            resolution: Math.ceil(d) + 40,
            log2dc: Math.log2(Math.hypot(v.width, v.height) / 2) - d + 1.2,
        };
        this.pending = { id: ++this.id, scene, x: v.x, y: v.y, P: v.P, density: d, maxIter: job.maxIter, log2dc: job.log2dc, since: performance.now(), progress: 0 };
        this.worker.postMessage({ id: this.id, job });
    }

    receive({ id, result, progress, error }) {
        const p = this.pending;
        if (!p || id !== p.id) return;
        if (progress) { p.progress = progress; this.onUpdate(); return; }
        this.pending = null;
        if (error) { console.error('Reference orbit failed:', error); this.onUpdate(); return; }
        const { gl } = this, { bla } = result, own = result.parts[1] || result.parts[0];
        const path = (q) => [q.start, q.end, q.loop], offsets = new Int32Array(32);
        bla.offsets.forEach((o, i) => { offsets[i] = o; });
        const t = {
            u_orbit: dataTexture(gl, result.orbit), u_rare: dataTexture(gl, result.rare),
            u_coef: dataTexture(gl, bla.coef), u_square: dataTexture(gl, bla.square), u_meta: dataTexture(gl, bla.meta),
            ...(result.ab ? { u_ab: dataTexture(gl, result.ab) } : {}),
        };
        const next = {
            ...p, users: 1, textures: t, length: own.end - own.start, ms: performance.now() - p.since,
            complete: result.parts.every((q) => q.escaped || q.loop >= 0),
            top: bla.top,
            uniforms: { ...t, u_off: offsets, u_from0: path(result.parts[0]), u_fromZ: path(own), u_first: [...result.orbit.subarray(0, 4)], u_ended: [+result.parts[0].escaped, +own.escaped] },
        };
        if (this.current) this.release(this.current);
        this.current = next;
        this.onUpdate();
    }

    retain(ref) { ref.users++; return ref; }
    release(ref) { if (ref && --ref.users === 0) Object.values(ref.textures).forEach((t) => this.gl.deleteTexture(t.tex)); }

    dispose() { this.worker.terminate(); }
}
