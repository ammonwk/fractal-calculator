// Draws formulas whose values are changing: the whole view every frame, at whatever resolution keeps
// up. The picture also serves as the backdrop that a new formula dissolves in over.
import { Program, drawInto, drawQuad, framebuffer, texture } from './gl.js';
import { answers } from './probes.js';
import { iterationLimit } from './scene.js';
import { QUAD_VERTEX, measureShader } from './shaders.js';
import { offset } from './view.js';

const MOST_PIXELS = { phone: 1.4e6, other: 4e6 };
const COARSEST = 0.25; // samples along a pixel's edge
const LONGEST_RUN = { phone: 10000, other: 60000 }; // units one sample may take, see RUN in refiner.js
const USUAL_ITERATIONS = 800; // what a unit of live work is about: a thousand pixels with this limit

export class LivePicture {
    constructor({ gl, view, pace, programs, references, detail, small }) {
        Object.assign(this, { gl, view, pace, programs, references, detail });
        const device = small ? 'phone' : 'other';
        this.mostPixels = MOST_PIXELS[device];
        this.longestRun = LONGEST_RUN[device];
        this.measure = new Program(gl, QUAD_VERTEX, measureShader(true));
        /**
         * What was drawn last and where to: textures of w x h, of which `used` are filled, showing `view`
         * at `density`. It has `counts` only once something has been drawn here rather than copied.
         */
        this.picture = null;
        this.curious = 0; // frames for which somebody will still want to know where there's detail
        this.asked = null; // patches of the picture being asked about, for that
        this.answered = null; // and the last that were
    }

    // ---- its memory, a fair part of all there is on a phone ----

    room() {
        if (this.picture) return this.picture;
        const { gl, view } = this;
        const fit = Math.min(1, Math.sqrt(this.mostPixels / (view.width * view.height)));
        const w = Math.ceil(view.width * fit);
        const h = Math.ceil(view.height * fit);
        const color = texture(gl, 'rgb10', w, h, { layers: 1, linear: true });
        this.picture = {
            w,
            h,
            fit,
            scale: Math.min(fit, 0.75),
            color,
            fbo: framebuffer(gl, [{ tex: color, layer: 0 }]),
            counts: null,
            view: null,
        };
        return this.picture;
    }

    roomForCounts() {
        const { gl } = this;
        const picture = this.room();
        if (!picture.counts) {
            const { w, h } = picture;
            const raw = texture(gl, 'rg32ui', w, h);
            const values = texture(gl, 'rg32ui', w, h, { layers: 1 });
            picture.counts = {
                raw,
                rawFbo: framebuffer(gl, [{ tex: raw }]),
                values,
                valuesFbo: framebuffer(gl, [{ tex: values, layer: 0 }]),
            };
        }
        return picture;
    }

    /** Whether what was drawn last is this scene. */
    shows(scene) {
        return this.picture?.scene === scene;
    }

    drop() {
        if (!this.picture) return;
        const { color, fbo, counts } = this.picture;
        for (const t of [color, counts?.raw, counts?.values]) if (t) this.gl.deleteTexture(t.tex);
        for (const f of [fbo, counts?.rawFbo, counts?.valuesFbo]) if (f) this.gl.deleteFramebuffer(f);
        this.picture = null;
    }

    // ---- drawing ----

    /** Draws the scene as it is now. Returns whether it should be drawn again. */
    draw(scene) {
        const { gl, view, pace, programs } = this;
        const picture = this.roomForCounts();
        const { counts, fit } = picture;
        if (picture.scene === scene && picture.key === view.key && !pace.queries.length) return false;
        if (pace.swamped) return true;

        // Resolution follows how long the last frames took. Where even a coarse picture takes too long, it
        // makes do with fewer iterations too, as this can't be spread over several frames.
        const most = Math.min(iterationLimit(scene, view.zoom), Math.floor(this.longestRun / scene.program.weight));
        const costOf = (pixels, iterations) => ((pixels / 1000) * iterations) / USUAL_ITERATIONS;
        const want = Math.sqrt(Math.min(1, pace.liveBudget(scene) / costOf(view.width * view.height, most)));
        const limit = Math.max(100, most * Math.min(1, (want / COARSEST) ** 2)) | 0;
        // gradually, unless it would take several times what there is to spend
        picture.scale +=
            (Math.max(COARSEST, Math.min(fit, want)) - picture.scale) * (want < picture.scale / 2 ? 1 : 0.15);
        // in steps, so the picture doesn't breathe
        const scale = picture.scale > 0.94 * fit ? fit : Math.min(fit, Math.ceil(picture.scale * 8) / 8);
        const w = Math.min(picture.w, Math.max(2, Math.round(view.width * scale)));
        const h = Math.min(picture.h, Math.max(2, Math.round(view.height * scale)));
        const density = view.density + Math.log2(scale);

        const kind = programs.kindAt(Math.ceil(density), scene);
        const program = programs.get(scene, kind);
        const ref = kind === 'delta' ? this.references.ensure(scene, limit) : null;
        if (!program.ready() || (kind === 'delta' && !ref)) return true;

        const u_rect = [-1, -1, (2 * w) / picture.w, (2 * h) / picture.h];
        pace.spend('live', scene, costOf(w * h, limit), program, () => {
            drawInto(gl, counts.rawFbo, picture.w, picture.h);
            program.use({
                ...programs.uniforms(program, scene, ref),
                ...this.place(density, w, h, ref),
                u_slot: [0, 0],
                u_steps: limit,
                u_maxIter: limit,
                u_pass: 0,
                u_rect,
            });
            drawQuad(gl);
            drawInto(gl, counts.valuesFbo, picture.w, picture.h);
            this.measure.use({ u_raw: counts.raw, u_from: [0, 0], u_to: [0, 0], u_size: [w, h], u_rect });
            drawQuad(gl);
        });
        Object.assign(picture, {
            scene,
            key: view.key,
            view: view.copy(),
            density,
            used: [w, h],
            shadedAs: null,
            copied: false,
        });
        if (this.curious > 0 && this.curious-- % 6 === 0) this.askDetail();
        return true;
    }

    /** Where w x h samples centred on the view are, in the units the program wants. */
    place(density, w, h, ref) {
        const corner = ([x, y], dx) => [x - (w / 2 - 0.5) * dx, y - (h / 2 - 0.5) * dx];
        if (!ref) {
            const dx = 2 ** -density;
            return { u_org: corner(this.view.toDoubles(), dx), u_dx: dx };
        }
        const scale = -Math.floor(density); // units of 2^scale, in which numbers are of ordinary size
        const dx = 2 ** (-density - scale);
        return { u_org: corner(offset(ref, this.view, -scale), dx), u_dx: dx, u_scale: scale, u_top: ref.top };
    }

    // ---- where its detail is ----

    // There are no tiles here to know, so patches of the picture are asked about directly.
    askDetail() {
        if (this.asked || !this.detail.ready()) return;
        const { counts, used, view, density } = this.picture;
        const [w, h] = used;
        const size = Math.min(128, Math.max(16, Math.ceil(h / 14)));
        const columns = Math.floor((w - 1) / size);
        const rows = Math.floor((h - 1) / size);
        const corners = Array.from({ length: columns * rows }, (_, k) => [
            (k % columns) * size,
            Math.floor(k / columns) * size,
            0,
        ]);
        this.asked = { queries: this.detail.ask(counts.values, size, corners), size, columns, used, view, density };
    }

    collect() {
        const rough = this.asked && answers(this.gl, this.asked.queries);
        if (!rough) return;
        this.answered = { ...this.asked, rough };
        this.asked = null;
    }

    /** See Engine.detailMap. */
    detailMap() {
        if (!this.curious) this.answered = null; // too long ago
        this.curious = 30;
        if (!this.answered) return null;
        const { rough, size, columns, used, view, density } = this.answered;
        const k = 2 ** (this.view.density - density);
        const [dx, dy] = offset(this.view, view, this.view.density);
        return new Map(
            rough.map((r, n) => {
                const i = n % columns;
                const j = Math.floor(n / columns);
                const x = ((i + 0.5) * size - used[0] / 2) * k + dx;
                const y = ((j + 0.5) * size - used[1] / 2) * k + dy;
                return [(i + 1) * 65536 + j + 1, { x, y: -y, rough: r }];
            }),
        );
    }
}
