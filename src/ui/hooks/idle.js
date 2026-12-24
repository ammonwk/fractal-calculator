import { useEffect, useRef, useState } from 'react';

const REST = 2500; // ms without a sign of life
const FIRST = 7000; // the same just after the page has opened, as there's something to take in
const JITTER = 3; // px the pointer may drift, or a knock on the table would count

const SIGNS = ['pointermove', 'pointerdown', 'pointerup', 'pointercancel', 'wheel', 'keydown', 'focusin'];

/**
 * Whether nobody has touched anything for a while, so the controls can step aside. `busy` says that
 * something is open that shouldn't vanish. Neither should what's being pressed, or has the keyboard.
 */
export function useIdle(busy) {
    const [idle, setIdle] = useState(false);
    const engaged = useRef(busy);
    engaged.current = busy;
    useEffect(() => {
        let timer = 0;
        let pressed = false;
        let at = null;
        const rest = () => {
            if (engaged.current || pressed || document.activeElement?.matches(':focus-visible')) {
                timer = setTimeout(rest, REST);
            } else {
                setIdle(true);
            }
        };
        const stir = (e) => {
            if (e.type === 'pointerdown') pressed = true;
            if (e.type === 'pointerup' || e.type === 'pointercancel') pressed = false;
            // browsers also report moves when something changes under a pointer that's holding still
            if (e.type === 'pointermove' && at && Math.hypot(e.clientX - at.x, e.clientY - at.y) < JITTER) return;
            if (e.clientX !== undefined) at = { x: e.clientX, y: e.clientY };
            setIdle(false);
            clearTimeout(timer);
            timer = setTimeout(rest, REST);
        };
        timer = setTimeout(rest, FIRST);
        SIGNS.forEach((type) => window.addEventListener(type, stir, { capture: true, passive: true }));
        return () => {
            clearTimeout(timer);
            SIGNS.forEach((type) => window.removeEventListener(type, stir, { capture: true }));
        };
    }, []);
    return idle;
}
