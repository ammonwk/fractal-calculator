// Getting pictures out of the engine.
import { plainSight } from '../FractalCanvas/sight.js';

/** A small copy of what's in plain sight, as an image URL. */
export function thumbnail(engine, width, height) {
    const small = document.createElement('canvas'), { x, y, w, h } = plainSight(engine.canvas);
    small.width = width; small.height = height;
    engine.compose(performance.now(), engine.scene, engine.L);
    const k = Math.min(w / width, h / height) * 2, sw = width * k, sh = height * k;
    small.getContext('2d').drawImage(engine.canvas, engine.view.width / 2 + x - sw / 2, engine.view.height / 2 + y - sh / 2, sw, sh, 0, 0, width, height);
    return small.toDataURL('image/jpeg', 0.88);
}

/** An AI names the picture; a thumbnail is plenty for that. Without a name it still gets saved. */
async function nameOf(image) {
    try {
        const bitmap = await createImageBitmap(image), scale = Math.min(1, 640 / bitmap.width), small = document.createElement('canvas');
        small.width = Math.round(bitmap.width * scale); small.height = Math.round(bitmap.height * scale);
        small.getContext('2d').drawImage(bitmap, 0, 0, small.width, small.height);
        const response = await fetch('/api/getFractalName', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ imageData: small.toDataURL('image/png') }), signal: AbortSignal.timeout?.(12000) });
        if (response.ok) return (await response.json()).name || 'Fractal';
    } catch (error) { console.error('Could not name the picture:', error); }
    return 'Fractal';
}

/** Saves the picture and says under what name, or null if it was called off. */
export async function savePicture(engine, touch) {
    const image = await engine.capture();
    if (!image) throw new Error('There is no picture yet');
    // Phones keep downloads out of the photo library, but their share sheet can put a picture there. It
    // only opens right after a tap, which leaves no time to think of a name.
    const file = new File([image], 'JuliaScope.png', { type: 'image/png' });
    if (touch && navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file] }); return 'JuliaScope'; } catch (error) { if (error.name === 'AbortError') return null; }
    }
    const name = await nameOf(image), link = document.createElement('a');
    link.download = `${name}.png`;
    link.href = URL.createObjectURL(image);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    return name;
}
