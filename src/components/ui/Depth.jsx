import React, { useEffect, useState } from 'react';
import { FiSquare } from 'react-icons/fi';
import { fullSize, magnification } from '../../depth.js';
import { Slider, useSignal } from './parts.jsx';

export const RATES = [0.2, 4];           // octaves per second a dive can go

const Power = ({ of }) => <>10<sup>{String(of).replace('-', '−')}</sup></>;

/** Whether the picture has been catching up for long enough to say so. */
function useCatchingUp(engineRef) {
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        let since = 0;
        const timer = setInterval(() => {
            const engine = engineRef.current, now = performance.now();
            const behind = engine?.scene && !engine.scene.live && engine.raf && (engine.blur > 0.05 || engine.holes > 0);
            if (!behind) since = 0; else if (!since) since = now;
            setBusy(!!since && now - since > 500);
        }, 250);
        return () => clearInterval(timer);
    }, [engineRef]);
    return busy;
}

/** How deep it is here, and while diving, how fast it goes. */
function Depth({ depth, rate, diving, touch, hint, engineRef, onStop }) {
    const octaves = useSignal(depth), speed = useSignal(rate), busy = useCatchingUp(engineRef);
    const { lead, power } = magnification(octaves), full = octaves > 3 ? fullSize(octaves, window.innerHeight) : null;
    return (
        <div className={`depth ${diving ? 'diving' : ''}`}>
            <span className={`busy ${busy && !diving ? 'shown' : ''}`} title="Sharpening" />
            {!(hint && touch) && <strong>{lead}{power ? <> × <Power of={power} /></> : '×'}</strong>}
            {hint && <span className="aside">{touch ? 'Pinch' : 'Scroll'} to zoom. There’s no bottom.</span>}
            {!hint && full && <span className="aside">{full.thing ? <>whole fractal now wider than {full.thing}</> : <>whole fractal now <Power of={full.universes} /> universes wide</>}</span>}
            {diving && (
                <span className="flight">
                    <Slider label="Dive speed" value={Math.log2(speed)} min={Math.log2(RATES[0])} max={Math.log2(RATES[1])} text={`${speed.toFixed(1)} doublings per second`} onChange={(v) => rate.set(2 ** v)} />
                    <button type="button" aria-label="Stop diving" onClick={onStop}><FiSquare size={13} />Stop</button>
                </span>
            )}
        </div>
    );
}

export default Depth;
