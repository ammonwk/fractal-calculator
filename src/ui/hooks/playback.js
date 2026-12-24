import { useEffect } from 'react';
import { advance } from '../variables.js';

const LONGEST_STEP = 0.1; // s, so that nothing leaps after the tab was in the background

/** Moves the variables that are playing. `patch` changes the fractal, given a function of what it was. */
export function usePlayback(variables, patch) {
    const playing = Object.values(variables).some((v) => v.isPlaying);
    useEffect(() => {
        if (!playing) return undefined;
        let raf = 0;
        let last = performance.now();
        const step = (now) => {
            const seconds = Math.min(LONGEST_STEP, Math.max(0, now - last) / 1000);
            last = now;
            patch((f) => ({
                variables: Object.fromEntries(
                    Object.entries(f.variables).map(([name, v]) => [name, v.isPlaying ? advance(v, seconds) : v]),
                ),
            }));
            raf = requestAnimationFrame(step);
        };
        raf = requestAnimationFrame(step);
        return () => cancelAnimationFrame(raf);
    }, [playing, patch]);
    return playing;
}
