import { useEffect, useRef, useState } from 'react';
import { Engine } from '../engine/engine.js';
import { Gestures } from '../engine/gestures.js';
import { isBack } from '../engine/gl.js';
import { note } from '../trouble/diary.js';
import { report } from '../trouble/report.js';
import { Camera } from './camera.js';
import { Veil } from './veil.js';

const FIRST_LOOK = 4000; // ms after which to look for the first time whether a GPU that was gone is back
const LIVES = 4; // canvases the browser may take the GPU from within a minute before we stop trying by ourselves

/** Why there's no picture, and whether a new canvas might help. */
const FAILURES = {
    unsupported: { text: 'JuliaScope needs WebGL2, which this browser doesn’t offer.' },
    equation: { text: 'Your graphics driver couldn’t draw this equation. Try changing it a little.' },
    heavy: { text: 'This got too much for your device’s graphics chip.', retry: true },
    silent: {
        text: (
            <>
                <b>Your browser has lost touch with the graphics chip.</b> It only gets it back by starting over: close
                the browser app completely, then open this page again. You’ll be right where you left off.
            </>
        ),
        retry: true,
    },
};

function Failure({ kind, onRetry }) {
    const { text, retry } = FAILURES[kind];
    return (
        <div role="alert" className="failure">
            <p>{text}</p>
            {retry && (
                <button type="button" onClick={onRetry}>
                    Try again
                </button>
            )}
        </div>
    );
}

/**
 * The drawing surface. The view lives in the engine rather than in React state: it moves every frame
 * and holds more digits than a number can. `onReady` hands out a Camera to move it with. It starts at
 * `initialView`, or without one, with the whole fractal. `onCutOff` is told when the GPU is gone, while
 * there still is a camera to tell where we were.
 */
export default function Canvas({
    formula,
    initialView,
    colorScheme,
    relief,
    quality,
    onReady,
    onZoom,
    onGrab,
    onCutOff,
}) {
    const canvasRef = useRef(null);
    const veilRef = useRef(null);
    const engineRef = useRef(null);
    const viewRef = useRef(initialView);
    const lossesRef = useRef([]);
    const [failure, setFailure] = useState(null);
    // A browser short of memory or patience may take the GPU away for good. A new canvas gets a new start.
    const [life, setLife] = useState(0);

    const startOver = () => {
        lossesRef.current = [];
        setFailure(null);
        setLife((n) => n + 1);
    };

    useEffect(() => {
        const canvas = canvasRef.current;
        let engine;
        let silent = false;
        const fail = (kind) => {
            setFailure(kind);
            report(kind, engine?.describe());
        };
        try {
            engine = new Engine(canvas, {
                frugal: life > 0, // it may have been too much to ask
                onView: () => onZoom(engine.view.zoom),
                onError: (error) => {
                    note('error', String(error).slice(0, 300));
                    fail('equation');
                },
                onLost: (message) => {
                    if (silent) return; // that's no news
                    const awakeFor = Math.round(performance.now() - engine.wokeAt);
                    note('lost', { message, asleep: engine.asleep, awakeFor });
                    report('lost', engine.describe());
                },
                onBack: () => {
                    note('back');
                    if (!silent) return;
                    silent = false;
                    setFailure(null);
                    onReady(camera);
                },
                onGone: () => {
                    if (silent) return;
                    note('gone');
                    viewRef.current = camera.here();
                    onCutOff();
                    const now = performance.now();
                    lossesRef.current = [...lossesRef.current.filter((t) => now - t < 60000), now];
                    if (lossesRef.current.length >= LIVES) fail('heavy');
                    else setLife((n) => n + 1);
                },
            });
        } catch (error) {
            console.error(error);
            fail('unsupported');
            return undefined;
        }
        const gestures = new Gestures(engine, canvas);
        const veil = new Veil(engine, veilRef.current);
        const camera = new Camera(engine, gestures, veil);
        engineRef.current = engine;
        camera.goTo(viewRef.current, formula?.julia);
        onReady(camera);
        silent = !engine.responsive;
        if (silent && !life) {
            note('silent', engine.dead);
            setLife(1);
        } else if (silent) {
            fail('silent');
        }
        return () => {
            veil.dispose();
            gestures.dispose();
            engine.dispose();
        };
        // What it was mounted with is only a starting point.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [life]);

    // Closing the browser is what's sure to help, but it may get over it by itself.
    useEffect(() => {
        if (failure !== 'silent') return undefined;
        const since = performance.now();
        let timer;
        let wait = FIRST_LOOK;
        const look = () => {
            clearTimeout(timer);
            if (document.hidden) return;
            if (isBack()) {
                note('revived', { after: Math.round(performance.now() - since) });
                report('revived');
                startOver();
                return;
            }
            timer = setTimeout(look, wait);
            wait = Math.min(2 * wait, 60000);
        };
        timer = setTimeout(look, wait);
        document.addEventListener('visibilitychange', look);
        return () => {
            clearTimeout(timer);
            document.removeEventListener('visibilitychange', look);
        };
    }, [failure]);

    // a different equation deserves a new chance
    const equation = formula?.ast;
    useEffect(() => {
        if (failure && FAILURES[failure].retry) startOver();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [equation]);
    useEffect(() => {
        if (!formula) return;
        setFailure((kind) => (kind === 'equation' ? null : kind));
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
            {failure && <Failure kind={failure} onRetry={startOver} />}
        </div>
    );
}
