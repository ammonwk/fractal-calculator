// Tells the server when something has gone wrong, so that it can be found out why. Reports hold what
// the device is, what was being drawn and the diary; nothing about who it belongs to.
import { sendReport } from '../api.js';
import { diary, note } from './diary.js';

const MOST = 8; // reports of trouble from one page
const FLIGHTS = 2; // and of dives
const BEAT = 5000; // ms
const OPEN = 'juliascope.open'; // where a page leaves word that it's still there

let sent = 0;
let flights = 0;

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
    sendReport({ reason, path: pathname, age: performance.now(), device: device(), state, diary: diary() }).catch(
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
 * still finds it, the last one came to a bad end. `describe` says what is going on.
 */
export function watchOver(describe) {
    let last;
    try {
        last = sessionStorage.getItem(OPEN);
        sessionStorage.removeItem(OPEN);
    } catch {
        return () => {}; // private browsing
    }
    if (last) report('killed', JSON.parse(last));
    const leaveWord = () => {
        const state = describe();
        note('beat', state && { zoom: state.zoom, rates: state.rates, share: state.share });
        sessionStorage.setItem(OPEN, JSON.stringify({ ...state, diary: diary() }));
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
