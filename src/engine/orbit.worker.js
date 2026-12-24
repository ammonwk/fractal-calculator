// Computes reference orbits off the main thread. Only the newest request matters: a new one
// interrupts whatever is running.
import { OrbitBuilder } from './orbit.js';

const SLICE = 24; // ms to work between looks at the mailbox

const channel = new MessageChannel();
let builder = null;
let id = 0;

function finish(message, buffers = []) {
    builder = null;
    self.postMessage({ id, ...message }, buffers);
}

function fail(error) {
    finish({ error: String(error?.message || error) });
}

channel.port1.onmessage = () => {
    if (!builder) return;
    try {
        if (!builder.run(SLICE)) {
            channel.port2.postMessage(null);
            return;
        }
        const result = builder.finish();
        const { orbit, rare, ab, bla } = result;
        const arrays = [orbit, rare, bla.coef, bla.square, bla.meta];
        if (ab) arrays.push(ab);
        finish(
            { result },
            arrays.map((a) => a.buffer),
        );
    } catch (error) {
        fail(error);
    }
};

self.onmessage = ({ data }) => {
    const idle = !builder;
    id = data.id;
    try {
        builder = new OrbitBuilder(data.job);
        if (idle) channel.port2.postMessage(null);
    } catch (error) {
        fail(error);
    }
};
