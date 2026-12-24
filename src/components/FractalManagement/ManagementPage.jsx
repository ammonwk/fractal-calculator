import React, { useRef, useState } from 'react';
import FractalPreviewGrid from './FractalPreviewGrid';
import PasswordModal from './PasswordModal';
import RandomPoolItem from './RandomPoolItem';

function ManagementPage() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [fractals, setFractals] = useState([]);
  const [error, setError] = useState(null);

  const password = useRef('');      // what was typed, kept only for as long as the page is open

  /** Calls an admin route. Throws an Error with a message fit to show. */
  const callAdmin = async (route, body = {}) => {
    const response = await fetch(`/api/admin/${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: password.current, ...body }),
    });
    if (response.ok) return response.json();
    throw new Error({
      401: 'Invalid password. Please try again.',
      429: 'Too many attempts. Please wait 15 minutes.',
    }[response.status] || 'Something went wrong on the server.');
  };

  const handlePasswordSubmit = async (typed) => {
    password.current = typed;
    try {
      setFractals((await callAdmin('getAllFractals')).fractals);
      setError(null);
      setIsAuthenticated(true);
    } catch (err) {
      setError(err.message);
    }
  };

  const setInRandomPool = async (id, isInRandomPool) => {
    try {
      await callAdmin(isInRandomPool ? 'addToRandomPool' : 'removeFromRandomPool', { fractalId: id });
      setError(null);
      setFractals((all) => all.map((f) => (f.id === id ? { ...f, isInRandomPool } : f)));
    } catch (err) {
      console.error('Error changing the random pool:', err);
      setError(err.message);
    }
  };
  const handleAddToRandomPool = (id) => setInRandomPool(id, true);
  const handleRemoveFromRandomPool = (id) => setInRandomPool(id, false);
  const randomFractals = fractals.filter((f) => f.isInRandomPool);

  return (
    <div className="min-h-screen bg-gray-900 text-white p-8">
      {!isAuthenticated && <PasswordModal onSubmit={handlePasswordSubmit} error={error} />}
      
      {isAuthenticated && (
        <>
          <h1 className="text-3xl font-bold mb-8 text-center">Fractal Management</h1>
          
          {error && <div className="text-red-400 text-center mb-6">{error}</div>}
          <div className="grid grid-cols-1 lg:grid-cols-4 gap-8">
            <div className="lg:col-span-3">
              <h2 className="text-xl font-semibold mb-4">All Fractals</h2>
              <FractalPreviewGrid 
                fractals={fractals} 
                onAddToRandomPool={handleAddToRandomPool} 
                onRemoveFromRandomPool={handleRemoveFromRandomPool} 
              />
            </div>
            
            <div className="lg:col-span-1">
              <h2 className="text-xl font-semibold mb-4">Random Pool</h2>
              <div className="bg-gray-800 p-4 rounded-lg">
                <p className="text-gray-400 mb-2 text-sm">
                  Fractals in the random pool will appear when users click the dice button.
                </p>
                {randomFractals.length === 0 ? (
                  <div className="text-gray-400 text-center py-4">
                    No fractals in random pool yet. Add some from the main grid.
                  </div>
                ) : (
                  <div className="space-y-4 max-h-[600px] overflow-y-auto pr-2">
                    {randomFractals.map(fractal => (
                      <RandomPoolItem
                        key={fractal.id}
                        fractal={fractal}
                        onRemove={handleRemoveFromRandomPool}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default ManagementPage;