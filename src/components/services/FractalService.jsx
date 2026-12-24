import { encodeFractal, decodeFractal } from '../../utils/encoding';

async function ask(url, options) {
    const response = await fetch(url, options), data = await response.json();
    if (!response.ok) throw new Error(data.error || `${url} failed`);
    return data;
}

export async function saveFractalState(fractalState) {
    const body = JSON.stringify({ encodedState: encodeFractal(fractalState) });
    return (await ask('/api/saveFractal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).id;
}

export async function fetchFractalById(id) {
    return decodeFractal((await ask(`/api/loadFractal/${id}`)).encodedState);
}

/** The id of a fractal from the pool of good ones. */
export async function fetchRandomId() { return (await ask('/api/randomFractal')).id; }
