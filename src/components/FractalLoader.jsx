import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { fetchFractalById } from './services/FractalService';
import FractalEditor from './FractalEditor';
import { DEFAULT_FRACTAL } from '../fractal.js';

function FractalLoader() {
    const { id } = useParams();
    const [shown, setShown] = useState(id ? null : { key: 'default', fractal: DEFAULT_FRACTAL });
    const navigate = useNavigate();

    useEffect(() => {
        if (!id) return undefined;
        let current = true;
        fetchFractalById(id)
            .then((fractal) => { if (current) setShown({ key: id, fractal }); })
            .catch((error) => {
                console.error('Error loading fractal', error);
                if (!current) return;
                setShown({ key: 'default', fractal: DEFAULT_FRACTAL });
                navigate('/');
            });
        return () => { current = false; };
    }, [id, navigate]);

    if (!shown) return <div className="fixed inset-0 flex items-center justify-center bg-gray-900 text-gray-300">Loading fractal…</div>;

    return (
        <FractalEditor
            key={shown.key}
            initial={shown.fractal}
            onLoadFractal={(fractal, key) => setShown({ key, fractal })}
        />
    );
}

export default FractalLoader;
