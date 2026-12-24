// What a fractal is while it's being edited, and how it is saved. This is the only place that knows the
// saved format, including what it looked like in earlier versions of the site.
import { compileFormula } from './engine/formula.js';
import { jet } from './engine/jets.js';
import { parse } from './formula/latex.js';
import { recoverLatex } from './formula/recover.js';

/** Where everything starts. It has no view of its own: it's shown whole, on whatever screen there is. */
export const DEFAULT_FRACTAL = {
    input: 'z^2+c+az-\\frac{a}{2}',
    iterations: 800,
    cutoff: 100,
    colorScheme: 'Rainbow',
    variables: {
        a: {
            value: 0.185,
            min: 0,
            max: 1.5,
            step: -0.0028,
            isPlaying: true,
            playMode: 'bounce',
            speed: 60,
            isExpanded: false,
        },
    },
    inJuliaSetMode: false,
    juliaParam: { x: 0, y: 0 },
};

// ---- formulas ----

const CACHED = 50;
const trees = new Map();

function treeOf(latex) {
    let tree = trees.get(latex);
    if (!tree) {
        tree = parse(latex);
        if (trees.size >= CACHED) trees.clear();
        trees.set(latex, tree);
    }
    return tree;
}

/** Reads a formula into {ast, params, legacyTan}, as the engine takes it. Throws an EquationError for the person typing it. */
export function readFormula(latex, variables = {}, legacyTan = false) {
    const ast = treeOf(latex);
    const params = Object.fromEntries(
        Object.entries(variables).map(([name, v]) => [name, Number.parseFloat(v.value) || 0]),
    );
    compileFormula(ast, params, { legacyTan }); // for its complaints
    return { ast, params, legacyTan };
}

/** What else the engine wants to know. */
export function engineSettings({ iterations, cutoff, julia, c }, reading) {
    return { ...reading, julia, c: [c.x, c.y], iterations, cutoff };
}

/**
 * Where playing variables had best come to rest for a dive, as {name: value}. Tiny copies of the set,
 * which make for the richest dives by far, only form when orbits start where the formula folds the
 * plane (f'(0) = 0). If a playing variable passes through 0 and that would do it, 0 is the place.
 */
export function restForDive(latex, variables) {
    const folds = (vars) => {
        try {
            const { ast, params } = readFormula(latex, vars);
            return Math.hypot(...jet(compileFormula(ast, params), [0, 0], [0.31, 0.17]).z) < 1e-9;
        } catch {
            return false;
        }
    };
    if (folds(variables)) return {};
    const found = Object.entries(variables).find(([name, v]) => {
        const passesZero = v.isPlaying && Number(v.min) <= 0 && Number(v.max) >= 0;
        return passesZero && folds({ ...variables, [name]: { ...v, value: 0 } });
    });
    return found ? { [found[0]]: 0 } : {};
}

// ---- saving and opening ----

/** Whether a fractal was saved in the days when tan was computed wrongly (see compileFormula). */
const hasLegacyTan = ({ legacyTan, equation }) => legacyTan ?? /= \(temp_\d+\) \/ \(temp_\d+\);/.test(equation || '');

/** A saved fractal's formula: what was typed, or if that can't be read, what its shader code says. */
function savedFormula({ input, variables, equation }) {
    try {
        readFormula(input, variables);
        return input;
    } catch {
        try {
            return recoverLatex(equation);
        } catch {
            return input ?? '';
        }
    }
}

/** A saved fractal, ready to edit. */
export function openFractal(saved) {
    const input = savedFormula(saved);
    return {
        input,
        legacyInput: hasLegacyTan(saved) ? input : null, // the formula that still needs the wrong tan
        variables: saved.variables || {},
        iterations: Number(saved.iterations) || 500,
        cutoff: Number(saved.cutoff) || 100,
        colorScheme: saved.colorScheme || 'Rainbow',
        relief: saved.relief ?? 0.6,
        julia: !!saved.inJuliaSetMode,
        c: { x: Number(saved.juliaParam?.x) || 0, y: Number(saved.juliaParam?.y) || 0 },
    };
}

/**
 * Where a saved fractal was looked at from, as {x, y, zoom, framed}, or null to show it whole. It's
 * about the middle of what was in plain sight if `framed`, and of the window otherwise.
 */
export function savedView({ view, zoom, offset, framed = false }) {
    if (view) return { ...view, framed }; // exact, as decimal strings
    if (!zoom) return null;
    return {
        x: -(Number(offset?.x) || 0),
        y: -(Number(offset?.y) || 0),
        zoom: Number(zoom) > 0 ? Math.log2(zoom) : 0,
        framed,
    };
}

/** The other way around. `view` is a View centred on the middle of what's in plain sight. */
export function saveState({ input, variables, legacyInput, iterations, cutoff, colorScheme, relief, julia, c }, view) {
    const [x, y] = view.toDoubles();
    return {
        input,
        variables,
        legacyTan: input === legacyInput,
        iterations,
        cutoff,
        colorScheme,
        relief,
        inJuliaSetMode: julia,
        juliaParam: c,
        view: { ...view.toStrings(), zoom: view.zoom },
        framed: true,
        // readable by versions of the site from before deep zoom
        zoom: 2 ** Math.min(100, view.zoom),
        offset: { x: -x, y: -y },
    };
}
