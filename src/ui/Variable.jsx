import { FiPause, FiPlay, FiSliders, FiTrash2 } from 'react-icons/fi';
import { number, passTime, stepFor } from './variables.js';
import { Name, NumberField, Segments, Slider, clamp } from './parts.jsx';

const SLOWEST = 90; // seconds from end to end
const FASTEST = 1;
const MODES = [
    ['bounce', 'Bounce'],
    ['loop', 'Loop'],
    ['rise', 'Rise'],
];

/** A letter in the formula, with a slider and a way to play it. */
export default function Variable({ name, variable, onChange, onDelete }) {
    const { isPlaying, isExpanded, playMode } = variable;
    const value = number(variable.value);
    const min = number(variable.min);
    const max = number(variable.max);
    const seconds = clamp(passTime(variable), FASTEST, SLOWEST);
    const change = (fields) => onChange({ ...variable, ...fields });
    return (
        <div className={`variable ${isExpanded ? 'open' : ''}`}>
            <div className="row">
                <button
                    type="button"
                    className="play"
                    aria-label={isPlaying ? `Pause ${name}` : `Play ${name}`}
                    aria-pressed={isPlaying}
                    onClick={() => change({ isPlaying: !isPlaying })}
                >
                    {isPlaying ? <FiPause size={15} /> : <FiPlay size={15} />}
                </button>
                <Name of={name} />
                <Slider
                    label={name}
                    value={clamp(value, min, max)}
                    min={min}
                    max={max}
                    onChange={(v) => change({ value: Number(v.toPrecision(5)), isPlaying: false })}
                />
                <NumberField
                    label={`Value of ${name}`}
                    value={value}
                    shown={isPlaying ? value.toFixed(3) : undefined}
                    step={0.01}
                    onChange={(v) => change({ value: v, isPlaying: false })}
                />
                <button
                    type="button"
                    className="more"
                    aria-label={`How ${name} moves`}
                    aria-expanded={!!isExpanded}
                    onClick={() => change({ isExpanded: !isExpanded })}
                >
                    <FiSliders size={15} />
                </button>
            </div>
            <div className="fold">
                <div>
                    <div className="row">
                        <span>From</span>
                        <NumberField
                            label={`Lowest ${name}`}
                            value={min}
                            step={0.1}
                            onChange={(v) => change({ min: v })}
                        />
                        <span>to</span>
                        <NumberField
                            label={`Highest ${name}`}
                            value={max}
                            step={0.1}
                            onChange={(v) => change({ max: v })}
                        />
                        <button
                            type="button"
                            className="delete"
                            aria-label={`Remove ${name}`}
                            title={`Remove ${name}`}
                            onClick={onDelete}
                        >
                            <FiTrash2 size={15} />
                        </button>
                    </div>
                    <div className="row">
                        <span>Speed</span>
                        <Slider
                            label={`Speed of ${name}`}
                            value={-Math.log2(seconds)}
                            min={-Math.log2(SLOWEST)}
                            max={-Math.log2(FASTEST)}
                            text={`${seconds.toFixed(0)} seconds from end to end`}
                            onChange={(v) => change(stepFor(variable, 2 ** -v))}
                        />
                        <span className="amount">{seconds < 9.5 ? seconds.toFixed(1) : Math.round(seconds)} s</span>
                    </div>
                    <Segments
                        label={`Direction of ${name}`}
                        value={playMode}
                        options={MODES}
                        onChange={(v) => change({ playMode: v })}
                    />
                </div>
            </div>
        </div>
    );
}
