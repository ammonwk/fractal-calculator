import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import FractalCanvas from './FractalCanvas/FractalCanvas';
import { plainSight, wholeView } from './FractalCanvas/sight.js';
import { saveFractalState } from './services/FractalService';
import Depth, { RATES } from './ui/Depth.jsx';
import Help from './ui/Help.jsx';
import Panel, { Brand } from './ui/Panel.jsx';
import Share from './ui/Share.jsx';
import Tools, { toggleFullscreen } from './ui/Tools.jsx';
import { paintMarbles } from './ui/marbles.js';
import { savePicture, thumbnail } from './ui/picture.js';
import { Signal, Toast, clamp, useMedia } from './ui/parts.jsx';
import { useIdle } from './ui/idle.js';
import { readFormula, restForDive, restored, savedView } from '../fractal.js';
import { NEW_VARIABLE, advance, number } from '../variables.js';
import './ui/ui.css';

// Past this depth (octaves) an animating variable would whip the picture around, so zooming pauses it.
const CALM_DEPTH = 3;
const GLIDE = 1100;              // ms for a playing variable to come to rest when a dive starts
const DIVE_RATE = 1, HOLD_RATE = 1.6;    // octaves per second
const LIVELY = { x: -0.7269, y: 0.1889 };        // a point whose Julia set is worth a first look, unlike that of 0
const HINTED = 'juliascope.zoomed';

const opened = (saved) => {
    const f = restored(saved);
    return {
        source: f, input: f.input, variables: f.variables || {}, iterations: Number(f.iterations) || 500, cutoff: Number(f.cutoff) || 100,
        colorScheme: f.colorScheme || 'Rainbow', relief: f.relief ?? 0.6, julia: !!f.inJuliaSetMode, c: f.juliaParam || { x: 0, y: 0 },
    };
};
/** Where a saved fractal was looked at from, or null to show it whole. `framed` views are about the middle of what was in plain sight, older ones about the middle of the window. */
const startView = (f) => (f.view || f.zoom ? { ...savedView(f), framed: f.framed } : null);
const paused = (variables) => (Object.values(variables).some((v) => v.isPlaying) ? Object.fromEntries(Object.entries(variables).map(([k, v]) => [k, { ...v, isPlaying: false }])) : variables);

function useZoomHint(depth) {
    const [hint, setHint] = useState(() => { try { return !localStorage.getItem(HINTED); } catch { return false; } });
    useEffect(() => {
        if (!hint) return undefined;
        const from = depth.get();
        return depth.subscribe(() => { if (depth.get() > from + 0.6) { setHint(false); try { localStorage.setItem(HINTED, '1'); } catch { /* private browsing */ } } });
    }, [hint, depth]);
    return hint;
}

function FractalEditor({ fractal, loading, problem, onRandom }) {
    const [state, setState] = useState(() => opened(fractal));
    const patch = useCallback((fields) => setState((now) => ({ ...now, ...(typeof fields === 'function' ? fields(now) : fields) })), []);
    const { source, input, variables, iterations, cutoff, relief, julia, c } = state;
    const [preview, setPreview] = useState(null);        // the palette being pointed at
    const [quality, setQuality] = useState(70);
    const scheme = preview || state.colorScheme;

    const narrow = useMedia('(max-width: 700px)'), low = useMedia('(max-height: 520px)'), touch = useMedia('(hover: none)');
    const compact = narrow || low;
    const [open, setOpen] = useState(() => !compact);    // on a phone the picture comes first
    const [hidden, setHidden] = useState(false);
    const [diving, setDiving] = useState(false);
    const [helping, setHelping] = useState(false);
    const [share, setShare] = useState(null);
    const [saving, setSaving] = useState(false);
    const [note, setNote] = useState(null);
    const [depth] = useState(() => new Signal(0)), [rate] = useState(() => new Signal(DIVE_RATE));
    const hint = useZoomHint(depth);
    const idle = useIdle(!!share || helping || (narrow && open)), bare = hidden || idle;

    const engineRef = useRef(null), gesturesRef = useRef(null), veilRef = useRef(null), shareRef = useRef(null);
    const views = useRef({});                            // where the other kind of fractal was left
    const wasShallow = useRef(true);
    const latest = useRef(null);
    latest.current = { ...state, open };

    // The last formula that made sense stays on screen while a new one is being typed.
    const lastGood = useRef(null);
    const { reading, error } = useMemo(() => {
        try {
            lastGood.current = { ...readFormula(input, variables, source), input, variables };
            return { reading: lastGood.current, error: null };
        } catch (e) {
            const [, variableName] = e.message.match(/^Invalid variable '([^']+)'/) || [];
            return { reading: lastGood.current, error: { message: e.message.replace(/^Error: /, ''), variableName } };
        }
    }, [input, variables, source]);

    const animating = Object.values(variables).some((v) => v.isPlaying);
    const formula = useMemo(() => reading && { ...reading, julia, c: [c.x, c.y], iterations, cutoff, animating }, [reading, julia, c, iterations, cutoff, animating]);

    useEffect(() => {
        if (!animating) return undefined;
        let raf = 0, last = performance.now();
        const step = (now) => {
            const seconds = clamp((now - last) / 1000, 0, 0.1);
            last = now;
            patch((s) => ({ variables: Object.fromEntries(Object.entries(s.variables).map(([k, v]) => [k, v.isPlaying ? advance(v, seconds) : v])) }));
            raf = requestAnimationFrame(step);
        };
        raf = requestAnimationFrame(step);
        return () => cancelAnimationFrame(raf);
    }, [animating, patch]);

    // ---- moving around ----

    const pauseVariables = useCallback(() => patch((s) => ({ variables: paused(s.variables) })), [patch]);

    const handleView = useCallback((engine) => {
        const { zoom } = engine.view, shallow = zoom < CALM_DEPTH;
        depth.set(zoom);
        if (wasShallow.current && !shallow) pauseVariables();
        wasShallow.current = shallow;
    }, [depth, pauseVariables]);

    /** Goes to a view, or without one, to the whole fractal. */
    const goTo = useCallback((view, kind) => {
        const engine = engineRef.current, to = view || wholeView(engine.canvas, kind);
        gesturesRef.current.stop();
        engine.setView(to.x, to.y, to.zoom);
        if (view?.framed) { const { x, y } = plainSight(engine.canvas); engine.view.pan(x, y); }
        wasShallow.current = to.zoom < CALM_DEPTH;
    }, []);

    const handleReady = useCallback((engine, gestures, veil) => {
        engineRef.current = engine;
        gesturesRef.current = gestures;
        veilRef.current = veil;
        setDiving(false);
        paintMarbles(engine.gl);
        if (import.meta.env.DEV) Object.assign(window, { engine, gestures });
    }, []);

    // A dive picks its way by looking ahead, which takes a formula that holds still.
    const gliding = useRef(0);
    useEffect(() => () => cancelAnimationFrame(gliding.current), []);
    const settleVariables = useCallback(() => {
        const { input: latex, variables: now, julia: kind } = latest.current, [goal] = Object.entries(kind ? {} : restForDive(latex, now));
        pauseVariables();
        if (!goal) return;
        const [name, to] = goal, from = number(now[name].value), began = performance.now();
        const step = () => {
            const t = Math.min(1, (performance.now() - began) / GLIDE), value = t < 1 ? from + (to - from) * t * t * (3 - 2 * t) : to;
            patch((s) => (s.variables[name] ? { variables: { ...s.variables, [name]: { ...s.variables[name], value } } } : {}));
            if (t < 1) gliding.current = requestAnimationFrame(step);
        };
        step();
    }, [patch, pauseVariables]);

    const stopDive = useCallback(() => { gesturesRef.current?.setDrive(0); setDiving(false); }, []);
    const toggleDive = useCallback(() => {
        if (diving) { stopDive(); return; }
        settleVariables();
        rate.set(DIVE_RATE);
        gesturesRef.current?.setDrive(DIVE_RATE);
        setDiving(true);
        if (narrow) setOpen(false);
    }, [diving, stopDive, settleVariables, rate, narrow]);
    useEffect(() => {
        if (!diving) return undefined;
        const off = rate.subscribe(() => gesturesRef.current?.setDrive(rate.get()));
        // While diving, scrolling sets the pace instead of zooming.
        const wheel = (e) => { e.preventDefault(); e.stopPropagation(); rate.set(clamp(rate.get() * 2 ** (-e.deltaY / 500), ...RATES)); };
        window.addEventListener('wheel', wheel, { passive: false, capture: true });
        return () => { off(); window.removeEventListener('wheel', wheel, { capture: true }); };
    }, [diving, rate]);

    const showWhole = useCallback(() => { stopDive(); veilRef.current?.crossfade(() => goTo(null, latest.current.julia)); }, [stopDive, goTo]);

    // Opening or closing the panel moves the picture over, so that its middle stays in the middle.
    const sight = useRef(null);
    useEffect(() => {
        const engine = engineRef.current;
        if (!engine || diving) { sight.current = null; return; }
        const now = plainSight(engine.canvas), before = sight.current;
        sight.current = now;
        if (before) gesturesRef.current.shift(now.x - before.x, now.y - before.y);
    }, [open, narrow, diving]);

    // ---- what to look at ----

    const load = useCallback((next) => {
        stopDive();
        cancelAnimationFrame(gliding.current);
        views.current = {};
        setShare(null);
        veilRef.current.crossfade(() => { setState(opened(next)); goTo(startView(next), !!next.inJuliaSetMode); });
    }, [stopDive, goTo]);
    const start = useRef(fractal);
    useEffect(() => { if (start.current !== fractal) { start.current = fractal; load(fractal); } }, [fractal, load]);

    /** Each kind keeps its own view. A Julia set belongs to a point, so coming from up close it's the one being looked at. */
    const setKind = useCallback((kind) => {
        const engine = engineRef.current, now = latest.current;
        if (kind === now.julia || !engine) return;
        const { view } = engine, fields = { julia: kind };
        stopDive();
        views.current[now.julia] = { ...view.toStrings(), zoom: view.zoom };
        if (kind && (view.zoom > 2.5 || (!now.c.x && !now.c.y))) {
            const { x, y } = plainSight(engine.canvas), [cx, cy] = view.toDoubles(), k = 2 ** -view.density;
            fields.c = view.zoom > 2.5 ? { x: cx + x * k, y: cy - y * k } : LIVELY;
            delete views.current[true];
        }
        veilRef.current.crossfade(() => { patch(fields); goTo(views.current[kind], kind); });
    }, [patch, stopDive, goTo]);

    const tryExample = useCallback((latex) => {
        stopDive();
        views.current = {};
        document.activeElement?.blur();              // that's what they wanted, so out of the way
        veilRef.current?.crossfade(() => { patch({ input: latex, julia: false }); goTo(null, false); });
    }, [patch, stopDive, goTo]);

    const onPatch = useMemo(() => Object.fromEntries(['input', 'iterations', 'cutoff', 'colorScheme', 'relief', 'c'].map((key) => [key, (value) => patch({ [key]: value })])), [patch]);
    const setVariable = useCallback((name, value) => patch((s) => ({ variables: { ...s.variables, [name]: value } })), [patch]);
    const deleteVariable = useCallback((name) => patch((s) => { const { [name]: _, ...rest } = s.variables; return { variables: rest }; }), [patch]);
    const addVariable = useCallback((name) => setVariable(name, NEW_VARIABLE), [setVariable]);

    // ---- taking it away ----

    const shared = useRef({});
    const makeLink = async () => {
        const engine = engineRef.current;
        if (!engine?.scene || !reading) return;
        const { x, y } = plainSight(engine.canvas), view = engine.view.copy();
        view.pan(-x, -y);
        const [cx, cy] = view.toDoubles();
        const saved = {
            // what's on screen, which isn't what's in the box while that's half typed
            input: reading.input, variables: reading.variables, legacyTan: reading.legacyTan,
            iterations, cutoff, colorScheme: state.colorScheme, relief, juliaParam: c, inJuliaSetMode: julia,
            view: { ...view.toStrings(), zoom: view.zoom }, framed: true,
            // readable by versions of the site from before deep zoom
            zoom: 2 ** Math.min(100, view.zoom), offset: { x: -cx, y: -cy },
        };
        const key = JSON.stringify(saved), picture = thumbnail(engine, 512, 300);
        if (shared.current.key === key) { setShare({ picture, url: shared.current.url }); return; }
        setShare({ picture });
        try {
            const url = `${window.location.origin}/share/${await saveFractalState(saved)}`;
            shared.current = { key, url };
            setShare((now) => now && { ...now, url });
        } catch (e) {
            console.error('Error saving fractal', e);
            setShare((now) => now && { ...now, problem: true });
        }
    };
    const toggleShare = () => { if (share) setShare(null); else makeLink(); };
    const closeShare = useCallback(() => setShare(null), []);

    const save = async () => {
        if (saving || !engineRef.current?.scene) return;
        setSaving(true);
        if (!touch) setNote({ text: 'Naming your picture…', busy: true });
        try {
            const name = await savePicture(engineRef.current, touch);
            setNote(name && !touch ? { text: <>Saved as <b>{name}</b></> } : null);
        } catch (e) {
            console.error('Error saving picture', e);
            setNote({ text: 'The picture couldn’t be saved. Try again in a moment.', problem: true });
        }
        setSaving(false);
    };
    const hushed = useCallback(() => setNote(null), []);
    useEffect(() => { if (problem) setNote({ ...problem, problem: true }); }, [problem]);

    /** The middle of what's in plain sight, in canvas pixels. */
    const middle = () => { const { x, y } = plainSight(engineRef.current.canvas); return [x, y]; };

    // ---- keyboard ----

    const keys = useRef(null);
    keys.current = {
        ' ': toggleDive, 0: showWhole, r: () => { if (!loading) onRandom(); }, j: () => setKind(!julia), s: toggleShare, p: save, f: toggleFullscreen, '?': () => setHelping(true),
        h: () => { setHidden(!hidden); if (!hidden && !touch) setNote({ text: <>Press <kbd>H</kbd> to bring the controls back</> }); },
        escape: () => { if (diving) stopDive(); else if (share) setShare(null); else setHidden(false); },
    };
    useEffect(() => {
        const press = (e) => {
            const el = document.activeElement, act = keys.current[e.key.toLowerCase()];
            if (!act || e.repeat || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
            if (e.key !== 'Escape' && el && (el.isContentEditable || el.matches('textarea, select, input:not([type=range]):not([type=radio])') || (e.key === ' ' && el.matches('button, a')))) return;
            e.preventDefault();
            act();
        };
        // What was clicked shouldn't keep the keyboard, or the space bar would press it again. (A click by keyboard has no detail.)
        const clicked = (e) => { if (e.detail && document.activeElement?.matches('button, input[type=radio]')) document.activeElement.blur(); };
        window.addEventListener('keydown', press);
        window.addEventListener('click', clicked);
        return () => { window.removeEventListener('keydown', press); window.removeEventListener('click', clicked); };
    }, []);

    return (
        <div className={`app ${bare ? 'bare' : ''} ${diving ? 'diving' : ''} ${compact ? 'compact' : ''} ${narrow ? 'narrow' : 'wide'} ${open ? 'opened' : ''}`}>
            <FractalCanvas
                formula={formula} initialView={startView(fractal)} colorScheme={scheme} relief={relief} quality={0.5 + (quality / 100) * 0.72}
                onReady={handleReady} onView={handleView} onGrab={() => { stopDive(); if (touch) setHidden(false); }}
            />
            {!open && <Brand scheme={scheme} latex={reading?.input ?? input} onOpen={() => setOpen(true)} />}
            <Panel
                open={open} sheet={narrow} onClose={() => setOpen(false)} scheme={scheme}
                state={state} reading={reading} error={error} quality={quality} onQuality={setQuality} onPatch={onPatch} onPreview={setPreview}
                onKind={setKind} onExample={tryExample} onVariable={setVariable} onVariableDelete={deleteVariable} onNewVariable={addVariable}
            />
            <Tools
                dock={narrow} touch={touch} diving={diving} loading={loading} saving={saving} sharing={!!share} shareRef={shareRef}
                onDive={toggleDive} onHold={(way) => { stopDive(); gesturesRef.current.setDrive(way * HOLD_RATE, middle()); }} onRelease={() => gesturesRef.current?.setDrive(0)}
                onZoom={(way) => { stopDive(); gesturesRef.current.zoom(way * 0.8, middle()); }}
                onHome={showWhole} onRandom={onRandom} onShare={toggleShare} onSave={save} onHelp={() => setHelping(true)} onControls={() => setOpen(true)}
            />
            <Depth depth={depth} rate={rate} diving={diving} touch={touch} hint={hint} engineRef={engineRef} onStop={stopDive} />
            {share && <Share share={share} anchor={shareRef} onRetry={() => { setShare(null); makeLink(); }} onClose={closeShare} />}
            <Toast note={note} onDone={hushed} />
            <Help open={helping} touch={touch} onClose={() => setHelping(false)} />
        </div>
    );
}

export default FractalEditor;
