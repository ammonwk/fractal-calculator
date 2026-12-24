// The shader programs that iterate a formula, compiled when first asked for and kept for a while.
import { deltaCode } from './codegen.js';
import { evalTrees } from './formula.js';
import { Program } from './gl.js';
import { QUAD_VERTEX, deltaShader, directShader } from './shaders.js';
import { toDouble } from './view.js';

const KEPT = 24;
const DIRECT_LIMIT = 17; // finest level (samples 2^-17 apart) that plain floats can draw

export class FormulaPrograms {
    constructor(gl, view) {
        this.gl = gl;
        this.view = view;
        this.compiled = new Map();
    }

    /** 'direct' where plain floats will do for samples 2^-L apart, 'delta' where it takes a reference orbit. */
    kindAt(L, scene) {
        const { nodes, root } = scene.program;
        const usesZ = nodes[root].dep & 1;
        const reach = Math.max(...this.view.toDoubles().map(Math.abs));
        return !usesZ || L + Math.max(0, Math.log2(reach)) <= DIRECT_LIMIT ? 'direct' : 'delta';
    }

    get(scene, kind) {
        const { program, live } = scene;
        const key = `${kind}|${live}|${program.julia}|${program.shape}`;
        let p = this.compiled.get(key);
        if (!p) {
            p = new Program(this.gl, QUAD_VERTEX, (kind === 'direct' ? directShader : deltaShader)(program, live));
            p.trees = kind === 'delta' ? deltaCode(program).trees : [];
            this.compiled.set(key, p);
            if (this.compiled.size > KEPT) {
                const [[oldest, old]] = this.compiled;
                old.dispose();
                this.compiled.delete(oldest);
            }
        }
        return p;
    }

    /** What a program needs to know about the scene, and about the reference it iterates against if it does. */
    uniforms(program, scene, ref) {
        const u = { ...scene.smooth };
        if (scene.constants.length) u.u_k = scene.constants;
        if (ref) {
            Object.assign(u, ref.uniforms);
            u.u_c = [toDouble(ref.x, ref.P, 0), toDouble(ref.y, ref.P, 0)];
            if (program.trees.length) {
                const values = evalTrees(scene.program, program.trees, u.u_c).flat();
                u.u_tree = new Float32Array(values.map((v) => (Number.isFinite(v) ? v : 0)));
            }
        }
        return u;
    }
}
