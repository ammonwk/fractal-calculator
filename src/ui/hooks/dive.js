import { useCallback, useEffect, useRef, useState } from 'react';
import { restForDive } from '../../fractal.js';
import { note } from '../../trouble/diary.js';
import { reportFlight } from '../../trouble/report.js';
import { did } from '../../usage.js';
import { Signal, clamp } from '../parts.jsx';
import { number, paused } from '../variables.js';

export const RATES = [0.2, 4]; // octaves per second a dive can go
const RATE = 1;
const LONG = 10; // seconds of diving that say something about how smoothly it goes
const GLIDE = 1100; // ms for a playing variable to come to rest when a dive starts

/** Dives on and off. Returns {diving, rate, start, stop}, with `rate` a Signal to read and set. */
export function useDive(cameraRef, fractalRef, patch) {
    const [diving, setDiving] = useState(false);
    const [rate] = useState(() => new Signal(RATE));

    // A dive picks its way by looking ahead, which takes a formula that holds still.
    const gliding = useRef(0);
    useEffect(() => () => cancelAnimationFrame(gliding.current), []);
    const settleVariables = useCallback(() => {
        const { input, variables, julia } = fractalRef.current;
        const [rest] = Object.entries(julia ? {} : restForDive(input, variables));
        patch((f) => ({ variables: paused(f.variables) }));
        if (!rest) return;
        const [name, to] = rest;
        const from = number(variables[name].value);
        const since = performance.now();
        const step = () => {
            const t = Math.min(1, (performance.now() - since) / GLIDE);
            const value = t < 1 ? from + (to - from) * t * t * (3 - 2 * t) : to;
            patch((f) =>
                f.variables[name] ? { variables: { ...f.variables, [name]: { ...f.variables[name], value } } } : {},
            );
            if (t < 1) gliding.current = requestAnimationFrame(step);
        };
        step();
    }, [fractalRef, patch]);

    const start = useCallback(() => {
        settleVariables();
        rate.set(RATE);
        cameraRef.current?.dive(RATE);
        did('dived');
        setDiving(true);
    }, [cameraRef, rate, settleVariables]);

    const stop = useCallback(() => {
        cancelAnimationFrame(gliding.current);
        cameraRef.current?.stop();
        setDiving(false);
    }, [cameraRef]);

    // Watching a dive takes no hands, so phones would lock halfway down.
    useEffect(() => {
        if (!diving || !navigator.wakeLock) return undefined;
        let lock = null;
        let over = false;
        const hold = async () => {
            if (document.hidden) return; // it's let go by itself then
            try {
                lock = await navigator.wakeLock.request('screen');
                if (over) lock.release();
            } catch {
                /* low on battery, say */
            }
        };
        hold();
        document.addEventListener('visibilitychange', hold);
        return () => {
            over = true;
            lock?.release();
            document.removeEventListener('visibilitychange', hold);
        };
    }, [diving]);

    useEffect(() => {
        if (!diving) return undefined;
        note('dive');
        const { engine } = cameraRef.current;
        const { view, pace } = engine;
        const equation = fractalRef.current.input;
        const from = { zoom: view.zoom, at: performance.now(), ...pace.moved };
        const unsubscribe = rate.subscribe(() => cameraRef.current?.dive(rate.get()));
        // While diving, scrolling sets the pace instead of zooming.
        const wheel = (e) => {
            e.preventDefault();
            e.stopPropagation();
            rate.set(clamp(rate.get() * 2 ** (-e.deltaY / 500), ...RATES));
        };
        window.addEventListener('wheel', wheel, { passive: false, capture: true });
        return () => {
            note('dive over');
            const seconds = (performance.now() - from.at) / 1000;
            if (seconds > LONG && !pace.timer) {
                reportFlight(engine, {
                    equation,
                    seconds,
                    octaves: view.zoom - from.zoom,
                    frames: pace.moved.frames - from.frames,
                    late: pace.moved.late - from.late,
                });
            }
            unsubscribe();
            window.removeEventListener('wheel', wheel, { capture: true });
        };
    }, [diving, rate, cameraRef, fractalRef]);

    return { diving, rate, start, stop };
}
