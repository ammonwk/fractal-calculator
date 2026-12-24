// Saving pictures.
import { nameFractal } from '../api.js';

const NAMELESS = 'Fractal';
const PATIENCE = 12000; // ms to wait for a name
const NAMING_WIDTH = 640; // px, plenty for finding one

const inTime = (promise, ms) =>
    Promise.race([
        promise,
        new Promise((_, reject) => {
            setTimeout(reject, ms, new Error('Took too long'));
        }),
    ]);

/** An AI names the picture. Without a name it still gets saved. */
async function nameOf(image) {
    try {
        const bitmap = await createImageBitmap(image);
        const scale = Math.min(1, NAMING_WIDTH / bitmap.width);
        const small = document.createElement('canvas');
        small.width = Math.round(bitmap.width * scale);
        small.height = Math.round(bitmap.height * scale);
        small.getContext('2d').drawImage(bitmap, 0, 0, small.width, small.height);
        return (await inTime(nameFractal(small.toDataURL('image/jpeg', 0.85)), PATIENCE)) || NAMELESS;
    } catch (error) {
        console.error('Could not name the picture:', error);
        return NAMELESS;
    }
}

function download(blob, name) {
    const link = document.createElement('a');
    link.download = name;
    link.href = URL.createObjectURL(blob);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

/** Saves what's on screen. Resolves to the name it got, or null if there's nothing to say about it. */
export async function savePicture(engine, touch) {
    const image = await engine.capture();
    if (!image) throw new Error('There is no picture yet');
    // Phones keep downloads out of the photo library, but their share sheet can put a picture there. It
    // only opens right after a tap, which leaves no time to think of a name.
    const files = [new File([image], 'JuliaScope.png', { type: 'image/png' })];
    if (touch && navigator.canShare?.({ files })) {
        try {
            await navigator.share({ files });
            return null;
        } catch (error) {
            if (error.name === 'AbortError') return null; // they thought better of it
        }
    }
    const name = await nameOf(image);
    download(image, `${name}.png`);
    return name;
}
