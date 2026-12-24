import { useRef, useState } from 'react';
import { FiChevronDown, FiChevronLeft, FiX } from 'react-icons/fi';
import Equation, { Formula } from './Equation.jsx';
import JuliaMap from './JuliaMap.jsx';
import Marble from './Marble.jsx';
import Palette from './Palette.jsx';
import Variable from './Variable.jsx';
import { NumberField, Segments, Slider, clamp, useKeyboard } from './parts.jsx';

const KINDS = [
    [false, 'Base fractal'],
    [true, 'Julia set'],
];
const QUALITY = [
    [25, 'Fast'],
    [50, 'Light'],
    [75, 'Balanced'],
    [Infinity, 'Sharpest'],
];
const FEWEST = 50;
const MOST = 50000;

/** The name of the place, swirling along with a dive. What's left of the panel while it's closed. */
export function Brand({ scheme, latex, onOpen }) {
    return (
        <button type="button" className="chrome brand" aria-label="Open the controls" onClick={onOpen}>
            <Marble scheme={scheme} />
            <b>JuliaScope</b>
            <Formula latex={latex} />
        </button>
    );
}

/** Lets a sheet be pulled down by its handle. Returns the handle's event handlers. */
function usePull(sheetRef, onClose) {
    const pull = useRef(null);
    const release = () => {
        if (!pull.current) return;
        const { by, since } = pull.current;
        pull.current = null;
        sheetRef.current.style.transition = '';
        sheetRef.current.style.transform = '';
        const speed = by / (performance.now() - since); // px per ms
        if (by > 90 || (by > 24 && speed > 0.5)) onClose();
    };
    return {
        onPointerDown: (e) => {
            pull.current = { from: e.clientY, since: performance.now(), by: 0 };
            e.currentTarget.setPointerCapture(e.pointerId);
            sheetRef.current.style.transition = 'none';
        },
        onPointerMove: (e) => {
            if (!pull.current) return;
            pull.current.by = Math.max(0, e.clientY - pull.current.from);
            sheetRef.current.style.transform = `translateY(${pull.current.by}px)`;
        },
        onPointerUp: release,
        onPointerCancel: release,
    };
}

function Setting({ name, value, about, children }) {
    return (
        <div className="setting">
            <h3>
                {name}
                <output>{value}</output>
            </h3>
            {children}
            <p>{about}</p>
        </div>
    );
}

function FineTuning({ fractal, patch, quality, onQuality }) {
    const [open, setOpen] = useState(false);
    const { relief, iterations, cutoff } = fractal;
    const [, qualityName] = QUALITY.find(([top]) => quality <= top);
    const setIterations = (n) => patch({ iterations: Math.round(n) });
    return (
        <section className={`tuning ${open ? 'open' : ''}`}>
            <button type="button" className="toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
                Fine tuning
                <FiChevronDown size={17} />
            </button>
            <div className="fold">
                <div>
                    <Setting name="Quality" value={qualityName} about="Turn it down if things feel slow.">
                        <Slider
                            label="Quality"
                            value={quality}
                            min={0}
                            max={100}
                            step={1}
                            text={qualityName}
                            onChange={onQuality}
                        />
                    </Setting>
                    <Setting
                        name="Relief"
                        value={`${Math.round(relief * 100)}%`}
                        about="Light from one side, so contours stand out."
                    >
                        <Slider
                            label="Relief"
                            value={relief}
                            min={0}
                            max={1}
                            step={0.01}
                            onChange={(v) => patch({ relief: v })}
                        />
                    </Setting>
                    <Setting
                        name="Iterations"
                        value={
                            <NumberField
                                label="Iterations"
                                value={iterations}
                                min={1}
                                step={50}
                                onChange={setIterations}
                            />
                        }
                        about="More fills in dark areas. Grows on its own as you zoom in."
                    >
                        <Slider
                            label="Iterations"
                            value={Math.log(clamp(iterations, FEWEST, MOST))}
                            min={Math.log(FEWEST)}
                            max={Math.log(MOST)}
                            text={String(iterations)}
                            onChange={(v) => setIterations(Number(Math.exp(v).toPrecision(2)))}
                        />
                    </Setting>
                    <Setting
                        name="Escape radius"
                        value={
                            <NumberField
                                label="Escape radius"
                                value={cutoff}
                                min={0}
                                step={1}
                                onChange={(v) => patch({ cutoff: v })}
                            />
                        }
                        about="How far out a point counts as gone for good."
                    />
                </div>
            </div>
        </section>
    );
}

/** Everything about the fractal that can be changed: down the left side, or as a sheet from the bottom of a phone. */
export default function Panel({
    open,
    sheet,
    onClose,
    fractal,
    patch,
    reading,
    error,
    scheme,
    onPreview,
    quality,
    onQuality,
    onKind,
    onExample,
}) {
    const { input, variables, julia, c, colorScheme } = fractal;
    const panel = useRef(null);
    const pull = usePull(panel, onClose);
    const keyboard = useKeyboard();
    const setVariable = (name, value) => patch((f) => ({ variables: { ...f.variables, [name]: value } }));
    const deleteVariable = (name) =>
        patch((f) => ({
            variables: Object.fromEntries(Object.entries(f.variables).filter(([other]) => other !== name)),
        }));

    return (
        <aside
            ref={panel}
            className={`chrome panel ${sheet ? 'sheet' : ''} ${open ? 'open' : ''}`}
            data-covers={open ? (sheet ? 'bottom' : 'left') : undefined}
            inert={open ? undefined : ''}
            aria-label="Controls"
            style={{ '--keyboard': `${keyboard}px` }}
        >
            {sheet ? (
                <header {...pull}>
                    <span className="grip" />
                    <button
                        type="button"
                        aria-label="Close the controls"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={onClose}
                    >
                        <FiX size={20} />
                    </button>
                </header>
            ) : (
                <header>
                    <Marble scheme={scheme} />
                    <b>JuliaScope</b>
                    <button type="button" aria-label="Close the controls" onClick={onClose}>
                        <FiChevronLeft size={20} />
                    </button>
                </header>
            )}
            <div className="scroll">
                <Equation latex={input} error={error} patch={patch} onExample={onExample} />
                <section>
                    <Segments label="Kind of fractal" value={julia} options={KINDS} onChange={onKind} />
                    {julia && reading && <JuliaMap reading={reading} c={c} patch={patch} />}
                </section>
                {Object.keys(variables).length > 0 && (
                    <section className="variables">
                        {Object.entries(variables).map(([name, variable]) => (
                            <Variable
                                key={name}
                                name={name}
                                variable={variable}
                                onChange={(v) => setVariable(name, v)}
                                onDelete={() => deleteVariable(name)}
                            />
                        ))}
                    </section>
                )}
                <Palette value={colorScheme} patch={patch} onPreview={onPreview} />
                <FineTuning fractal={fractal} patch={patch} quality={quality} onQuality={onQuality} />
            </div>
        </aside>
    );
}
