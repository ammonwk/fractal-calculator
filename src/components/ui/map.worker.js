// Escape counts for the little map that Julia sets are picked from. A phone's graphics chip is busy enough.
import { fromNumber } from '../../engine/bigfixed.js';
import { Field } from '../../engine/field.js';

self.onmessage = ({ data: { program, radius, width, height, centre, half } }) => {
    const P = 128, field = new Field({ program, P, cx: fromNumber(centre[0], P), cy: fromNumber(centre[1], P), maxIter: 160, radius, resolution: 24, log2dc: 2 }, 0);
    const counts = new Float32Array(width * height), step = (2 * half[0]) / width;
    for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) counts[j * width + i] = field.count((i + 0.5 - width / 2) * step, (height / 2 - j - 0.5) * step);
    self.postMessage({ counts }, [counts.buffer]);
};
