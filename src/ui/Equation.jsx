import { memo, useCallback, useLayoutEffect, useRef } from 'react';
import { addStyles, EditableMathField, StaticMathField } from 'react-mathquill';
import { FiPlus } from 'react-icons/fi';
import { did } from '../usage.js';
import { Name } from './parts.jsx';
import { NEW_VARIABLE } from './variables.js';

addStyles();

const LARGEST = 23; // px
const SMALLEST = 14;

// What the keys show, and what they do to the field. Handy with a mouse, and most of these are a pain to
// find on a phone's keyboard.
const call = (name) => (f) => {
    f.write(`\\${name}`);
    f.typedText('(');
};
const KEYS = [
    [<i>z</i>, 'z', (f) => f.typedText('z')],
    [<i>c</i>, 'c', (f) => f.typedText('c')],
    [<i>i</i>, 'i', (f) => f.typedText('i')],
    [
        <i>
            x<sup>n</sup>
        </i>,
        'power',
        (f) => f.cmd('^'),
    ],
    [
        <span className="fraction">
            <i>x</i>
            <i>y</i>
        </span>,
        'fraction',
        (f) => f.cmd('\\frac'),
    ],
    ['√', 'square root', (f) => f.cmd('\\sqrt')],
    [
        <>
            |<i>x</i>|
        </>,
        'absolute value',
        (f) => f.cmd('|'),
    ],
    ['( )', 'parentheses', (f) => f.cmd('(')],
    ['sin', 'sine', call('sin')],
    ['cos', 'cosine', call('cos')],
    ['tan', 'tangent', call('tan')],
    ['ln', 'natural logarithm', call('ln')],
    [
        <i>
            e<sup>x</sup>
        </i>,
        'exponential',
        (f) => {
            f.typedText('e');
            f.cmd('^');
        },
    ],
    [<i className="over">x</i>, 'conjugate', (f) => f.cmd('\\overline')],
    ['π', 'pi', (f) => f.write('\\pi')],
    ['⌫', 'delete', (f) => f.keystroke('Backspace')],
];
const EXAMPLES = [
    'z^2+c',
    'z^3+c',
    'c\\cos\\left(z\\right)',
    '\\overline{z}^2+c',
    'ce^z',
    'z^2+c^2-\\frac{1}{c}',
    '\\sin\\left(z^2+c\\right)',
];
// (a + or - leaves an exponent, so that z^2+c comes out the way it's typed)
const CONFIG = {
    autoCommands: 'pi sqrt phi',
    spaceBehavesLikeTab: true,
    charsThatBreakOutOfSupSub: '+-',
    handlers: { enter: (f) => f.blur() },
};

const keepFocus = (e) => {
    if (e.target.closest('button')) e.preventDefault();
};

/** An equation to look at. */
export const Formula = memo(({ latex }) => <StaticMathField className="formula">{latex}</StaticMathField>);

function Equation({ latex, error, patch, onExample }) {
    const field = useRef(null);
    const box = useRef(null);

    // long equations shrink to fit, then scroll
    const fit = useCallback(() => {
        const row = box.current?.querySelector('.mq-root-block');
        if (!row) return;
        box.current.style.fontSize = `${LARGEST}px`;
        const need = row.scrollWidth / row.clientWidth;
        if (need > 1.001) box.current.style.fontSize = `${Math.max(SMALLEST, Math.floor((LARGEST / need) * 2) / 2)}px`;
    }, []);
    useLayoutEffect(fit, [latex, fit]);
    useLayoutEffect(() => {
        document.fonts?.ready.then(fit);
    }, [fit]);

    const addSlider = () => patch((f) => ({ variables: { ...f.variables, [error.variable]: NEW_VARIABLE } }));
    const press = (act) => () => {
        const f = field.current;
        if (!f) return;
        f.focus();
        act(f);
    };

    return (
        <section className="equation">
            <div
                className={`entry ${error ? 'wrong' : ''}`}
                ref={box}
                onPointerDown={(e) => {
                    if (!e.target.closest('.mq-editable-field')) {
                        e.preventDefault();
                        field.current?.focus();
                    }
                }}
            >
                <span className="maps" aria-hidden="true">
                    <i>z</i> →
                </span>
                <EditableMathField
                    latex={latex}
                    config={CONFIG}
                    onChange={(f) => {
                        if (f.latex() !== latex && box.current.contains(document.activeElement)) did('typed');
                        patch({ input: f.latex() });
                    }}
                    mathquillDidMount={(f) => {
                        field.current = f;
                        f.el().querySelector('textarea')?.setAttribute('aria-label', 'Equation');
                    }}
                />
            </div>
            {error &&
                (error.variable ? (
                    <button type="button" className="offer" onClick={addSlider}>
                        <FiPlus size={15} />
                        <span>
                            Add a slider for <Name of={error.variable} />
                        </span>
                    </button>
                ) : (
                    <p className="complaint" role="alert">
                        {error.message}
                    </p>
                ))}
            {/* taking the focus would close this, and a phone's keyboard with it */}
            <div className="keys" onPointerDown={keepFocus} onMouseDown={keepFocus}>
                <div>
                    <div className="grid">
                        {KEYS.map(([face, name, act]) => (
                            <button
                                key={name}
                                type="button"
                                tabIndex={-1}
                                aria-label={name}
                                title={name}
                                onClick={press(act)}
                            >
                                <span>{face}</span>
                            </button>
                        ))}
                    </div>
                    <div className="examples">
                        {EXAMPLES.map((example) => (
                            <button key={example} type="button" tabIndex={-1} onClick={() => onExample(example)}>
                                <Formula latex={example} />
                            </button>
                        ))}
                    </div>
                </div>
            </div>
        </section>
    );
}

export default memo(Equation);
