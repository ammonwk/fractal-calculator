// Moves the view around on behalf of the page, knowing what the page covers up.

// What the whole fractal takes up: centre, then half its width and height with some air around it
const WHOLE = { x: -0.7, y: 0, across: 1.42, up: 1.3 };
const WHOLE_JULIA = { x: 0, y: 0, across: 1.95, up: 1.3 };
const LEAST_SIGHT = 80; // px

/**
 * The part of the canvas in plain sight, in canvas pixels from its middle: {x, y} is the centre, {w, h}
 * half the size. Panels say which edge they're docked to with data-covers. Offsets are used rather than
 * bounding boxes so that a panel still sliding in counts as being there.
 */
function plainSight(canvas) {
    const { clientWidth: width, clientHeight: height } = canvas;
    let [left, right, bottom] = [0, width, height];
    for (const panel of document.querySelectorAll('[data-covers]')) {
        const { offsetLeft, offsetTop, offsetWidth, dataset } = panel;
        if (dataset.covers === 'left') left = Math.max(left, offsetLeft + offsetWidth);
        if (dataset.covers === 'right') right = Math.min(right, offsetLeft);
        if (dataset.covers === 'bottom') bottom = Math.min(bottom, offsetTop);
    }
    const k = canvas.width / (width || 1);
    return {
        x: ((left + right - width) / 2) * k,
        y: ((bottom - height) / 2) * k,
        w: (Math.max(LEAST_SIGHT, right - left) / 2) * k,
        h: (Math.max(LEAST_SIGHT, bottom) / 2) * k,
    };
}

export class Camera {
    constructor(engine, gestures, veil) {
        Object.assign(this, { engine, gestures, veil });
        this.centre = this.middle;
    }

    /** The middle of what's in plain sight, in canvas pixels from that of the canvas. */
    get middle() {
        const { x, y } = plainSight(this.engine.canvas);
        return [x, y];
    }

    /** Goes to a view as savedView gives it, or without one, to the whole fractal. */
    goTo(view, julia = false) {
        const { engine } = this;
        this.gestures.stop();
        if (view) {
            engine.setView(view.x, view.y, view.zoom);
            if (view.framed) engine.view.pan(...this.middle);
            return;
        }
        const { canvas } = engine;
        const sight = plainSight(canvas);
        const { x, y, across, up } = julia ? WHOLE_JULIA : WHOLE;
        const density = Math.min(sight.w / across, sight.h / up); // pixels per unit
        engine.setView(x - sight.x / density, y + sight.y / density, Math.log2(density / (canvas.height / 2)));
    }

    /** Where it is now, for coming back to. */
    here() {
        const { view } = this.engine;
        return { ...view.toStrings(), zoom: view.zoom };
    }

    /** A View centred on the middle of what's in plain sight, for others to come to. */
    framed() {
        const view = this.engine.view.copy();
        const [x, y] = this.middle;
        view.pan(-x, -y);
        return view;
    }

    /** Has `change` happen out of sight: the old picture dissolves once the new one is presentable. */
    crossfade(change) {
        this.veil.crossfade(change);
    }

    /** Moves the picture over when panels have come or gone, so that its middle stays in the middle. */
    recentre() {
        const [x, y] = this.middle;
        this.gestures.shift(x - this.centre[0], y - this.centre[1]);
        this.centre = [x, y];
    }

    /** The same without moving anything. */
    noteCentre() {
        this.centre = this.middle;
    }

    zoomBy(octaves) {
        this.gestures.zoom(octaves, this.middle);
    }

    /** Keeps zooming at `rate` octaves per second until told to stop. */
    zoomSteadily(rate) {
        this.gestures.setDrive(rate, this.middle);
    }

    /** Dives at `rate`, finding its own way. */
    dive(rate) {
        this.gestures.setDrive(rate);
    }

    stop() {
        this.gestures.setDrive(0);
    }

    /** A small copy of what's in plain sight, as an image URL. */
    thumbnail(width, height) {
        const { engine } = this;
        const { x, y, w, h } = plainSight(engine.canvas);
        const small = document.createElement('canvas');
        small.width = width;
        small.height = height;
        const k = Math.min(w / width, h / height) * 2;
        const [sw, sh] = [width * k, height * k];
        engine.redraw();
        small
            .getContext('2d')
            .drawImage(
                engine.canvas,
                engine.view.width / 2 + x - sw / 2,
                engine.view.height / 2 + y - sh / 2,
                sw,
                sh,
                0,
                0,
                width,
                height,
            );
        return small.toDataURL('image/jpeg', 0.88);
    }
}
