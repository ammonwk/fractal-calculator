// Putting a zoom level into words.

/** A magnification as {lead, power}: "48,000" with no power, or "2.4" times ten to the 37. */
export function magnification(octaves) {
    const log10 = octaves * Math.log10(2);
    if (log10 < 6) {
        const m = 10 ** log10;
        return { lead: m < 10 ? m.toFixed(1) : Math.round(Number(m.toPrecision(2))).toLocaleString('en-US'), power: 0 };
    }
    const power = Math.floor(log10);
    const lead = (10 ** (log10 - power)).toFixed(1);
    return lead === '10.0' ? { lead: '1.0', power: power + 1 } : { lead, power };
}

// How wide things are, in metres
const THINGS = [
    [12, 'a bus'],
    [105, 'a football field'],
    [4000, 'Central Park'],
    [21600, 'Manhattan'],
    [446e3, 'the Grand Canyon'],
    [4.5e6, 'the United States'],
    [1.27e7, 'Earth'],
    [1.4e8, 'Jupiter'],
    [1.39e9, 'the Sun'],
    [3e11, 'Earth’s orbit'],
    [9e12, 'Neptune’s orbit'],
    [9.46e15, 'a light-year'],
    [2.3e17, 'the Orion Nebula'],
    [9.5e20, 'the Milky Way'],
    [9.5e22, 'our group of galaxies'],
    [8.8e26, 'the observable universe'],
];
const UNIVERSE = Math.log10(8.8e26);
const SET_WIDTH = 2.7;
const CSS_PIXEL = 0.0254 / 96;

/**
 * How big the whole fractal would be at this zoom on a screen this many CSS pixels tall:
 * {thing} it is wider than, {universes: power of ten}, or null while there's nothing to boast of.
 */
export function fullSize(octaves, screenHeight) {
    const log10 = octaves * Math.log10(2) + Math.log10((SET_WIDTH * screenHeight * CSS_PIXEL) / 2);
    if (log10 >= UNIVERSE + 2) return { universes: Math.floor(log10 - UNIVERSE) };
    const passed = THINGS.filter(([width]) => log10 >= Math.log10(width)).at(-1);
    return passed ? { thing: passed[1] } : null;
}
