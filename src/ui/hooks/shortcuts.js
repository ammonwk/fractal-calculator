import { useEffect, useRef } from 'react';

const TYPING = 'textarea, select, input:not([type=range]):not([type=radio])';

/** Calls keys[key] when a key is pressed that isn't meant for whatever has the focus. */
export function useShortcuts(keys) {
    const latest = useRef(keys);
    latest.current = keys;
    useEffect(() => {
        const press = (e) => {
            const act = latest.current[e.key.toLowerCase()];
            if (!act || e.repeat || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) {
                return;
            }
            const focused = document.activeElement;
            const typing = focused.isContentEditable || focused.matches(TYPING);
            const pressing = e.key === ' ' && focused.matches('button, a');
            if (e.key !== 'Escape' && (typing || pressing)) return;
            e.preventDefault();
            act();
        };
        // What was clicked shouldn't keep the keyboard, or the space bar would press it again. (A click by keyboard has no detail.)
        const click = (e) => {
            if (e.detail && document.activeElement.matches('button, input[type=radio]')) document.activeElement.blur();
        };
        window.addEventListener('keydown', press);
        window.addEventListener('click', click);
        return () => {
            window.removeEventListener('keydown', press);
            window.removeEventListener('click', click);
        };
    }, []);
}
