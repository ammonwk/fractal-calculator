import { memo, useEffect, useRef } from 'react';
import { CENTRE, HALF, HEIGHT, Mapper, WIDTH } from './mapper.js';
import { clamp } from './parts.jsx';

const NUDGE = 0.002; // how far an arrow key moves the point, or ten times that with Shift
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

const decimals = (v) => Math.abs(v).toFixed(4);
const signed = (v) => (v < 0 ? '−' : '') + decimals(v);

/** Every point of the base fractal has a Julia set of its own. This is the base fractal, to pick that point from. */
function JuliaMap({ reading, c, patch }) {
    const canvas = useRef(null);
    const mapper = useRef(null);
    useEffect(() => {
        mapper.current = new Mapper((image) => canvas.current?.getContext('2d').putImageData(image, 0, 0));
        return () => mapper.current.dispose();
    }, []);
    useEffect(() => mapper.current.draw(reading), [reading]);

    const moveTo = (x, y) => patch({ c: { x, y } });
    const pick = (e) => {
        const box = e.currentTarget.getBoundingClientRect();
        const across = clamp((e.clientX - box.left) / box.width, 0, 1);
        const down = clamp((e.clientY - box.top) / box.height, 0, 1);
        moveTo(CENTRE[0] + (2 * across - 1) * HALF[0], CENTRE[1] - (2 * down - 1) * HALF[1]);
    };
    const nudge = (e) => {
        const way = ARROWS[e.key];
        if (!way) return;
        e.preventDefault();
        e.stopPropagation();
        const by = e.shiftKey ? 10 * NUDGE : NUDGE;
        moveTo(c.x + way[0] * by, c.y + way[1] * by);
    };
    const left = clamp(50 + (50 * (c.x - CENTRE[0])) / HALF[0], 0, 100);
    const top = clamp(50 - (50 * (c.y - CENTRE[1])) / HALF[1], 0, 100);

    return (
        <div className="map">
            <div
                className="chart"
                tabIndex={0}
                role="application"
                aria-label={`Point c, at ${signed(c.x)} and ${signed(c.y)} i. Arrow keys move it.`}
                onKeyDown={nudge}
                onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    pick(e);
                }}
                onPointerMove={(e) => {
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) pick(e);
                }}
            >
                <canvas ref={canvas} width={WIDTH} height={HEIGHT} />
                <span className="point" style={{ left: `${left}%`, top: `${top}%` }} />
            </div>
            <p>
                <b>
                    <i>c</i> = {signed(c.x)} {c.y < 0 ? '−' : '+'} {decimals(c.y)}
                    <i>i</i>
                </b>
                <span>Drag the point</span>
            </p>
        </div>
    );
}

export default memo(JuliaMap);
