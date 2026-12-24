import { useEffect, useRef, useState } from 'react';
import { Engine } from '../engine/engine.js';
import { Gestures } from '../engine/gestures.js';
import { Camera } from './camera.js';
import { Veil } from './veil.js';

const LIVES = 4; // canvases the browser may take the GPU from within a minute before we give up

/**
 * The drawing surface. The view lives in the engine rather than in React state: it moves every frame
 * and holds more digits than a number can. `onReady` hands out a Camera to move it with. It starts at
 * `initialView`, or without one, with the whole fractal.
 */
export default function Canvas({ formula, initialView, colorScheme, relief, quality, onReady, onZoom, onGrab }) {
    const canvasRef = useRef(null);
    const veilRef = useRef(null);
    const engineRef = useRef(null);
    const viewRef = useRef(initialView);
    const lossesRef = useRef([]);
    const [failure, setFailure] = useState(null);
    // A browser short of memory or patience may take the GPU away for good. A new canvas gets a new start.
    const [life, setLife] = useState(0);

    useEffect(() => {
        const canvas = canvasRef.current;
        let engine;
        try {
            engine = new Engine(canvas, {
                onView: () => onZoom(engine.view.zoom),
                onError: () =>
                    setFailure('Your graphics driver couldn’t draw this equation. Try changing it a little.'),
                onGone: () => {
                    const now = performance.now();
                    lossesRef.current = [...lossesRef.current.filter((t) => now - t < 60000), now];
                    if (lossesRef.current.length >= LIVES) {
                        setFailure(
                            'This is too much for this device’s graphics chip. Try a simpler equation or fewer iterations.',
                        );
                        return;
                    }
                    viewRef.current = camera.here();
                    setLife((n) => n + 1);
                },
            });
        } catch (error) {
            console.error(error);
            setFailure('JuliaScope needs WebGL2, which this browser doesn’t offer.');
            return undefined;
        }
        const gestures = new Gestures(engine, canvas);
        const veil = new Veil(engine, veilRef.current);
        const camera = new Camera(engine, gestures, veil);
        engineRef.current = engine;
        camera.goTo(viewRef.current, formula?.julia);
        onReady(camera);
        return () => {
            veil.dispose();
            gestures.dispose();
            engine.dispose();
        };
        // What it was mounted with is only a starting point.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [life]);

    useEffect(() => {
        if (!formula) return;
        setFailure(null);
        engineRef.current?.setFormula(formula);
    }, [formula, life]);
    useEffect(() => engineRef.current?.setScheme(colorScheme), [colorScheme, life]);
    useEffect(() => engineRef.current?.setRelief(relief), [relief, life]);
    useEffect(() => engineRef.current?.setQuality(quality), [quality, life]);

    return (
        <div className="picture">
            <canvas
                key={life}
                ref={canvasRef}
                onPointerDown={onGrab}
                aria-label="Fractal. Scroll to zoom, drag to move."
            />
            <canvas ref={veilRef} className="veil drawn" aria-hidden="true" />
            {failure && (
                <div role="alert" className="failure">
                    {failure}
                </div>
            )}
        </div>
    );
}
