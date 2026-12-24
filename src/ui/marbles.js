// The palettes' marbles, painted once by the first engine to come along.
import { useSyncExternalStore } from 'react';
import { drawMarbles } from '../engine/palettes.js';

const SIZE = 96;
const listeners = new Set();
let images = null;
let painting = false;

export async function paintMarbles(gl) {
    if (images || painting) return;
    painting = true;
    try {
        const drawn = await drawMarbles(gl, SIZE);
        if (!drawn) return;
        const canvas = document.createElement('canvas');
        const pen = canvas.getContext('2d');
        canvas.width = canvas.height = SIZE;
        images = Object.fromEntries(
            Object.entries(drawn).map(([name, data]) => {
                pen.putImageData(data, 0, 0);
                return [name, canvas.toDataURL()];
            }),
        );
        listeners.forEach((f) => f());
    } catch (error) {
        console.error('No marbles:', error);
    } finally {
        painting = false;
    }
}

/** {scheme: image URL}, or null until they've been painted. */
export const useMarbles = () =>
    useSyncExternalStore(
        (f) => {
            listeners.add(f);
            return () => listeners.delete(f);
        },
        () => images,
    );
