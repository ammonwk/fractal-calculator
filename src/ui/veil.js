// Covers jumps. The old picture stays on top until the new one is worth looking at, then dissolves.

const PATIENCE = 3500; // ms after which whatever there is will do
const FRAMES = 4; // it takes for a change to arrive at the engine

export class Veil {
    constructor(engine, canvas) {
        this.engine = engine;
        this.canvas = canvas;
        this.liftWhenReady(); // the page itself starts out behind one
    }

    crossfade(change) {
        const { engine, canvas } = this;
        if (engine.scene && !engine.lost) {
            canvas.width = engine.canvas.width;
            canvas.height = engine.canvas.height;
            engine.redraw();
            canvas.getContext('2d').drawImage(engine.canvas, 0, 0);
        }
        canvas.classList.add('drawn');
        change();
        this.liftWhenReady();
    }

    liftWhenReady() {
        const { engine, canvas } = this;
        const since = performance.now();
        let frames = 0;
        const look = () => {
            frames++;
            const ready =
                (frames > FRAMES && engine.presentable) || engine.lost || performance.now() - since > PATIENCE;
            if (ready) canvas.classList.remove('drawn');
            else this.raf = requestAnimationFrame(look);
        };
        cancelAnimationFrame(this.raf);
        this.raf = requestAnimationFrame(look);
    }

    dispose() {
        cancelAnimationFrame(this.raf);
    }
}
