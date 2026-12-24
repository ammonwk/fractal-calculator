// The letters in a formula that have sliders, and how they move when played.
//
// Saved fractals give a variable's motion as a step and the number of steps per second. Only the
// product matters here: it moves with the clock, so it's as smooth as the display.

export const NEW_VARIABLE = {
    value: 1,
    min: -2,
    max: 2,
    step: 0.005,
    isPlaying: false,
    playMode: 'bounce',
    speed: 60,
    isExpanded: true,
};

export const number = (v, fallback = 0) => {
    const n = Number.parseFloat(v);
    return Number.isFinite(n) ? n : fallback;
};

export const paused = (variables) =>
    Object.fromEntries(
        Object.entries(variables).map(([name, v]) => [name, v.isPlaying ? { ...v, isPlaying: false } : v]),
    );

/** Seconds a playing variable takes from one end of its range to the other. */
export function passTime({ min, max, step, speed }) {
    const rate = Math.abs(number(step)) * number(speed, 60);
    return rate > 0 ? Math.abs(number(max) - number(min)) / rate : Infinity;
}

/** The step that makes a pass take this many seconds, in the direction it was going. */
export const stepFor = ({ min, max, step }, seconds) => ({
    step: ((number(step, 1) < 0 ? -1 : 1) * Math.abs(number(max) - number(min))) / (60 * seconds),
    speed: 60,
});

/** A playing variable, `seconds` later. */
export function advance(v, seconds) {
    const low = Math.min(number(v.min), number(v.max));
    const high = Math.max(number(v.min), number(v.max));
    const span = high - low;
    const step = number(v.step);
    const next = number(v.value, low) + step * number(v.speed, 60) * seconds;
    if (v.playMode === 'rise') return { ...v, value: Math.max(low, next) };
    if (!(span > 0)) return { ...v, value: low };
    if (v.playMode === 'loop') {
        return { ...v, value: next >= low && next <= high ? next : low + ((((next - low) % span) + span) % span) };
    }
    if (next > high) return { ...v, value: Math.max(low, 2 * high - next), step: -Math.abs(step) };
    if (next < low) return { ...v, value: Math.min(high, 2 * low - next), step: Math.abs(step) };
    return { ...v, value: next };
}
