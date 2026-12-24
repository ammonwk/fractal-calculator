// Covers jumps. The old picture stays on top until the new one is worth looking at, then dissolves.

const PATIENCE = 3500;           // ms after which whatever there is will do
const SHARP = 0.9;               // octaves too coarse the new picture may be when it shows

export class Veil {
    constructor(engine, canvas) {
        this.engine = engine;
        this.canvas = canvas;
        this.wait();                     // the page itself starts out behind one
    }

    /** Makes `change` happen behind the veil. */
    crossfade(change) {
        const { engine, canvas } = this;
        if (engine.scene && !engine.lost) {
            canvas.width = engine.canvas.width;
            canvas.height = engine.canvas.height;
            // drawn and copied in one go, as a canvas on screen forgets its picture once it has been shown
            engine.compose(performance.now(), engine.scene, engine.L);
            canvas.getContext('2d').drawImage(engine.canvas, 0, 0);
        }
        canvas.classList.add('drawn');
        change();
        this.wait();
    }

    wait() {
        const since = performance.now();
        let frames = 0;
        cancelAnimationFrame(this.raf);
        const look = () => {
            const { engine } = this, waited = performance.now() - since;
            const ready = engine.scene && !engine.next && (engine.scene.live || (engine.blur < SHARP && !engine.holes));
            if ((++frames > 4 && ready) || waited > PATIENCE || engine.lost) this.canvas.classList.remove('drawn');
            else this.raf = requestAnimationFrame(look);
        };
        this.raf = requestAnimationFrame(look);
    }

    dispose() { cancelAnimationFrame(this.raf); }
}
