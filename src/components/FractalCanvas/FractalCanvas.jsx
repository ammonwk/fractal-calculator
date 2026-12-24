import React, { useEffect, useRef, useState } from 'react';
import { Engine } from '../../engine/engine.js';
import { Gestures } from '../../engine/gestures.js';
import { easedSight, plainSight, wholeView } from './sight.js';
import { Veil } from './veil.js';

/**
 * The drawing surface. The camera lives in the engine rather than in React state: it moves every
 * frame and holds more digits than a number can. `onReady` hands out the engine, its gestures and
 * the veil. Without an initial view it shows the whole fractal.
 */
function FractalCanvas({ formula, initialView, colorScheme, relief, quality, onReady, onView, onGrab }) {
    const canvasRef = useRef(null), veilRef = useRef(null), engineRef = useRef(null);
    const onViewRef = useRef(onView);
    onViewRef.current = onView;
    const [failure, setFailure] = useState(null);
    // A browser short of memory or patience may take the GPU away for good. A new canvas gets a new start.
    const [life, setLife] = useState(0);
    const lastView = useRef(initialView);
    const deaths = useRef([]);

    useEffect(() => {
        const canvas = canvasRef.current;
        let engine;
        try {
            engine = new Engine(canvas, {
                onView: () => onViewRef.current?.(engine),
                onError: () => setFailure('Your graphics driver couldn’t draw this equation. Try changing it a little.'),
                onGone: () => {
                    const now = performance.now();
                    deaths.current = [...deaths.current.filter((t) => now - t < 60000), now];
                    if (deaths.current.length > 3) { setFailure('This is too much for this device’s graphics chip. Try a simpler equation or fewer iterations.'); return; }
                    lastView.current = { ...engine.view.toStrings(), zoom: engine.view.zoom };
                    setLife((n) => n + 1);
                },
            });
        } catch (error) {
            console.error(error);
            setFailure('JuliaScope needs WebGL2, which this browser doesn’t offer.');
            return undefined;
        }
        const gestures = new Gestures(engine, canvas, easedSight(canvas)), veil = new Veil(engine, veilRef.current);
        const view = lastView.current || wholeView(canvas, formula?.julia);
        engine.setView(view.x, view.y, view.zoom);
        if (view.framed) { const { x, y } = plainSight(canvas); engine.view.pan(x, y); }
        engineRef.current = engine;
        engine.setScheme(colorScheme);
        engine.setRelief(relief);
        engine.setQuality(quality);
        if (formula) engine.setFormula(formula);
        onReady?.(engine, gestures, veil);
        onViewRef.current?.(engine);
        return () => { veil.dispose(); gestures.dispose(); engine.dispose(); engineRef.current = null; };
        // These are only a starting point; the effects below pass changes on.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [life]);

    useEffect(() => { if (formula) { setFailure(null); engineRef.current?.setFormula(formula); } }, [formula]);
    useEffect(() => { engineRef.current?.setScheme(colorScheme); }, [colorScheme]);
    useEffect(() => { engineRef.current?.setRelief(relief); }, [relief]);
    useEffect(() => { engineRef.current?.setQuality(quality); }, [quality]);

    return (
        <div className="picture">
            <canvas key={life} ref={canvasRef} onPointerDown={onGrab} aria-label="Fractal. Scroll to zoom, drag to move." />
            <canvas ref={veilRef} className="veil drawn" aria-hidden="true" />
            {failure && <div role="alert" className="failure">{failure}</div>}
        </div>
    );
}

export default FractalCanvas;
