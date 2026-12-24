import React, { memo, useEffect, useRef } from 'react';
import { compileFormula } from '../../engine/formula.js';
import { clamp } from './parts.jsx';

const WIDTH = 272, HEIGHT = 168;                         // samples
const CENTRE = [-0.45, 0], HALF = [2.1, (2.1 * HEIGHT) / WIDTH];
const DEEP = [14, 21, 36], LIT = [122, 170, 255], WHITE = [236, 243, 255];
const format = (v) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(4)}`;

/** Every point of the base fractal has a Julia set of its own. This is the base fractal, to pick that point from. */
function JuliaMap({ reading, c, onChange }) {
    const canvas = useRef(null), worker = useRef(null), wanted = useRef(null);

    useEffect(() => {
        const w = worker.current = new Worker(new URL('./map.worker.js', import.meta.url), { type: 'module' });
        // one map at a time, and a breather in between, so that a playing variable doesn't keep a core busy
        let working = false;
        w.send = () => {
            if (working || !wanted.current) return;
            const { ast, params, legacyTan } = wanted.current;
            wanted.current = null;
            try { w.postMessage({ program: compileFormula(ast, params, { legacyTan }), radius: 100, width: WIDTH, height: HEIGHT, centre: CENTRE, half: HALF }); working = true; } catch (error) { console.error(error); }
        };
        w.onmessage = ({ data: { counts } }) => {
            setTimeout(() => { working = false; w.send(); }, 150);
            if (!canvas.current) return;
            const image = new ImageData(WIDTH, HEIGHT);
            counts.forEach((n, i) => {
                // dark far out, bright along the edge, black inside
                const t = n === Infinity ? -1 : Math.min(1, Math.log2(1 + Math.max(0, n)) / 5.2) ** 2.2;
                for (let k = 0; k < 3; k++) image.data[4 * i + k] = t < 0 ? 6 : t < 0.7 ? DEEP[k] + ((LIT[k] - DEEP[k]) * t) / 0.7 : LIT[k] + ((WHITE[k] - LIT[k]) * (t - 0.7)) / 0.3;
                image.data[4 * i + 3] = 255;
            });
            canvas.current.getContext('2d').putImageData(image, 0, 0);
        };
        return () => w.terminate();
    }, []);

    const { ast, params, legacyTan } = reading, values = JSON.stringify(params);
    useEffect(() => {
        wanted.current = { ast, params, legacyTan };
        worker.current.send();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ast, values, legacyTan]);

    const pick = (e) => {
        const box = e.currentTarget.getBoundingClientRect(), at = [clamp((e.clientX - box.left) / box.width, 0, 1), clamp((e.clientY - box.top) / box.height, 0, 1)];
        onChange({ x: CENTRE[0] + (2 * at[0] - 1) * HALF[0], y: CENTRE[1] - (2 * at[1] - 1) * HALF[1] });
    };
    const nudge = (e) => {
        const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key], by = e.shiftKey ? 0.02 : 0.002;
        if (way) { e.preventDefault(); e.stopPropagation(); onChange({ x: c.x + way[0] * by, y: c.y + way[1] * by }); }
    };
    const left = clamp(50 + (50 * (c.x - CENTRE[0])) / HALF[0], 0, 100), top = clamp(50 - (50 * (c.y - CENTRE[1])) / HALF[1], 0, 100);
    return (
        <div className="map">
            <div
                className="chart" tabIndex={0} role="application" aria-label={`Point c, at ${format(c.x)} and ${format(c.y)} i. Arrow keys move it.`} onKeyDown={nudge}
                onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); pick(e); }} onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) pick(e); }}
            >
                <canvas ref={canvas} width={WIDTH} height={HEIGHT} />
                <span className="point" style={{ left: `${left}%`, top: `${top}%` }} />
            </div>
            <p><b><i>c</i> = {format(c.x)} {c.y < 0 ? '−' : '+'} {Math.abs(c.y).toFixed(4)}<i>i</i></b><span>Drag the point</span></p>
        </div>
    );
}

export default memo(JuliaMap);
