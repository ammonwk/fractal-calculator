// Computes reference orbits off the main thread. Only the newest request matters: a new one
// interrupts whatever is running.
import { OrbitBuilder } from './orbit.js';

let builder = null, id = 0;
const channel = new MessageChannel();

channel.port1.onmessage = () => {
    if (!builder) return;
    try {
        if (!builder.run(24)) {
            self.postMessage({ id, progress: builder.length });
            channel.port2.postMessage(0);
            return;
        }
        const result = builder.finish();
        const buffers = [result.orbit, result.rare, result.bla.coef, result.bla.square, result.bla.meta, ...(result.ab ? [result.ab] : [])].map((a) => a.buffer);
        self.postMessage({ id, result }, buffers);
    } catch (error) {
        self.postMessage({ id, error: String(error?.message || error) });
    }
    builder = null;
};

self.onmessage = ({ data }) => {
    if (data.cancel) { builder = null; return; }
    const idle = !builder;
    ({ id } = data);
    try { builder = new OrbitBuilder(data.job); } catch (error) { builder = null; self.postMessage({ id, error: String(error?.message || error) }); return; }
    if (idle) channel.port2.postMessage(0);
};
