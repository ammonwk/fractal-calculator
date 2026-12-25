// Small WebGL2 helpers.

export function getContext(canvas) {
    const gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not supported in your browser.');
    return gl;
}

/** A single pixel to draw and read back, which makes the page wait until the GPU has done all it was asked to before. */
export class Pixel {
    constructor(gl) {
        this.gl = gl;
        this.target = gl.createRenderbuffer();
        this.fbo = gl.createFramebuffer();
        this.value = new Uint8Array(4);
        gl.bindRenderbuffer(gl.RENDERBUFFER, this.target);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, 1, 1);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.target);
    }

    /** Returns whether it came out as it was drawn. */
    check() {
        const { gl, value } = this;
        value.fill(0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.clearColor(1, 0, 1, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, value);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return value.join() === '255,0,255,255';
    }

    dispose() {
        this.gl.deleteFramebuffer(this.fbo);
        this.gl.deleteRenderbuffer(this.target);
    }
}

/**
 * Whether the GPU still does what it's told. One that has been cut off for good may go on taking orders
 * without a word, so the only way to tell is to have it draw something and look.
 */
export function responds(gl) {
    if (gl.isContextLost()) return false;
    const pixel = new Pixel(gl);
    const fine = pixel.check();
    pixel.dispose();
    return fine;
}

/** Whether a new canvas would get a GPU that responds. */
export function isBack() {
    const gl = document.createElement('canvas').getContext('webgl2');
    const fine = !!gl && responds(gl);
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return fine;
}

const FORMATS = {
    rgba32f: ['RGBA32F', 'RGBA', 'FLOAT', 4],
    rgba32ui: ['RGBA32UI', 'RGBA_INTEGER', 'UNSIGNED_INT', 4],
    rg32ui: ['RG32UI', 'RG_INTEGER', 'UNSIGNED_INT', 2],
    rgb10: ['RGB10_A2', 'RGBA', 'UNSIGNED_INT_2_10_10_10_REV', 4],
};

export function texture(gl, format, w, h, { layers = 0, linear = false } = {}) {
    const [internal] = FORMATS[format];
    const target = layers ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D;
    const tex = gl.createTexture();
    gl.bindTexture(target, tex);
    if (layers) gl.texStorage3D(target, 1, gl[internal], w, h, layers);
    else gl.texStorage2D(target, 1, gl[internal], w, h);
    const filter = linear ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return { tex, target, w, h, layers };
}

/** A long 1D array of vec4s stored 2048 wide. */
export function dataTexture(gl, data) {
    const W = 2048;
    const n = data.length / 4;
    const rows = Math.max(1, Math.ceil(n / W));
    const t = texture(gl, 'rgba32f', W, rows);
    const full = Math.floor(n / W);
    if (full) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, full, gl.RGBA, gl.FLOAT, data, 0);
    if (n > full * W) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, full, n - full * W, 1, gl.RGBA, gl.FLOAT, data, full * W * 4);
    }
    return t;
}

export function framebuffer(gl, attachments) {
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    attachments.forEach(({ tex, layer }, i) => {
        if (layer === undefined) {
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, tex.tex, 0);
        } else {
            gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, tex.tex, 0, layer);
        }
    });
    gl.drawBuffers(attachments.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    return fbo;
}

/** Gets ready to draw quads into a framebuffer, whose vertex shaders work out for themselves where they go. */
export function drawInto(gl, fbo, w, h) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
}

export const drawQuad = (gl) => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

/** Compiles without blocking where the browser can; `ready()` says when it may be used. */
export class Program {
    constructor(gl, vertex, fragment) {
        this.gl = gl;
        this.parallel = gl.getExtension('KHR_parallel_shader_compile');
        const shader = (type, src) => {
            const s = gl.createShader(type);
            gl.shaderSource(s, src);
            gl.compileShader(s);
            return s;
        };
        this.v = shader(gl.VERTEX_SHADER, vertex);
        this.f = shader(gl.FRAGMENT_SHADER, fragment);
        this.program = gl.createProgram();
        gl.attachShader(this.program, this.v);
        gl.attachShader(this.program, this.f);
        gl.linkProgram(this.program);
        this.uniforms = null;
    }

    ready() {
        if (this.uniforms) return true;
        const { gl, program } = this;
        if (this.parallel && !gl.getProgramParameter(program, this.parallel.COMPLETION_STATUS_KHR)) return false;
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            if (gl.isContextLost()) return false;
            throw new Error(
                `Shader failed: ${gl.getShaderInfoLog(this.f) || gl.getShaderInfoLog(this.v) || gl.getProgramInfoLog(program)}`,
            );
        }
        this.uniforms = {};
        const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
        let unit = 0;
        gl.useProgram(program);
        for (let i = 0; i < count; i++) {
            const { name, type } = gl.getActiveUniform(program, i);
            const loc = gl.getUniformLocation(program, name);
            const sampler = [
                gl.SAMPLER_2D,
                gl.SAMPLER_2D_ARRAY,
                gl.UNSIGNED_INT_SAMPLER_2D,
                gl.UNSIGNED_INT_SAMPLER_2D_ARRAY,
            ].includes(type);
            if (sampler) gl.uniform1i(loc, unit);
            this.uniforms[name.replace('[0]', '')] = { loc, type, unit: sampler ? unit++ : -1 };
        }
        gl.deleteShader(this.v);
        gl.deleteShader(this.f);
        return true;
    }

    use(values) {
        this.ready();
        this.gl.useProgram(this.program);
        if (values) this.set(values);
        return this;
    }

    set(values) {
        const { gl } = this;
        for (const name in values) {
            const u = this.uniforms[name];
            const v = values[name];
            if (!u) continue;
            if (u.unit >= 0) {
                gl.activeTexture(gl.TEXTURE0 + u.unit);
                gl.bindTexture(v.target, v.tex);
                continue;
            }
            switch (u.type) {
                case gl.FLOAT:
                    gl.uniform1f(u.loc, v);
                    break;
                case gl.INT:
                    if (typeof v === 'object') gl.uniform1iv(u.loc, v);
                    else gl.uniform1i(u.loc, v);
                    break;
                case gl.BOOL:
                    gl.uniform1i(u.loc, v ? 1 : 0);
                    break;
                case gl.FLOAT_VEC2:
                    gl.uniform2fv(u.loc, v);
                    break;
                case gl.FLOAT_VEC3:
                    gl.uniform3fv(u.loc, v);
                    break;
                case gl.FLOAT_VEC4:
                    gl.uniform4fv(u.loc, v);
                    break;
                case gl.INT_VEC2:
                case gl.BOOL_VEC2:
                    gl.uniform2iv(u.loc, v);
                    break;
                case gl.INT_VEC3:
                    gl.uniform3iv(u.loc, v);
                    break;
                case gl.INT_VEC4:
                    gl.uniform4iv(u.loc, v);
                    break;
                default:
                    throw new Error(`uniform ${name} has an unhandled type`);
            }
        }
        return this;
    }

    dispose() {
        this.gl.deleteProgram(this.program);
    }
}
