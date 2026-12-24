// The address bar as React state. Links look like /share/<id>; everything else is the start page.
import { useSyncExternalStore } from 'react';

function subscribe(changed) {
    window.addEventListener('popstate', changed);
    return () => window.removeEventListener('popstate', changed);
}

/** The id of the shared fractal the address points to, or null. */
export const useSharedId = () =>
    useSyncExternalStore(subscribe, () => window.location.pathname.match(/^\/share\/(\w+)/)?.[1] ?? null);

/** Goes to a shared fractal, or without one, to the start. With `replace`, Back skips the page being left. */
export function visit(id, { replace = false } = {}) {
    window.history[replace ? 'replaceState' : 'pushState'](null, '', id ? `/share/${id}` : '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
}
