// What a saved fractal is, and how to read one, including those saved before deep zoom existed.
import { compileFormula } from './engine/formula.js';
import { parse } from './components/EquationParser/parsing.jsx';
import { tokenize } from './components/EquationParser/tokenizing.jsx';

export const HOME_VIEW = { x: '-0.7', y: '0.12', zoom: Math.log2(0.9) };

export const DEFAULT_FRACTAL = {
    input: 'z^2+c+az-\\frac{a}{2}',
    iterations: 800,
    cutoff: 100,
    view: { x: '-0.7', y: '0.12', zoom: Math.log2(0.8) },
    colorScheme: 'Rainbow',
    variables: { a: { value: 0.185, min: 0, max: 3, step: -0.005, animationMode: 'none', isPlaying: true, playMode: 'bounce', speed: 60, isExpanded: true } },
    inJuliaSetMode: false,
    juliaParam: { x: 0, y: 0 },
};

/** The camera for a saved fractal: exact decimal strings, or the old number pair. */
export function savedView({ view, zoom, offset }) {
    if (view) return view;
    return { x: -(Number(offset?.x) || 0), y: -(Number(offset?.y) || 0), zoom: Math.log2(Number(zoom) > 0 ? Number(zoom) : 1) };
}

const parsed = new Map();

/** Reads a LaTeX formula. Throws an Error with a message meant for the person typing it. */
export function readFormula(latex, variables = {}) {
    const names = Object.keys(variables), key = `${names.join()}|${latex}`;
    let ast = parsed.get(key);
    if (!ast) {
        ast = parse(tokenize(latex, names));
        if (parsed.size > 50) parsed.clear();
        parsed.set(key, ast);
    }
    const params = Object.fromEntries(names.map((n) => [n, Number.parseFloat(variables[n].value) || 0]));
    compileFormula(ast, params);
    return { ast, params };
}

/** Engine settings for a saved fractal's formula. */
export function formulaSettings(fractal) {
    const { ast, params } = readFormula(fractal.input, fractal.variables || {});
    const { x = 0, y = 0 } = fractal.juliaParam || {};
    return { ast, params, julia: !!fractal.inJuliaSetMode, c: [Number(x), Number(y)], iterations: Number(fractal.iterations) || 500, cutoff: Number(fractal.cutoff) || 100 };
}
