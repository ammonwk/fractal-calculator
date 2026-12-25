// Tells the server when something has gone wrong, so that it can be found out why. Reports hold what
// the device is, what was being drawn and the diary; nothing about who it belongs to.
import { sendReport } from '../api.js';
import { diary, note } from './diary.js';

const MOST = 8; // reports of trouble from one page
const FLIGHTS = 2; // and of dives
const WELL = 60; // s of looking at pictures without any trouble that are worth a report too, to compare with
const BEAT = 5000; // ms
const OPEN = 'juliascope.open'; // where a page leaves word that it's still there

let sent = 0;
let flights = 0;
let drawing = () => undefined; // what is being drawn, the way it's saved

function device() {
    const { userAgent, hardwareConcurrency, deviceMemory } = navigator;
    return {
        userAgent,
        cores: hardwareConcurrency,
        memory: deviceMemory,
        screen: [screen.width, screen.height, window.devicePixelRatio],
    };
}

function send(reason, state) {
    const { pathname } = window.location;
    const age = performance.now();
    sendReport({ reason, path: pathname, age, device: device(), state, fractal: drawing(), diary: diary() }).catch(
        (error) => console.error('Not reported:', error),
    );
}

/** Reports trouble. `state` is whatever is known about what was going on. */
export function report(reason, state) {
    if (sent++ < MOST) send(reason, state);
}

/** Tells how a dive went. Phones can't time their GPU, so how smooth it is there only shows on the phones themselves. */
export function reportFlight(engine, flight) {
    if (flights++ < FLIGHTS) send('flight', { ...flight, ...engine.describe() });
}

/**
 * Watches for the page itself being killed, which it can't tell anyone about. It regularly leaves word
 * that it's there, and takes that back when it's closed or put away. If the next page in this tab
 * still finds it, the last one came to a bad end. `describe` says what is going on, and `saved` gives
 * the fractal as it's saved.
 */
export function watchOver(describe, saved) {
    drawing = saved;
    let last;
    let beats = 0;
    try {
        last = sessionStorage.getItem(OPEN);
        sessionStorage.removeItem(OPEN);
    } catch {
        return () => {}; // private browsing
    }
    if (last) report('killed', JSON.parse(last));
    const leaveWord = () => {
        const state = describe();
        note('beat', state && { zoom: state.zoom, rates: state.rates, share: state.share, finishing: state.finishing });
        sessionStorage.setItem(OPEN, JSON.stringify({ ...state, fractal: saved(), diary: diary() }));
        // on phones, that is, where there's nothing else to go by
        if (++beats === Math.ceil((1000 * WELL) / BEAT) && !sent && state?.timed === false) send('well', state);
    };
    const takeBack = () => sessionStorage.removeItem(OPEN);
    const seen = () => {
        note(document.hidden ? 'hidden' : 'seen');
        if (document.hidden) takeBack();
    };
    const timer = setInterval(() => document.hidden || leaveWord(), BEAT);
    document.addEventListener('visibilitychange', seen);
    window.addEventListener('pagehide', takeBack);
    return () => {
        clearInterval(timer);
        document.removeEventListener('visibilitychange', seen);
        window.removeEventListener('pagehide', takeBack);
        takeBack();
    };
}
