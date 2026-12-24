# JuliaScope: The Fractal Calculator

[![Live Demo](https://img.shields.io/badge/demo-live-brightgreen)](https://juliascope.com)
[![React](https://img.shields.io/badge/react-18.0-blue)](https://reactjs.org/)
[![WebGL2](https://img.shields.io/badge/webgl-2.0-orange)](https://www.khronos.org/webgl/)

JuliaScope is a high-performance web application for exploring and visualizing mathematical fractals in real-time. Users can input complex mathematical expressions in LaTeX format, which are dynamically compiled to GLSL shaders for GPU-accelerated rendering.

## [Visit the Site (juliascope.com)](https://www.juliascope.com/)

## Features

- **Endless zoom**: any formula, to any depth your patience allows. 10³⁰⁰ is comfortable; detail there is computed exactly, not guessed
- **LaTeX to GLSL compilation**: type an equation, get a GPU program
- **Dive forever**: press ∞ and it flies on by itself. It scouts ahead for places that stay full of detail and look unlike what it has just shown you; point with the mouse to turn it
- **Live variables**: a letter the equation doesn't know becomes a slider, and sliders can play
- **Julia sets**: drag a point across a map of the fractal and its Julia set follows
- **Sharing**: a link reproduces the exact spot, however deep

## How it works

```
src/engine/            the renderer; no React, no dependencies
├─ formula.js          equation → deduplicated instruction graph
├─ codegen.js          graph → GLSL, both direct and as differences
├─ bigfixed.js, jets.js   the same graph in arbitrary precision, and its derivatives
├─ orbit.js (+ worker) reference orbits and the table of jumps
├─ shaders.js          iterate → measure → shade → compose
├─ engine.js           tiles, scheduling, compositing
├─ probes.js           asking the GPU questions without stalling
├─ gestures.js         mouse, touch, keyboard
├─ pilot.js            flies hands-off dives smoothly along the scouted route
├─ scout.js            picks that route: previews the zoom into many points, off the main thread
├─ field.js            escape counts on the CPU at any depth, for the scout
└─ palettes.js         colour
src/components/        the interface around it
├─ FractalCanvas/      the picture: which part is in plain sight, crossfades between places
└─ ui/                 what floats on it, styled in ui.css
service/               Express + MongoDB, for saved fractals
```

**Why the picture never shimmers.** Samples belong to an endless sheet of tiles fixed to the complex plane, like a map, not to the screen. Each one is computed once. Sliding just moves tiles that already exist, and colour depends only on a point's own iteration count, never on what else is in view.

**Why it never runs out of digits.** Floats give out after a few hundred times magnification. Past that, a worker computes *one* orbit in arbitrary precision, and the GPU iterates only each pixel's tiny *difference* from it. `codegen.js` derives a cancellation-free difference rule for every operation, so this works for whatever formula was typed, not just z² + c. Differences are stored as a float times a separate power of two, so 10⁻¹⁰⁰⁰ is as good a number as any.

**Why it's fast.** Where differences are small, thousands of iterations collapse into one precomputed quadratic step. Work is cut into slices sized to the frame. Smooth areas, where the distance estimate proves nothing is hiding, are never refined.

## Tech Stack

- **Frontend**: React, WebGL2, Web Workers, TailwindCSS
- **Backend**: Node.js, Express, MongoDB
- **Infrastructure**: AWS EC2
- **Build/Deploy**: Vite, PM2

## Local Development

1. Clone the repository:
```bash
git clone https://github.com/yourusername/juliascope.git
cd juliascope
```

2. Install dependencies:
```bash
npm install
```

3. Set up environment variables:
```bash
cp .env.example .env
# Configure MongoDB connection and other settings
```

4. Start development server:
```bash
npm run dev
```

## Tests

```bash
npm test          # maths, parsing, saved fractals
npm run verify    # drives the real GPU: samples against exact arithmetic, sliding, dives, the autopilot, heavy formulas
npm run verify:ui # uses the whole interface in Chrome, against a made-up server
```

`verify` needs Chrome installed.

## Future Improvements

- [ ] Community page for sharing fractals
- [ ] Fractal generation techniques beyond iterating on imaginary equations

## License

MIT © Ammon Kunzler