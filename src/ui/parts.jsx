// The small pieces everything else is made of.
import { useEffect, useState, useSyncExternalStore } from 'react';

export const clamp = (v, low, high) => Math.max(low, Math.min(high, v));

const queries = new Map();
const mediaQuery = (query) => {
    if (!queries.has(query)) queries.set(query, window.matchMedia(query));
    return queries.get(query);
};

export function useMedia(query) {
    return useSyncExternalStore(
        (changed) => {
            const m = mediaQuery(query);
            m.addEventListener('change', changed);
            return () => m.removeEventListener('change', changed);
        },
        () => mediaQuery(query).matches,
    );
}

/** How much of the bottom of the window a phone's keyboard covers, in pixels. The layout isn't told about it. */
export function useKeyboard() {
    const [covered, setCovered] = useState(0);
    useEffect(() => {
        const v = window.visualViewport;
        if (!v) return undefined;
        // only when it changes: asking makes the browser work out the whole layout first
        const measure = () => {
            const gap = v.scale < 1.05 ? Math.round(window.innerHeight - v.height - v.offsetTop) : 0;
            setCovered(gap > 80 ? gap : 0);
        };
        v.addEventListener('resize', measure);
        v.addEventListener('scroll', measure);
        return () => {
            v.removeEventListener('resize', measure);
            v.removeEventListener('scroll', measure);
        };
    }, []);
    return covered;
}

/** A value that changes too often for React state: only what subscribes to it re-renders. */
export class Signal {
    constructor(value) {
        this.value = value;
        this.listeners = new Set();
    }
    set(value) {
        if (value !== this.value) {
            this.value = value;
            this.listeners.forEach((f) => f());
        }
    }
    subscribe = (f) => {
        this.listeners.add(f);
        return () => this.listeners.delete(f);
    };
    get = () => this.value;
}
export const useSignal = (signal) => useSyncExternalStore(signal.subscribe, signal.get);

export function Slider({ label, value, min, max, step = 'any', onChange, text }) {
    const at = max > min ? clamp((value - min) / (max - min), 0, 1) : 0;
    return (
        <input
            type="range"
            className="slider"
            aria-label={label}
            aria-valuetext={text}
            min={min}
            max={max}
            step={step}
            value={value}
            style={{ '--at': at }}
            onChange={(e) => onChange(Number(e.target.value))}
        />
    );
}

/** A number to type into. What's typed takes effect as soon as it makes sense, and is tidied up on leaving. */
export function NumberField({
    label,
    value,
    shown,
    onChange,
    min = -Infinity,
    max = Infinity,
    step = 1,
    className = '',
}) {
    const [draft, setDraft] = useState(null);
    const nudge = (by) => {
        setDraft(null);
        onChange(clamp(Number((Number(value) + by).toPrecision(12)), min, max));
    };
    return (
        <input
            type="text"
            inputMode={min < 0 ? 'text' : 'decimal'}
            autoComplete="off"
            spellCheck="false"
            className={`number ${className}`}
            aria-label={label}
            value={draft ?? shown ?? String(Number(Number(value).toPrecision(8)))}
            onFocus={(e) => e.target.select()}
            onBlur={() => setDraft(null)}
            onChange={(e) => {
                const text = e.target.value.replace(',', '.').replace('−', '-');
                const n = Number(text);
                setDraft(e.target.value);
                if (text.trim() && Number.isFinite(n) && n >= min && n <= max) onChange(n);
            }}
            onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                const way = { ArrowUp: 1, ArrowDown: -1 }[e.key];
                if (way) {
                    e.preventDefault();
                    nudge(way * step * (e.shiftKey ? 10 : 1));
                }
            }}
        />
    );
}

/** A choice between a few things, all in view. options: [value, label][] */
export function Segments({ label, value, options, onChange }) {
    const at = options.findIndex(([v]) => v === value);
    return (
        <div
            className="segments"
            role="radiogroup"
            aria-label={label}
            style={{ '--n': options.length, '--at': Math.max(0, at) }}
        >
            {options.map(([v, name]) => (
                <label key={String(v)}>
                    <input type="radio" name={label} checked={v === value} onChange={() => onChange(v)} />
                    <span>{name}</span>
                </label>
            ))}
        </div>
    );
}

/** An icon that does something. Its name shows on hover, with the key that does the same. */
export function Tool({ name, shortcut, className = '', children, ...rest }) {
    return (
        <button type="button" className={`tool ${className}`} aria-label={name} {...rest}>
            {children}
            <span className="tip" aria-hidden="true">
                {name}
                {shortcut && <kbd>{shortcut}</kbd>}
            </span>
        </button>
    );
}

/** A variable's name: a letter, perhaps with an index. */
export function Name({ of }) {
    const [letter, index] = of.split('_');
    return (
        <i className="name">
            {letter}
            {index && <sub>{index}</sub>}
        </i>
    );
}

export const Spinner = () => <span className="spinner" aria-hidden="true" />;

/** Something for the page to say in passing. */
export function Toast({ note, onDone }) {
    useEffect(() => {
        if (!note || note.busy) return undefined;
        const timer = setTimeout(onDone, note.problem ? 6000 : 3200);
        return () => clearTimeout(timer);
    }, [note, onDone]);
    return (
        <div className={`toast ${note ? 'shown' : ''} ${note?.problem ? 'problem' : ''}`} role="status">
            {note?.busy && <Spinner />}
            {note?.text}
        </div>
    );
}
