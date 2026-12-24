import React, { useEffect, useRef, useState } from 'react';
import { BsDice5, BsInfinity } from 'react-icons/bs';
import { FiDownload, FiHelpCircle, FiHome, FiMaximize, FiMinimize, FiShare2, FiSliders, FiZoomIn, FiZoomOut } from 'react-icons/fi';
import { Spinner, Tool } from './parts.jsx';

const HOLD_DELAY = 220;          // ms before a press becomes a hold

/** A press takes a step; holding keeps going until let go. */
function HoldTool({ onStep, onHold, onRelease, ...rest }) {
    const timer = useRef(0), held = useRef(false);
    const release = () => { clearTimeout(timer.current); if (held.current) onRelease(); };
    useEffect(() => () => clearTimeout(timer.current), []);
    return (
        <Tool
            {...rest}
            onPointerDown={(e) => { if (e.button) return; held.current = false; clearTimeout(timer.current); timer.current = setTimeout(() => { held.current = true; onHold(); }, HOLD_DELAY); }}
            onPointerUp={release} onPointerLeave={release} onPointerCancel={release} onContextMenu={(e) => e.preventDefault()}
            onClick={() => { if (held.current) held.current = false; else onStep(); }}
        />
    );
}

function useFullscreen() {
    const [on, setOn] = useState(!!document.fullscreenElement);
    useEffect(() => {
        const changed = () => setOn(!!document.fullscreenElement);
        document.addEventListener('fullscreenchange', changed);
        return () => document.removeEventListener('fullscreenchange', changed);
    }, []);
    return on;
}
export const toggleFullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.())?.catch(() => {});

/** Down the right edge, or along the bottom of a phone, within reach of a thumb. */
function Tools({ dock, touch, diving, loading, saving, sharing, onDive, onHold, onRelease, onZoom, onHome, onRandom, onShare, onSave, onHelp, onControls, shareRef }) {
    const fullscreen = useFullscreen(), S = touch ? 21 : 19;
    const dive = <Tool name={diving ? 'Stop diving' : 'Dive forever'} shortcut="Space" className="dive" aria-pressed={diving} onClick={onDive}><BsInfinity size={touch ? 27 : 23} /></Tool>;
    const random = <Tool name="Random fractal" shortcut="R" onClick={onRandom} disabled={loading}>{loading ? <Spinner /> : <BsDice5 size={S} />}</Tool>;
    const home = <Tool name="Show it whole" shortcut="0" onClick={onHome}><FiHome size={S} /></Tool>;
    const save = <Tool name="Save picture" shortcut="P" onClick={onSave} disabled={saving}>{saving ? <Spinner /> : <FiDownload size={S} />}</Tool>;
    const share = <span ref={shareRef}><Tool name="Share this spot" shortcut="S" onClick={onShare} aria-expanded={sharing}><FiShare2 size={S} /></Tool></span>;
    const help = <Tool name="What is this?" shortcut="?" onClick={onHelp}><FiHelpCircle size={S} /></Tool>;
    if (dock) return <nav className="chrome dock" aria-label="Tools" data-covers="bottom"><Tool name="Controls" onClick={onControls}><FiSliders size={S} /></Tool>{random}{home}{dive}{save}{share}{help}</nav>;
    return (
        <nav className="chrome rail" aria-label="Tools" data-covers="right">
            <div>{share}{save}{random}</div>
            <div>
                {/* fingers pinch */}
                {!touch && <HoldTool name="Zoom in" shortcut="+" onStep={() => onZoom(1)} onHold={() => onHold(1)} onRelease={onRelease}><FiZoomIn size={S} /></HoldTool>}
                {dive}
                {home}
                {!touch && <HoldTool name="Zoom out" shortcut="−" onStep={() => onZoom(-1)} onHold={() => onHold(-1)} onRelease={onRelease}><FiZoomOut size={S} /></HoldTool>}
            </div>
            <div>
                {document.fullscreenEnabled && <Tool name={fullscreen ? 'Leave full screen' : 'Full screen'} shortcut="F" onClick={toggleFullscreen}>{fullscreen ? <FiMinimize size={S} /> : <FiMaximize size={S} />}</Tool>}
                {help}
            </div>
        </nav>
    );
}

export default Tools;
