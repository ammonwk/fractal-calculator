import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import FractalCanvas from './FractalCanvas/FractalCanvas';
import Controls from './Controls/Controls';
import TopBar from './Controls/TopBar';
import InfoButton from './Controls/InfoButton';
import ZoomReadout from './Controls/ZoomReadout';
import { saveFractalState } from './services/FractalService';
import ShareModal from './Controls/ShareModal';
import RightSideBar from './Controls/RightSideBar';
import { HOME_VIEW, readFormula, restForDive, restored, savedView } from '../fractal.js';

// Past this depth (octaves) an animating variable would whip the picture around, so zooming pauses it.
const CALM_DEPTH = 3;
const GLIDE = 1100;              // ms for a playing variable to come to rest when a dive starts

function FractalEditor({ initial: saved, onLoadFractal }) {
    const [initial] = useState(() => restored(saved));      // each fractal gets an editor of its own
    const [input, setInput] = useState(initial.input);
    const [variables, setVariables] = useState(initial.variables || {});
    const [iterations, setIterations] = useState(Number(initial.iterations) || 500);
    const [cutoff, setCutoff] = useState(Number(initial.cutoff) || 100);
    const [colorScheme, setColorScheme] = useState(initial.colorScheme || 'Rainbow');
    const [relief, setRelief] = useState(initial.relief ?? 0.6);
    const [graphicsQuality, setGraphicsQuality] = useState(70);
    const [isJuliaSet, setIsJuliaSet] = useState(!!initial.inJuliaSetMode);
    const [juliaParam, setJuliaParam] = useState(initial.juliaParam || { x: 0, y: 0 });
    const [share, setShare] = useState(null);
    const [depth, setDepth] = useState(savedView(initial).zoom);
    const [diving, setDiving] = useState(false);
    const engineRef = useRef(null);
    const gesturesRef = useRef(null);
    const wasShallow = useRef(true);

    // The last formula that made sense stays on screen while a new one is being typed.
    const lastGood = useRef(null);
    const { reading, error } = useMemo(() => {
        try {
            lastGood.current = { ...readFormula(input, variables, initial), input, variables };
            return { reading: lastGood.current, error: null };
        } catch (e) {
            const missing = e.message.match(/^Invalid variable '([^']+)'/);
            return { reading: lastGood.current, error: missing ? { message: `No variable "${missing[1]}" has been declared.`, variableName: missing[1] } : { message: e.message } };
        }
    }, [input, variables, initial]);

    const animating = Object.values(variables).some((v) => v.isPlaying);
    const formula = useMemo(() => reading && {
        ...reading, julia: isJuliaSet, c: [juliaParam.x, juliaParam.y], iterations, cutoff, animating,
    }, [reading, isJuliaSet, juliaParam, iterations, cutoff, animating]);

    const pauseVariables = useCallback(() => {
        setVariables((vars) => (Object.values(vars).some((v) => v.isPlaying) ? Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, { ...v, isPlaying: false }])) : vars));
    }, []);

    const handleView = useCallback((engine) => {
        const { zoom } = engine.view, shallow = zoom < CALM_DEPTH;
        setDepth(zoom);
        if (wasShallow.current && !shallow) pauseVariables();
        wasShallow.current = shallow;
    }, [pauseVariables]);

    const handleReady = useCallback((engine, gestures) => {
        engineRef.current = engine;
        gesturesRef.current = gestures;
        if (import.meta.env.DEV) Object.assign(window, { engine, gestures });
    }, []);

    // A dive picks its way by looking ahead, which takes a formula that holds still.
    const latest = useRef(null);
    latest.current = { input, variables, isJuliaSet };
    const gliding = useRef(0);
    const settleVariables = useCallback(() => {
        const { input: latex, variables: now, isJuliaSet: julia } = latest.current, [goal] = Object.entries(julia ? {} : restForDive(latex, now));
        pauseVariables();
        if (!goal) return;
        const [name, to] = goal, from = Number(now[name].value) || 0, start = performance.now();
        const step = () => {
            const t = Math.min(1, (performance.now() - start) / GLIDE), value = t < 1 ? from + (to - from) * t * t * (3 - 2 * t) : to;
            setVariables((vars) => (vars[name] ? { ...vars, [name]: { ...vars[name], value } } : vars));
            if (t < 1) gliding.current = requestAnimationFrame(step);
        };
        step();
    }, [pauseVariables]);
    useEffect(() => () => cancelAnimationFrame(gliding.current), []);

    const setDive = useCallback((rate, holding = false) => {
        if (rate > 0 && !holding) settleVariables();
        gesturesRef.current?.setDrive(rate);
        setDiving(rate !== 0);
    }, [settleVariables]);

    const resetView = () => {
        setDive(0);
        gesturesRef.current?.stop();
        engineRef.current?.setView(HOME_VIEW.x, HOME_VIEW.y, HOME_VIEW.zoom);
        setDepth(HOME_VIEW.zoom);
        wasShallow.current = true;
    };

    const handleShare = async () => {
        const { view } = engineRef.current, [x, y] = view.toDoubles();
        try {
            const id = await saveFractalState({
                // what's on screen, which isn't what's in the box while that's half typed
                input: reading.input, variables: reading.variables, legacyTan: reading.legacyTan,
                iterations, cutoff, colorScheme, relief, juliaParam,
                inJuliaSetMode: isJuliaSet,
                view: { ...view.toStrings(), zoom: view.zoom },
                // readable by versions of the site from before deep zoom
                zoom: 2 ** Math.min(100, view.zoom), offset: { x: -x, y: -y },
            });
            setShare(`${window.location.origin}/share/${id}`);
        } catch (e) {
            console.error('Error saving fractal', e);
        }
    };

    useEffect(() => {
        // a click or drag on the picture ends a continuous zoom
        const canvas = engineRef.current?.canvas;
        const end = () => setDive(0);
        canvas?.addEventListener('pointerdown', end);
        return () => canvas?.removeEventListener('pointerdown', end);
    }, [setDive]);

    return (
        <div className="relative-container">
            <TopBar />
            <div className="canvas-container">
                <FractalCanvas
                    formula={formula}
                    initialView={savedView(initial)}
                    colorScheme={colorScheme}
                    relief={relief}
                    quality={0.5 + (graphicsQuality / 100) * 0.72}
                    inJuliaSetMode={isJuliaSet}
                    juliaParam={juliaParam}
                    setJuliaParam={setJuliaParam}
                    onReady={handleReady}
                    onView={handleView}
                />
            </div>
            <Controls
                latexInput={input}
                setLatexInput={setInput}
                error={error}
                iterations={iterations}
                onIterationsChange={setIterations}
                cutoff={cutoff}
                onCutoffChange={setCutoff}
                colorScheme={colorScheme}
                onColorSchemeChange={setColorScheme}
                variables={variables}
                onVariableChange={(name, value) => setVariables((prev) => ({ ...prev, [name]: value }))}
                onVariableDelete={(name) => setVariables(({ [name]: _, ...rest }) => rest)}
                onNewVariable={(name) => setVariables((prev) => ({
                    ...prev,
                    [name]: { value: 1, min: 1, max: 3, step: 0.001, animationMode: 'none', isPlaying: false, playMode: 'loop', speed: 60, isExpanded: false },
                }))}
                relief={relief}
                setRelief={setRelief}
                graphicsQuality={graphicsQuality}
                setGraphicsQuality={setGraphicsQuality}
                isJuliaSet={isJuliaSet}
                handleToggleChange={() => setIsJuliaSet((prev) => !prev)}
                onLoadFractal={onLoadFractal}
            />
            <RightSideBar
                onShare={handleShare}
                onCapture={() => engineRef.current?.capture()}
                onResetView={resetView}
                onZoom={(octaves) => gesturesRef.current?.zoom(octaves, [0, 0])}
                onDive={setDive}
                diving={diving}
                onLoadFractal={onLoadFractal}
            />
            <ZoomReadout octaves={depth} diving={diving} />
            {share && (
                <ShareModal shareUrl={share} onClose={() => setShare(null)} initialPosition={{ x: window.innerWidth - 300, y: 60 }} />
            )}
            <InfoButton />
        </div>
    );
}

export default FractalEditor;
