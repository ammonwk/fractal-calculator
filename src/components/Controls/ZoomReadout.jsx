import React from 'react';

const SUPERSCRIPT = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '-': '⁻' };

/** "3.2×", "48,000×", then "2.4 × 10³⁷". */
export function formatMagnification(octaves) {
    const log10 = octaves * Math.LOG10E * Math.LN2;
    if (log10 < 6) {
        const m = 10 ** log10;
        return `${m < 10 ? m.toFixed(1) : Math.round(Number(m.toPrecision(2))).toLocaleString('en-US')}×`;
    }
    let power = Math.floor(log10), lead = (10 ** (log10 - power)).toFixed(1);
    if (lead === '10.0') { lead = '1.0'; power += 1; }
    return `${lead} × 10${String(power).replace(/./g, (d) => SUPERSCRIPT[d])}`;
}

const TOUCH = typeof window !== 'undefined' && !!window.matchMedia?.('(hover: none)').matches;

function ZoomReadout({ octaves, diving }) {
    return (
        <div
            className="fixed bottom-5 left-[calc(50%-1.5rem)] -translate-x-1/2 z-40 px-4 py-1.5 rounded-full bg-gray-900/80 text-gray-100 text-sm font-sans tabular-nums pointer-events-none select-none whitespace-nowrap"
        >
            {formatMagnification(octaves)}
            {diving && (TOUCH
                ? <span className="text-gray-400"> · tap to stop</span>
                : <span className="text-gray-400 hidden sm:inline"> · point to steer, scroll for speed, click to stop</span>)}
        </div>
    );
}

export default ZoomReadout;
