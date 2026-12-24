import React, { useEffect, useState } from 'react';
import { renderPreview } from '../../engine/preview.js';

function FractalPreview({ fractalId, fractalData, size = 240 }) {
  const [image, setImage] = useState(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!fractalData) return undefined;
    let current = true;
    setError(false);
    renderPreview(fractalData, size)
      .then((url) => { if (current) setImage(url); })
      .catch((err) => { console.error('Error rendering fractal preview:', err); if (current) setError(true); });
    return () => { current = false; };
  }, [fractalData, size]);

  if (error) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-gray-800 text-gray-400 text-sm">
        Preview failed
      </div>
    );
  }

  if (!image) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-gray-800">
        <div className="w-6 h-6 border-t-2 border-b-2 border-blue-500 rounded-full animate-spin"></div>
      </div>
    );
  }

  return <img src={image} alt={`Fractal preview ${fractalId}`} className="w-full h-full object-cover" width={size} height={size} />;
}

export default FractalPreview;
