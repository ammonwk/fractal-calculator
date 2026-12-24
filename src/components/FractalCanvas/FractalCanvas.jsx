import React, { useEffect, useRef, useState } from 'react';
import DraggableBead from './DraggableBead';
import { Engine } from '../../engine/engine.js';
import { Gestures } from '../../engine/gestures.js';

/** Tells which part of the canvas isn't behind a panel, in canvas pixels from its middle: {x, y} is the centre, {w, h} half the size. */
function plainSight(canvas, engine) {
    let known = null, checked = -Infinity;
    return () => {
        if (performance.now() - checked < 300) return known;
        checked = performance.now();
        const box = canvas.getBoundingClientRect(), k = engine.view.width / box.width;
        let { left, right, top, bottom } = box;
        document.querySelectorAll('[data-covers]').forEach((panel) => {
            const r = panel.getBoundingClientRect();
            if (panel.dataset.covers === 'left') left = Math.max(left, r.right);
            if (panel.dataset.covers === 'right') right = Math.min(right, r.left);
            if (panel.dataset.covers === 'top') top = Math.max(top, r.bottom);
        });
        known = { x: ((left + right - box.left - box.right) / 2) * k, y: ((top + bottom - box.top - box.bottom) / 2) * k, w: ((right - left) / 2) * k, h: ((bottom - top) / 2) * k };
        return known;
    };
}

/**
 * The drawing surface. The camera lives in the engine rather than in React state: it moves every
 * frame and holds more digits than a number can. `onReady` hands out the engine and its gestures.
 */
function FractalCanvas({ formula, initialView, colorScheme, relief, quality, inJuliaSetMode, juliaParam, setJuliaParam, onReady, onView, onGrab }) {
    const canvasRef = useRef(null);
    const engineRef = useRef(null);
    const onViewRef = useRef(onView);
    onViewRef.current = onView;
    const [failure, setFailure] = useState(null);
    // A browser short of memory or patience may take the GPU away for good. A new canvas gets a new start.
    const [life, setLife] = useState(0);
    const lastView = useRef(initialView);
    const deaths = useRef([]);

    useEffect(() => {
        let engine, gestures;
        try {
            engine = new Engine(canvasRef.current, {
                onView: () => onViewRef.current?.(engine),
                onError: () => setFailure('Your graphics driver couldn’t draw this formula. Try changing it a little.'),
                onGone: () => {
                    const now = performance.now();
                    deaths.current = [...deaths.current.filter((t) => now - t < 60000), now];
                    if (deaths.current.length > 3) { setFailure('This is too much for this device’s graphics chip. Try a simpler formula or fewer iterations.'); return; }
                    lastView.current = { ...engine.view.toStrings(), zoom: engine.view.zoom };
                    setLife((n) => n + 1);
                },
            });
        } catch (error) {
            console.error(error);
            setFailure('JuliaScope needs WebGL2, which this browser doesn’t offer.');
            return undefined;
        }
        gestures = new Gestures(engine, canvasRef.current, plainSight(canvasRef.current, engine));
        engine.setView(lastView.current.x, lastView.current.y, lastView.current.zoom);
        engineRef.current = engine;
        engine.setScheme(colorScheme);
        engine.setRelief(relief);
        engine.setQuality(quality);
        if (formula) engine.setFormula(formula);
        onReady?.(engine, gestures);
        onViewRef.current?.(engine);
        return () => { gestures.dispose(); engine.dispose(); engineRef.current = null; };
        // These are only a starting point; the effects below pass changes on.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [life]);

    useEffect(() => { if (formula) { setFailure(null); engineRef.current?.setFormula(formula); } }, [formula]);
    useEffect(() => { engineRef.current?.setScheme(colorScheme); }, [colorScheme]);
    useEffect(() => { engineRef.current?.setRelief(relief); }, [relief]);
    useEffect(() => { engineRef.current?.setQuality(quality); }, [quality]);

    return (
        <div style={{ position: 'relative', width: '100%', height: '100%' }}>
            <canvas key={life} ref={canvasRef} onPointerDown={onGrab} style={{ display: 'block', width: '100%', height: '100%', cursor: 'grab', background: '#020203' }} aria-label="Fractal. Scroll to zoom, drag to move." />
            {failure && (
                <div role="alert" className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 max-w-sm p-4 rounded-lg bg-gray-800 text-gray-100 text-sm shadow-lg">{failure}</div>
            )}
            {inJuliaSetMode && <DraggableBead canvasRef={canvasRef} juliaParam={juliaParam} setJuliaParam={setJuliaParam} />}
        </div>
    );
}

export default FractalCanvas;
