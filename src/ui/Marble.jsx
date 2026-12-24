import { useMarbles } from './marbles.js';

/** A palette as a little swirl of its own colors. */
export default function Marble({ scheme, className = '' }) {
    const url = useMarbles()?.[scheme];
    return (
        <span
            className={`marble ${url ? 'ready' : ''} ${className}`}
            style={url && { backgroundImage: `url(${url})` }}
            aria-hidden="true"
        />
    );
}
