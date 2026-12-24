import { useEffect, useState } from 'react';

const REST = 2600;               // ms
const EDGE = 100;                // px

/**
 * Whether to clear the controls away: a while after things got going, until somebody reaches for
 * them. Moving the mouse over the picture doesn't count, as that steers.
 */
export function useQuiet(active) {
    const [quiet, setQuiet] = useState(false);
    useEffect(() => {
        if (!active) { setQuiet(false); return undefined; }
        const root = document.documentElement;
        let rest = 0, still = 0;
        const stir = () => { setQuiet(false); clearTimeout(rest); rest = setTimeout(() => setQuiet(true), REST); };
        const move = (e) => {
            delete root.dataset.still;
            clearTimeout(still);
            still = setTimeout(() => { root.dataset.still = ''; }, REST);       // hides the pointer
            if (e.target.closest?.('.chrome, .depth') || e.clientX < EDGE || e.clientX > window.innerWidth - EDGE || e.clientY > window.innerHeight - EDGE) stir();
        };
        stir();
        window.addEventListener('pointermove', move);
        window.addEventListener('focusin', stir);
        return () => { window.removeEventListener('pointermove', move); window.removeEventListener('focusin', stir); clearTimeout(rest); clearTimeout(still); delete root.dataset.still; };
    }, [active]);
    return quiet;
}
