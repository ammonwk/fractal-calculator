import { useEffect, useState } from 'react';
import { FiSquare } from 'react-icons/fi';
import { fullSize, magnification } from './depth.js';
import { RATES } from './hooks/dive.js';
import { Slider, useSignal } from './parts.jsx';

const ZOOMED = 'juliascope.zoomed'; // set once somebody has found out how
const BOAST = 3; // octaves, before which the size of it all isn't worth a mention

const Power = ({ of }) => (
    <>
        10<sup>{String(of).replace('-', '−')}</sup>
    </>
);

/** Whether to tell how zooming works: until they've done it once. */
function useZoomHint(depth) {
    const [hint, setHint] = useState(() => {
        try {
            return !localStorage.getItem(ZOOMED);
        } catch {
            return false; // private browsing
        }
    });
    useEffect(() => {
        if (!hint) return undefined;
        const from = depth.get();
        return depth.subscribe(() => {
            if (depth.get() < from + 0.6) return;
            setHint(false);
            localStorage.setItem(ZOOMED, '1');
        });
    }, [hint, depth]);
    return hint;
}

/** Whether the picture has been catching up for long enough to say so. */
function useCatchingUp(cameraRef) {
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        let since = null;
        const timer = setInterval(() => {
            since = cameraRef.current?.engine.catchingUp ? (since ?? performance.now()) : null;
            setBusy(since !== null && performance.now() - since > 500);
        }, 250);
        return () => clearInterval(timer);
    }, [cameraRef]);
    return busy;
}

function FullSize({ octaves }) {
    const size = octaves > BOAST && fullSize(octaves, window.innerHeight);
    if (!size) return null;
    return (
        <span className="aside">
            whole fractal now{' '}
            {size.thing ? (
                `wider than ${size.thing}`
            ) : (
                <>
                    <Power of={size.universes} /> universes wide
                </>
            )}
        </span>
    );
}

/** How deep it is here, and while diving, how fast it goes. */
export default function Depth({ depth, rate, diving, touch, cameraRef, onStop }) {
    const octaves = useSignal(depth);
    const speed = useSignal(rate);
    const busy = useCatchingUp(cameraRef);
    const hint = useZoomHint(depth);
    const { lead, power } = magnification(octaves);
    return (
        <div className={`depth ${diving ? 'diving' : ''}`}>
            <span className={`busy ${busy && !diving ? 'shown' : ''}`} title="Sharpening" />
            {!(hint && touch) && (
                <strong>
                    {lead}
                    {power ? (
                        <>
                            {' '}
                            × <Power of={power} />
                        </>
                    ) : (
                        '×'
                    )}
                </strong>
            )}
            {hint ? (
                <span className="aside">{touch ? 'Pinch' : 'Scroll'} to zoom. There’s no bottom.</span>
            ) : (
                <FullSize octaves={octaves} />
            )}
            {diving && (
                <span className="flight">
                    <Slider
                        label="Dive speed"
                        value={Math.log2(speed)}
                        min={Math.log2(RATES[0])}
                        max={Math.log2(RATES[1])}
                        text={`${speed.toFixed(1)} doublings per second`}
                        onChange={(v) => rate.set(2 ** v)}
                    />
                    <button type="button" aria-label="Stop diving" onClick={onStop}>
                        <FiSquare size={13} />
                        Stop
                    </button>
                </span>
            )}
        </div>
    );
}
