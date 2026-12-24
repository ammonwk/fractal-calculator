import { useEffect, useRef } from 'react';
import { FiX } from 'react-icons/fi';

const KEYS = [
    ['Space', 'dive, or stop'],
    ['+ −', 'zoom'],
    ['0', 'show it whole'],
    ['R', 'random fractal'],
    ['J', 'Julia set'],
    ['S', 'share'],
    ['P', 'save picture'],
    ['F', 'full screen'],
    ['H', 'hide everything'],
];

export default function Help({ open, touch, onClose }) {
    const dialog = useRef(null);
    useEffect(() => {
        if (open) dialog.current.showModal();
        else dialog.current.close();
    }, [open]);
    return (
        <dialog
            ref={dialog}
            className="help"
            onClose={onClose}
            onClick={(e) => {
                if (e.target === dialog.current) onClose();
            }}
            aria-labelledby="help-title"
        >
            <article tabIndex={-1} autoFocus>
                <button type="button" className="close" aria-label="Close" onClick={onClose}>
                    <FiX size={20} />
                </button>
                <h2 id="help-title">One short equation, over and over</h2>
                <p>
                    Every point in the picture is a number, <i>c</i>. Start with <i>z</i> = 0, put both through the
                    equation, and feed the answer back in as the next <i>z</i>. Keep going.
                </p>
                <p>
                    If the answers fly off to infinity, the point’s color shows how quickly. If they never do, it’s
                    black. The border between the two is a fractal: it has new detail at every size, so you can zoom in
                    forever.
                </p>
                <h3>Have a look around</h3>
                <ul>
                    <li>
                        {touch
                            ? 'Pinch or double-tap to zoom, drag to move.'
                            : 'Scroll or double-click to zoom, drag to move.'}
                    </li>
                    <li>
                        Press ∞ to fall in on your own.{' '}
                        {touch
                            ? 'Tap the picture to stop.'
                            : 'Point somewhere to steer that way, scroll for speed, click to stop.'}{' '}
                        No two dives are alike.
                    </li>
                    <li>Change the equation. A letter it doesn’t know becomes a slider, and sliders can play.</li>
                    <li>
                        Switch to a Julia set and drag the point: every <i>c</i> has a fractal of its own.
                    </li>
                </ul>
                {!touch && (
                    <dl>
                        {KEYS.map(([key, what]) => (
                            <div key={key}>
                                <dt>
                                    {key.split(' ').map((k) => (
                                        <kbd key={k}>{k}</kbd>
                                    ))}
                                </dt>
                                <dd>{what}</dd>
                            </div>
                        ))}
                    </dl>
                )}
                <footer>
                    <a href="https://github.com/ammonwk/fractal-calculator" target="_blank" rel="noopener noreferrer">
                        See the code
                    </a>
                    <a
                        href="https://www.linkedin.com/in/ammon-kunzler-68a1972b0"
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        © {new Date().getFullYear()} Ammon Kunzler
                    </a>
                </footer>
            </article>
        </dialog>
    );
}
