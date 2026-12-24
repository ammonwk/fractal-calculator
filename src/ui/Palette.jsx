import { memo, useState } from 'react';
import { SCHEMES } from '../engine/palettes.js';
import Marble from './Marble.jsx';

/** Every palette at once. Pointing at one shows the picture in it; choosing keeps it. */
function Palette({ value, patch, onPreview }) {
    const [pointed, setPointed] = useState(null);
    const point = (scheme) => {
        setPointed(scheme);
        onPreview(scheme);
    };
    return (
        <section>
            <h2>
                Colors <output>{pointed || value}</output>
            </h2>
            <div className="palette" role="radiogroup" aria-label="Colors" onPointerLeave={() => point(null)}>
                {SCHEMES.map((scheme) => (
                    <label
                        key={scheme}
                        title={scheme}
                        onPointerEnter={(e) => {
                            if (e.pointerType === 'mouse') point(scheme);
                        }}
                    >
                        <input
                            type="radio"
                            name="palette"
                            aria-label={scheme}
                            checked={scheme === value}
                            onChange={() => patch({ colorScheme: scheme })}
                        />
                        <Marble scheme={scheme} />
                    </label>
                ))}
            </div>
        </section>
    );
}

export default memo(Palette);
