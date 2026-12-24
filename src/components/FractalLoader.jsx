import React, { useCallback, useEffect, useState } from 'react';
import { matchPath, useLocation, useNavigate } from 'react-router-dom';
import { fetchFractalById, fetchRandomId } from './services/FractalService';
import FractalEditor from './FractalEditor';
import { DEFAULT_FRACTAL } from '../fractal.js';
import { Spinner } from './ui/parts.jsx';

const DEFAULT = { id: null, fractal: DEFAULT_FRACTAL };

/** Shows whichever fractal the address says. The editor stays put from one to the next. */
function FractalLoader() {
    const id = matchPath('/share/:id', useLocation().pathname)?.params.id ?? null, navigate = useNavigate();
    const [shown, setShown] = useState(id ? null : DEFAULT);
    const [drawing, setDrawing] = useState(false);
    const [problem, setProblem] = useState(null);

    useEffect(() => {
        if (!id) { setShown((now) => (now && now.id ? DEFAULT : now || DEFAULT)); return undefined; }
        let current = true;
        fetchFractalById(id)
            .then((fractal) => { if (current) setShown({ id, fractal }); })
            .catch((error) => {
                console.error('Error loading fractal', error);
                if (!current) return;
                setProblem({ text: 'That fractal couldn’t be found. Here’s where everything starts instead.' });
                navigate('/', { replace: true });
            });
        return () => { current = false; };
    }, [id, navigate]);

    const random = useCallback(async () => {
        setDrawing(true);
        try {
            let next = id;
            for (let i = 0; i < 5 && next === id; i++) next = await fetchRandomId();
            navigate(`/share/${next}`);
        } catch (error) {
            console.error('Error loading random fractal', error);
            setProblem({ text: 'No luck drawing a fractal. Check your connection and try again.' });
        } finally { setDrawing(false); }
    }, [id, navigate]);

    if (!shown) return <div className="opening"><Spinner /></div>;
    return <FractalEditor fractal={shown.fractal} loading={drawing || (id !== null && shown.id !== id)} problem={problem} onRandom={random} />;
}

export default FractalLoader;
