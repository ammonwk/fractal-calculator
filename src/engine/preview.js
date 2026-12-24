// Thumbnails of saved fractals. One hidden engine draws them, one at a time.
import { engineSettings, openFractal, readFormula, savedView } from '../fractal.js';
import { Engine } from './engine.js';

const PATIENCE = 15000; // ms
const HOME = { x: -0.7, y: 0, zoom: -0.4 };

let engine = null;
let queue = Promise.resolve();

/** Resolves to an image URL of a saved fractal, `size` pixels wide and high. */
export function renderPreview(saved, size) {
    const job = queue.then(() => draw(saved, size));
    queue = job.catch(() => {});
    return job;
}

function draw(saved, size) {
    engine ??= new Engine(document.createElement('canvas'), { size });
    const fractal = openFractal(saved);
    const { input, variables, legacyInput, colorScheme, relief } = fractal;
    const reading = readFormula(input, variables, input === legacyInput);
    const { x, y, zoom } = savedView(saved) || HOME;
    const finished = new Promise((resolve, reject) => {
        engine.onFinished = resolve;
        engine.onError = reject;
        setTimeout(reject, PATIENCE, new Error('Timed out'));
        engine.setScheme(colorScheme);
        engine.setRelief(relief);
        engine.setView(x, y, zoom);
        engine.setFormula(engineSettings(fractal, reading));
    });
    return finished.then(() => {
        engine.redraw();
        return engine.canvas.toDataURL('image/jpeg', 0.9);
    });
}
