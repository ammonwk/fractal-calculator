// Works out escape counts for the Mapper.
import { fromNumber } from '../engine/bigfixed.js';
import { Field } from '../engine/field.js';

const P = 128;
const ITERATIONS = 160;

self.onmessage = ({ data: { program, radius, width, height, centre, half } }) => {
    const [cx, cy] = centre.map((v) => fromNumber(v, P));
    const field = new Field({ program, radius, P, cx, cy, maxIter: ITERATIONS, resolution: 24, log2dc: 2 }, 0);
    const step = (2 * half[0]) / width;
    const counts = Float32Array.from({ length: width * height }, (_, n) => {
        const i = n % width;
        const j = Math.floor(n / width);
        return field.count((i + 0.5 - width / 2) * step, (height / 2 - j - 0.5) * step);
    });
    self.postMessage(counts, [counts.buffer]);
};
