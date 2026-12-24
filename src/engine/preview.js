// Thumbnails of saved fractals. One hidden engine draws them one at a time.
import { formulaSettings, savedView } from '../fractal.js';
import { Engine } from './engine.js';

let engine = null, queue = Promise.resolve();

export function renderPreview(fractal, size) {
    const job = queue.then(() => draw(fractal, size));
    queue = job.catch(() => {});
    return job;
}

function draw(fractal, size) {
    if (!engine) {
        const canvas = document.createElement('canvas');
        engine = new Engine(canvas, { size: [size, size] });
    }
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(reject, new Error('Timed out')), 15000);
        const finish = (settle, value) => { clearTimeout(timer); engine.onIdle = null; engine.onError = () => {}; settle(value); };
        const settings = formulaSettings(fractal), view = savedView(fractal);
        engine.onError = (error) => finish(reject, error);
        engine.setScheme(fractal.colorScheme || 'Rainbow');
        engine.setView(view.x, view.y, view.zoom);
        engine.setFormula(settings);
        engine.onIdle = () => { engine.compose(performance.now(), engine.scene, engine.L); finish(resolve, engine.canvas.toDataURL('image/jpeg', 0.9)); };
    });
}
