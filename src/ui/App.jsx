import { useCallback, useEffect, useRef, useState } from 'react';
import { useSharedId, visit } from '../address.js';
import { loadFractal, randomFractalId } from '../api.js';
import { DEFAULT_FRACTAL } from '../fractal.js';
import { interrupted } from '../trouble/place.js';
import Editor from './Editor.jsx';
import { Spinner } from './parts.jsx';
import './ui.css';

const START = { id: null, saved: DEFAULT_FRACTAL };

/** Shows whichever fractal the address says. The editor stays put from one to the next. */
export default function App() {
    const id = useSharedId();
    const [shown, setShown] = useState(() => (interrupted ? { id, saved: interrupted } : id ? null : START));
    const settled = useRef(!!interrupted); // whether what's shown is right already
    const [drawing, setDrawing] = useState(false); // from the pool of random ones
    const [problem, setProblem] = useState(null);

    useEffect(() => {
        if (settled.current) {
            settled.current = false;
            return undefined;
        }
        if (!id) {
            setShown(START);
            return undefined;
        }
        let current = true;
        loadFractal(id)
            .then((saved) => {
                if (current) setShown({ id, saved });
            })
            .catch((error) => {
                console.error('Error loading fractal', error);
                if (!current) return;
                setProblem({ text: 'That fractal couldn’t be found. Here’s where everything starts instead.' });
                visit(null, { replace: true });
            });
        return () => {
            current = false;
        };
    }, [id]);

    const random = useCallback(async () => {
        setDrawing(true);
        try {
            let next = id;
            for (let tries = 0; tries < 5 && next === id; tries++) next = await randomFractalId();
            visit(next);
        } catch (error) {
            console.error('Error loading random fractal', error);
            setProblem({ text: 'No luck drawing a fractal. Check your connection and try again.' });
        } finally {
            setDrawing(false);
        }
    }, [id]);

    if (!shown) {
        return (
            <div className="opening">
                <Spinner />
            </div>
        );
    }
    return <Editor saved={shown.saved} loading={drawing || shown.id !== id} problem={problem} onRandom={random} />;
}
