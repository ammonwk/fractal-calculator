// Where somebody was when the picture was cut off, so that opening the page again brings them back.
const KEY = 'juliascope.interrupted';
const FRESH = 24 * 3600 * 1000; // ms
const TOO_SOON = 60000; // ms

const here = () => window.location.pathname;

function read() {
    try {
        const kept = JSON.parse(localStorage.getItem(KEY));
        return kept && kept.path === here() && Date.now() - kept.at < FRESH ? kept.saved : null;
    } catch {
        return null;
    }
}

/** The saved fractal to go on with, if this address was interrupted, or null. */
export const interrupted = read();

/** Keeps a fractal, as saved, for next time. */
export function keepPlace(saved) {
    // if going on from there cuts it off again right away, there had better be another start
    if (interrupted && performance.now() < TOO_SOON) return;
    try {
        localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), path: here(), saved }));
    } catch {
        /* private browsing */
    }
}

export function forgetPlace() {
    try {
        localStorage.removeItem(KEY);
    } catch {
        /* private browsing */
    }
}
