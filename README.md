# JuliaScope: The Fractal Calculator

[![Live Demo](https://img.shields.io/badge/demo-live-brightgreen)](https://juliascope.com)
[![React](https://img.shields.io/badge/react-18-blue)](https://reactjs.org/)
[![WebGL2](https://img.shields.io/badge/webgl-2.0-orange)](https://www.khronos.org/webgl/)

JuliaScope is a graphing calculator for fractals. Type an equation the way you would write it, and it is compiled into a program for your graphics card and drawn as you watch, to any depth.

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
src/
├─ main.jsx, address.js   which page the address asks for
├─ fractal.js             what a fractal is, and how it is saved
├─ api.js                 talking to the server
├─ formula/               LaTeX in, a tree out
├─ engine/                the renderer; no React, no dependencies
├─ ui/                    everything around the picture
├─ trouble/               what happens when a phone takes the GPU away: a diary, reports, a kept place
└─ admin/                 which saved fractals the dice draw from
service/                  Express and MongoDB, for saved fractals
tests/                    everything that can be checked without a GPU
tools/                    checks that need a real one
```

Inside the engine, in the order a formula meets them:

| | |
|-|-|
| `formula.js` | a tree becomes a deduplicated list of instructions |
| `codegen.js`, `shaders.js` | those become GLSL, both as they are and as differences from a known orbit |
| `bigfixed.js`, `jets.js` | the same instructions in arbitrary precision, and their derivatives |
| `orbit.js`, `references.js` | the orbits that differences are taken from, worked out off the main thread |
| `engine.js` | one frame after another; `pace.js` decides how much fits in one |
| `tiles.js` | an endless sheet of samples at every scale, kept for as long as there is room |
| `survey.js`, `refiner.js`, `live.js` | what is known about the tiles so far, making more of them, and drawing what never holds still |
| `compositor.js`, `palettes.js` | tiles and colours become a picture |
| `gestures.js`, `view.js` | hands on the picture, and where it is looking, exactly |
| `pilot.js`, `scout.js`, `field.js` | ∞: flying smoothly, choosing where to, and looking ahead to find out |

**Why the picture never shimmers.** Samples belong to an endless sheet of tiles fixed to the complex plane, like a map, not to the screen. Each one is computed once. Sliding just moves tiles that already exist, and colour depends only on a point's own iteration count, never on what else is in view.

**Why it never runs out of digits.** Floats give out after a few hundred times magnification. Past that, a worker computes *one* orbit in arbitrary precision, and the GPU iterates only each pixel's tiny *difference* from it. `codegen.js` derives a cancellation-free difference rule for every operation, so this works for whatever formula was typed, not just z² + c. Differences are stored as a float times a separate power of two, so 10⁻¹⁰⁰⁰ is as good a number as any.

**Why it's fast.** Where differences are small, thousands of iterations collapse into one precomputed quadratic step. Work is cut into slices sized to the frame. Smooth areas, where the distance estimate proves nothing is hiding, are never refined.

**Why it leaves the GPU alone.** Once a picture is finished nothing runs at all, until something moves. Nothing runs while the page is out of sight either: phones cut off apps that draw in the background, and then even a reload doesn't bring the picture back.

**Why phones put up with it.** iPhones cut off a browser that keeps the display waiting for the GPU, and don't take it back until somebody closes it. So no sample is iterated for long in one go, no frame's work can take much longer than planned even if every guess about it is wrong, and since phones can't time their GPU, the page now and then waits for a frame's work and looks at the clock. What takes longest, the black inside of a set, isn't iterated to the end: once a point is so close to a cycle that there's no way back, it's known to be inside.

**What the interface goes by.** The picture is the loud part. Controls that stay are docked to an edge; only what comes and goes sits on top of the picture, and it grows out of whatever opened it. When nobody has moved for a moment, all of it steps aside, and any movement brings it back.

## Development

Needs Node 20 or newer.

```bash
npm install
npm run dev
```

That is enough for everything but saving and sharing. For those, run the server as well. It needs a MongoDB and a `service/dbConfig.json` with `dbUsername`, `dbPassword`, `dbHostname`, `geminiKey` and `adminPassword`:

```bash
cd service && npm install && node index.js
```

## Checks

```bash
npm run lint
npm test             # maths, parsing, saved fractals, the server
npm run verify       # the renderer on a real GPU: samples against exact arithmetic, sliding, dives, heavy formulas
npm run verify:ui    # the whole interface in Chrome, against a made-up server
```

The first two run on every pull request. The others need Chrome and a graphics card, and take the names of the parts to run: `npm run verify -- dive flight`.

The page counts how many people open it, look around, dive and so on, by the day and without saying who. The admin page at `/manage-fractals` sums up the week.

When the picture is cut off on somebody's device, the page sends a report of what it was doing and drawing. Phones also tell how a long dive went, and that a minute went well. To read the latest, with the admin password on stdin: `node tools/troubles.mjs`.

`deployReact.sh` builds the site and puts it live, or puts the old one back if the new one doesn't answer.

## License

MIT © Ammon Kunzler
