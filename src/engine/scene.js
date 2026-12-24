// A formula as the renderer wants it: compiled, with everything that follows from its settings.
import { compileFormula } from './formula.js';

const finite = (v) => (Number.isFinite(v) ? v : 0);

/**
 * settings: {ast, params, julia, c: [x, y], iterations, cutoff, legacyTan}. A `live` scene is for a
 * formula whose values are changing right now.
 */
export function createScene({ ast, params, julia, c, iterations, cutoff, legacyTan }, live) {
    // integer exponents get exact repeated multiplication, but only once the value has settled
    const program = compileFormula(ast, params, { specialize: !live, julia: julia ? c : null, legacyTan });
    const degree = program.degree > 1.05 ? program.degree : 0;
    // Low powers grow so slowly that the smooth count shows its seams unless they get further out.
    const asked = Math.max(1.01, Math.min(cutoff || 100, 1e9));
    const radius = degree && degree < 1.95 && asked >= 50 ? Math.max(asked, 1e6) : asked;
    const lnR = Math.log(radius);
    return {
        program,
        radius,
        live,
        iterations: Math.max(1, iterations || 500),
        boost: 1, // how much more than that this region turned out to need
        typical: 0, // iterations an average sample here takes
        raised: null, // where the boost last went up, and how much was undecided then
        constants: new Float32Array(program.consts.flatMap((k) => k.value.map(finite))),
        smooth: { u_R2: radius * radius, u_lnR: lnR, u_logDegree: degree ? Math.log(degree) : 0 },
        // keeps colours where they have always been, whatever the radius
        shift:
            1 +
            Math.log2(Math.max(Math.log(asked), 0.05)) +
            (degree ? Math.log(lnR / Math.log(asked)) / Math.log(degree) : 0),
    };
}

/** The iteration limit at a zoom. It grows in steps, so that reaching it means the same for tiles made moments apart. */
export function iterationLimit(scene, zoom) {
    const depth = Math.max(0, zoom - 3);
    const growth = 2 ** (Math.ceil(2 * Math.log2(1 + depth / 8)) / 2);
    return Math.min(5e7, Math.round(scene.iterations * growth * scene.boost));
}
