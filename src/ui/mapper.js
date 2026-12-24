// Draws the little map that Julia sets are picked from, in a worker: a phone's graphics chip is busy enough.
import { compileFormula } from '../engine/formula.js';

export const WIDTH = 272; // samples
export const HEIGHT = 168;
export const CENTRE = [-0.45, 0];
export const HALF = [2.1, (2.1 * HEIGHT) / WIDTH]; // half the size of what it shows
const BREATHER = 150; // ms between maps, so that a playing variable doesn't keep a core busy

const INSIDE = [6, 6, 6];
const DEEP = [14, 21, 36];
const LIT = [122, 170, 255];
const WHITE = [236, 243, 255];
const mix = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t);

/** Dark far out, bright along the edge, black inside. */
function colourOf(count) {
    if (count === Infinity) return INSIDE;
    const t = Math.min(1, Math.log2(1 + Math.max(0, count)) / 5.2) ** 2.2;
    return t < 0.7 ? mix(DEEP, LIT, t / 0.7) : mix(LIT, WHITE, (t - 0.7) / 0.3);
}

export class Mapper {
    /** `show` is called with an ImageData whenever there's a new map. */
    constructor(show) {
        this.show = show;
        this.wanted = null; // the latest formula asked for, if it hasn't been started
        this.working = false;
        this.worker = new Worker(new URL('./map.worker.js', import.meta.url), { type: 'module' });
        this.worker.onmessage = ({ data }) => this.receive(data);
    }

    draw(reading) {
        this.wanted = reading;
        this.next();
    }

    next() {
        if (this.working || !this.wanted) return;
        const { ast, params, legacyTan } = this.wanted;
        this.wanted = null;
        this.working = true;
        const program = compileFormula(ast, params, { legacyTan });
        this.worker.postMessage({ program, radius: 100, width: WIDTH, height: HEIGHT, centre: CENTRE, half: HALF });
    }

    receive(counts) {
        const image = new ImageData(WIDTH, HEIGHT);
        counts.forEach((count, i) => image.data.set([...colourOf(count), 255], 4 * i));
        this.show(image);
        setTimeout(() => {
            this.working = false;
            this.next();
        }, BREATHER);
    }

    dispose() {
        this.worker.terminate();
    }
}
