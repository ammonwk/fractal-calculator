// Counts what people do here, so that it can be told whether there are any: most requests a site gets are
// from machines. Only that something was done is sent, once per page, not by whom.
import { sendUsage } from './api.js';

const VISITED = 'juliascope.visited'; // the days of the first and the latest visit
const SIGNS = ['pointerdown', 'wheel', 'keydown'];

const today = () => new Date().toISOString().slice(0, 10);
const done = new Set();

function isReturning() {
    try {
        const first = localStorage.getItem(VISITED);
        if (!first) localStorage.setItem(VISITED, today());
        return !!first && first !== today();
    } catch {
        return false; // private browsing
    }
}
const again = isReturning();

/** Somebody has opened the page, explored, typed, dived, shared or saved. */
export function did(what) {
    if (done.has(what)) return;
    done.add(what);
    sendUsage(what, again).catch(() => {}); // it's only a statistic
}

/** Counts the page as explored once somebody touches it. */
export function watchForPeople() {
    did('opened');
    const explore = (e) => {
        if (!e.isTrusted) return;
        did('explored');
        SIGNS.forEach((type) => window.removeEventListener(type, explore, { capture: true }));
    };
    SIGNS.forEach((type) => window.addEventListener(type, explore, { capture: true, passive: true }));
}
