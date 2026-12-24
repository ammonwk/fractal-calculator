import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { engineSettings, openFractal, saveState, savedView } from '../fractal.js';
import Canvas from './Canvas.jsx';
import Depth from './Depth.jsx';
import Help from './Help.jsx';
import Panel, { Brand } from './Panel.jsx';
import Share from './Share.jsx';
import Tools, { toggleFullscreen } from './Tools.jsx';
import { useDive } from './hooks/dive.js';
import { useIdle } from './hooks/idle.js';
import { usePlayback } from './hooks/playback.js';
import { useReading } from './hooks/reading.js';
import { useSharing } from './hooks/sharing.js';
import { useShortcuts } from './hooks/shortcuts.js';
import { paintMarbles } from './marbles.js';
import { Signal, Toast, useMedia } from './parts.jsx';
import { note as writeDown } from '../trouble/diary.js';
import { forgetPlace, keepPlace } from '../trouble/place.js';
import { watchOver } from '../trouble/report.js';
import { did } from '../usage.js';
import { savePicture } from './picture.js';
import { paused } from './variables.js';

const CALM_DEPTH = 3; // octaves, past which a playing variable would whip the picture around, so zooming pauses it
const STEP = 0.8; // octaves per press of a zoom button
const HOLD_RATE = 1.6; // octaves per second while holding one
const CLOSE_UP = 2.5; // octaves, past which someone must be looking at a particular point
const LIVELY = { x: -0.7269, y: 0.1889 }; // a point whose Julia set is worth a first look, unlike that of 0

/** One fractal: the picture, and everything around it to change it with. */
export default function Editor({ saved, loading, problem, onRandom }) {
    const [fractal, setFractal] = useState(() => openFractal(saved));
    /** Changes some of the fractal's fields, given them or a function of what it was. */
    const patch = useCallback(
        (change) => setFractal((f) => ({ ...f, ...(typeof change === 'function' ? change(f) : change) })),
        [],
    );
    const [preview, setPreview] = useState(null); // the palette being pointed at
    const [quality, setQuality] = useState(70);
    const { reading, input, variables, error } = useReading(fractal);
    const animating = usePlayback(fractal.variables, patch);

    const narrow = useMedia('(max-width: 700px)');
    const low = useMedia('(max-height: 520px)');
    const touch = useMedia('(hover: none)');
    const [open, setOpen] = useState(() => !narrow && !low); // on a phone the picture comes first
    const [hidden, setHidden] = useState(false);
    const [helping, setHelping] = useState(false);
    const [saving, setSaving] = useState(false);
    const [note, setNote] = useState(null);

    const cameraRef = useRef(null);
    const fractalRef = useRef(null);
    fractalRef.current = fractal;

    // ---- the picture ----

    const { julia, c, iterations, cutoff } = fractal;
    const formula = useMemo(
        () => reading && { ...engineSettings({ julia, c, iterations, cutoff }, reading), animating },
        [reading, julia, c, iterations, cutoff, animating],
    );
    const scheme = preview || fractal.colorScheme;

    const [depth] = useState(() => new Signal(0));
    const handleZoom = useCallback(
        (zoom) => {
            if (depth.get() < CALM_DEPTH && zoom >= CALM_DEPTH) patch((f) => ({ variables: paused(f.variables) }));
            depth.set(zoom);
        },
        [depth, patch],
    );

    const { diving, rate, start: startDive, stop: stopDive } = useDive(cameraRef, fractalRef, patch);
    const toggleDive = () => {
        if (diving) {
            stopDive();
            return;
        }
        startDive();
        if (narrow) setOpen(false);
    };

    const handleReady = useCallback(
        (camera) => {
            cameraRef.current = camera;
            stopDive();
            if (camera.engine.responsive) {
                forgetPlace();
                paintMarbles(camera.engine.gl);
            }
            if (import.meta.env.DEV) {
                Object.assign(window, { engine: camera.engine, gestures: camera.gestures, camera });
            }
        },
        [stopDive],
    );

    useEffect(() => {
        if (diving) cameraRef.current?.noteCentre();
        else cameraRef.current?.recentre();
    }, [open, narrow, diving]);

    // ---- going places ----

    /** Leaves for somewhere else entirely: `fields` change, and the view with them. */
    const leaveFor = useCallback(
        (fields, view, kind) => {
            stopDive();
            cameraRef.current?.crossfade(() => {
                patch(fields);
                cameraRef.current.goTo(view, kind);
            });
        },
        [patch, stopDive],
    );
    const views = useRef({}); // where the base fractal and the Julia set were last looked at, by `julia`
    // what's on screen, which isn't what's in the box while that's half typed
    const asSaved = () => saveState({ ...fractal, input, variables }, cameraRef.current.framed());
    const {
        share,
        open: openShare,
        close: closeShare,
    } = useSharing(() => {
        const camera = cameraRef.current;
        did('shared');
        return camera?.engine.scene && { saved: asSaved(), picture: camera.thumbnail(512, 300) };
    });

    // ---- when something goes wrong ----

    const { input: typed } = fractal;
    useEffect(() => writeDown('equation', typed), [typed]);
    const cutOff = useRef(null);
    cutOff.current = () => keepPlace(asSaved());
    useEffect(
        () =>
            watchOver(() => {
                const { input: equation, julia: kind } = fractalRef.current;
                return { ...cameraRef.current?.engine.describe(), equation, julia: kind };
            }),
        [],
    );

    const current = useRef(saved);
    useEffect(() => {
        if (current.current === saved) return;
        current.current = saved;
        views.current = {};
        closeShare();
        leaveFor(openFractal(saved), savedView(saved), !!saved.inJuliaSetMode);
    }, [saved, leaveFor, closeShare]);

    const showWhole = () => leaveFor({}, null, julia);

    const tryExample = useCallback(
        (example) => {
            views.current = {};
            document.activeElement.blur(); // that's what they wanted, so out of the way
            leaveFor({ input: example, julia: false }, null, false);
        },
        [leaveFor],
    );

    /** Each kind keeps its own view. A Julia set belongs to a point, so coming from up close it's the one being looked at. */
    const setKind = (kind) => {
        const camera = cameraRef.current;
        if (kind === julia || !camera) return;
        const closeUp = camera.engine.view.zoom > CLOSE_UP;
        const fields = { julia: kind };
        views.current[julia] = camera.here();
        if (kind && (closeUp || (!c.x && !c.y))) {
            const [x, y] = camera.framed().toDoubles();
            fields.c = closeUp ? { x, y } : LIVELY;
            delete views.current[true];
        }
        leaveFor(fields, views.current[kind], kind);
    };

    // ---- taking it along ----

    const save = async () => {
        const camera = cameraRef.current;
        if (saving || !camera?.engine.scene) return;
        setSaving(true);
        did('saved');
        if (!touch) setNote({ text: 'Naming your picture…', busy: true });
        try {
            const name = await savePicture(camera.engine, touch);
            setNote(
                name && {
                    text: (
                        <>
                            Saved as <b>{name}</b>
                        </>
                    ),
                },
            );
        } catch (e) {
            console.error('Error saving picture', e);
            setNote({ text: 'The picture couldn’t be saved. Try again in a moment.', problem: true });
        }
        setSaving(false);
    };
    const clearNote = useCallback(() => setNote(null), []);
    useEffect(() => {
        if (problem) setNote({ ...problem, problem: true });
    }, [problem]);

    // ---- controls ----

    const idle = useIdle(!!share || helping || (narrow && open));
    const toggleHidden = () => {
        setHidden(!hidden);
        if (hidden) return;
        setNote({
            text: (
                <>
                    Press <kbd>H</kbd> to bring the controls back
                </>
            ),
        });
    };
    const toggleShare = share ? closeShare : openShare;
    const help = () => setHelping(true);
    const escape = () => {
        if (diving) stopDive();
        else if (share) closeShare();
        else setHidden(false);
    };
    useShortcuts({
        ' ': toggleDive,
        0: showWhole,
        r: loading ? null : onRandom,
        j: () => setKind(!julia),
        s: toggleShare,
        p: save,
        f: toggleFullscreen,
        h: toggleHidden,
        '?': help,
        escape,
    });

    const actions = {
        controls: () => setOpen(true),
        dive: toggleDive,
        zoom: (way) => {
            stopDive();
            cameraRef.current.zoomBy(way * STEP);
        },
        hold: (way) => {
            stopDive();
            cameraRef.current.zoomSteadily(way * HOLD_RATE);
        },
        release: () => cameraRef.current.stop(),
        home: showWhole,
        random: onRandom,
        share: toggleShare,
        save,
        help,
    };

    const classes = [
        'app',
        (hidden || idle) && 'bare',
        diving && 'diving',
        (narrow || low) && 'compact',
        narrow ? 'narrow' : 'wide',
        open && 'opened',
    ];
    return (
        <div className={classes.filter(Boolean).join(' ')}>
            <Canvas
                formula={formula}
                initialView={savedView(saved)}
                colorScheme={scheme}
                relief={fractal.relief}
                quality={0.5 + (quality / 100) * 0.72}
                onReady={handleReady}
                onZoom={handleZoom}
                onCutOff={() => cutOff.current()}
                onGrab={() => {
                    stopDive();
                    if (touch) setHidden(false);
                }}
            />
            {!open && <Brand scheme={scheme} latex={input} onOpen={() => setOpen(true)} />}
            <Panel
                open={open}
                sheet={narrow}
                onClose={() => setOpen(false)}
                fractal={fractal}
                patch={patch}
                reading={reading}
                error={error}
                scheme={scheme}
                onPreview={setPreview}
                quality={quality}
                onQuality={setQuality}
                onKind={setKind}
                onExample={tryExample}
            />
            <Tools
                dock={narrow}
                touch={touch}
                state={{ diving, loading, saving, sharing: !!share }}
                actions={actions}
            />
            <Depth depth={depth} rate={rate} diving={diving} touch={touch} cameraRef={cameraRef} onStop={stopDive} />
            {share && <Share share={share} onRetry={openShare} onClose={closeShare} />}
            <Toast note={note} onDone={clearNote} />
            <Help open={helping} touch={touch} onClose={() => setHelping(false)} />
        </div>
    );
}
