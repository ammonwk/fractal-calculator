import React, { useRef, useState } from 'react';
import { FiChevronDown, FiChevronLeft, FiX } from 'react-icons/fi';
import Equation, { Formula } from './Equation.jsx';
import JuliaMap from './JuliaMap.jsx';
import Marble from './Marble.jsx';
import Palette from './Palette.jsx';
import Variable from './Variable.jsx';
import { NumberField, Segments, Slider, clamp, useKeyboard } from './parts.jsx';

const KINDS = [[false, 'Base fractal'], [true, 'Julia set']];
const QUALITY = [[25, 'Fast'], [50, 'Light'], [75, 'Balanced'], [Infinity, 'Sharpest']];
const FEWEST = 50, MOST = 50000;

/** The name of the place, swirling along with a dive. What's left of the panel while it's closed. */
export function Brand({ scheme, latex, onOpen }) {
    return (
        <button type="button" className="chrome brand" aria-label="Open the controls" onClick={onOpen}>
            <Marble scheme={scheme} /><b>JuliaScope</b><Formula latex={latex} />
        </button>
    );
}

function Setting({ name, value, about, children }) {
    return <div className="setting"><h3>{name}<output>{value}</output></h3>{children}<p>{about}</p></div>;
}

function Panel({ open, sheet, covers, onClose, scheme, state, reading, error, quality, onPatch, onKind, onExample, onVariable, onVariableDelete, onNewVariable, onPreview, onQuality }) {
    const [tuning, setTuning] = useState(false);
    const keyboard = useKeyboard();
    const { input, variables, julia, c, colorScheme, iterations, relief, cutoff } = state;

    // A sheet can be pulled down by its top.
    const panel = useRef(null), pull = useRef(null);
    const grab = (e) => { pull.current = { y: e.clientY, at: performance.now(), by: 0 }; e.currentTarget.setPointerCapture(e.pointerId); panel.current.style.transition = 'none'; };
    const drag = (e) => { if (pull.current) { pull.current.by = Math.max(0, e.clientY - pull.current.y); panel.current.style.transform = `translateY(${pull.current.by}px)`; } };
    const drop = () => {
        if (!pull.current) return;
        const { by, at } = pull.current;
        pull.current = null;
        panel.current.style.transition = panel.current.style.transform = '';
        if (by > 90 || (by > 24 && by / (performance.now() - at) > 0.5)) onClose();
    };

    return (
        <aside ref={panel} className={`chrome panel ${sheet ? 'sheet' : ''} ${open ? 'open' : ''}`} data-covers={covers ? (sheet ? 'bottom' : 'left') : undefined} inert={open ? undefined : ''} aria-label="Controls" style={{ '--keyboard': `${keyboard}px` }}>
            {sheet
                ? <header onPointerDown={grab} onPointerMove={drag} onPointerUp={drop} onPointerCancel={drop}><span className="grip" /><button type="button" aria-label="Close the controls" onPointerDown={(e) => e.stopPropagation()} onClick={onClose}><FiX size={20} /></button></header>
                : <header><Marble scheme={scheme} /><b>JuliaScope</b><button type="button" aria-label="Close the controls" onClick={onClose}><FiChevronLeft size={20} /></button></header>}
            <div className="scroll">
                <Equation latex={input} onChange={onPatch.input} onExample={onExample} error={error} onNewVariable={onNewVariable} />
                <section>
                    <Segments label="Kind of fractal" value={julia} options={KINDS} onChange={onKind} />
                    {julia && reading && <JuliaMap reading={reading} c={c} onChange={onPatch.c} />}
                </section>
                {Object.keys(variables).length > 0 && (
                    <section className="variables">
                        {Object.keys(variables).map((name) => <Variable key={name} name={name} variable={variables[name]} onChange={onVariable} onDelete={onVariableDelete} />)}
                    </section>
                )}
                <Palette value={colorScheme} onChange={onPatch.colorScheme} onPreview={onPreview} />
                <section className={`tuning ${tuning ? 'open' : ''}`}>
                    <button type="button" className="toggle" aria-expanded={tuning} onClick={() => setTuning(!tuning)}>Fine tuning<FiChevronDown size={17} /></button>
                    <div className="fold">
                        <div>
                            <Setting name="Quality" value={QUALITY.find(([top]) => quality <= top)[1]} about="Turn it down if things feel slow.">
                                <Slider label="Quality" value={quality} min={0} max={100} step={1} text={QUALITY.find(([top]) => quality <= top)[1]} onChange={onQuality} />
                            </Setting>
                            <Setting name="Relief" value={`${Math.round(relief * 100)}%`} about="Light from one side, so contours stand out.">
                                <Slider label="Relief" value={relief} min={0} max={1} step={0.01} onChange={onPatch.relief} />
                            </Setting>
                            <Setting name="Iterations" value={<NumberField label="Iterations" value={iterations} min={1} step={50} onChange={(v) => onPatch.iterations(Math.round(v))} />} about="More fills in dark areas. Grows on its own as you zoom in.">
                                <Slider label="Iterations" value={Math.log(clamp(iterations, FEWEST, MOST))} min={Math.log(FEWEST)} max={Math.log(MOST)} text={String(iterations)} onChange={(v) => onPatch.iterations(Number(Math.exp(v).toPrecision(2)))} />
                            </Setting>
                            <Setting name="Escape radius" value={<NumberField label="Escape radius" value={cutoff} min={0} step={1} onChange={onPatch.cutoff} />} about="How far out a point counts as gone for good." />
                        </div>
                    </div>
                </section>
            </div>
        </aside>
    );
}

export default Panel;
