// Runs the scout off the main thread. Only the newest request matters: it interrupts whatever is
// being worked out.
import { Scout } from './scout.js';

const ENOUGH = 900; // ms after which a few good candidates will do
const channel = new MessageChannel();
let scout = null;
let search = null;
let id = 0;
let since = 0;

channel.port1.onmessage = () => {
    if (!search) return;
    let plan = null;
    try {
        const { done, value } = search.next(performance.now() - since > ENOUGH);
        if (!done) {
            channel.port2.postMessage(0);
            return;
        }
        if (value) plan = { x: value.x, y: value.y, P: value.P, zoom: value.zoom };
    } catch (error) {
        console.error('The scout failed:', error);
    }
    search = null;
    self.postMessage({ id, plan });
};

self.onmessage = ({ data: { begin, ...request } }) => {
    if (begin) scout = new Scout(begin.program, begin.radius);
    const idle = !search;
    ({ id } = request);
    since = performance.now();
    search = scout.search(request);
    if (idle) channel.port2.postMessage(0);
};
