import { useCallback, useRef, useState } from 'react';
import { saveFractal } from '../../api.js';

/**
 * Makes links. `take` returns {saved, picture}: the fractal as it is now, and what it looks like.
 * Returns {share, open, close}, where share is null or {picture}, with a `url` or a `problem` once
 * it's known which.
 */
export function useSharing(take) {
    const [share, setShare] = useState(null);
    const last = useRef({}); // asking twice shouldn't save it twice

    const open = async () => {
        const taken = take();
        if (!taken) return;
        const { saved, picture } = taken;
        const key = JSON.stringify(saved);
        if (last.current.key === key) {
            setShare({ picture, url: last.current.url });
            return;
        }
        setShare({ picture });
        const settle = (outcome) => setShare((now) => now && { ...now, ...outcome });
        try {
            const url = `${window.location.origin}/share/${await saveFractal(saved)}`;
            last.current = { key, url };
            settle({ url });
        } catch (error) {
            console.error('Error saving fractal', error);
            settle({ problem: true });
        }
    };
    const close = useCallback(() => setShare(null), []);
    return { share, open, close };
}
