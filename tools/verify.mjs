// Checks the renderer on a real GPU: `npm run verify`, or `npm run verify -- dive flight` for only some of it.
//
//   exact   random samples of finished pictures are recomputed one by one in arbitrary precision; the
//           GPU must agree to within a twentieth of a sample's width
//   rigid   the picture is dragged with a real mouse; everything already on screen must move with it
//           without a single pixel changing
//   dive    frames caught in the middle of a dive must look like the same view drawn at leisure. The
//           centres dived at are the hardest there are: spirals that take thousands of steps to unwind
//   strain  a formula many times heavier than the last one mustn't flood the GPU, or phones cut it off
//   slider  moving a value must keep the picture moving at any depth, without flooding the GPU either
//   flight  left to itself, a dive must keep going with detail in the middle of the screen all along
//
// Needs Chrome. The canvas runs headless, so nothing appears.
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';
import { createServer } from 'vite';

const CASES = [
    { name: 'home', tex: 'z^2+c' },
    { name: 'spiral, 2^30', tex: 'z^2+c', x: '-0.64581435555010103', y: '-0.4338953097758349', zoom: 30 },
    {
        name: 'valley, 2^75',
        tex: 'z^2+c',
        x: '-0.710402626930124421379161162629',
        y: '0.245617328583927545036672288501',
        zoom: 74.9,
    },
    { name: 'dendrite, 2^3000', tex: 'z^2+c', x: '0', y: '1', zoom: 3000, count: 8 },
    {
        name: 'default, 2^55',
        tex: 'z^2+c+az-\\frac{a}{2}',
        params: { a: 0.185 },
        x: '-0.678657907791945402831146',
        y: '0.426664829985944848989021',
        zoom: 55,
    },
    {
        name: 'z^2-zc, 2^70',
        tex: 'z^2-zc+\\frac{1}{5}',
        x: '-0.33816482813766661427448438415',
        y: '0.40000657049939860072188832176',
        zoom: 70,
    },
    {
        name: 'log, 2^40',
        tex: 'z^2+c+\\log\\left(z+a\\right)',
        params: { a: 1.22 },
        x: '-1.01561935334325426084',
        y: '-0.38766682287928233563',
        zoom: 40,
    },
    // every orbit starts 0, 1, c, so at first there is no difference between points at all
    { name: 'tower, 2^30', tex: 'c^z', x: '-1.244509919463029901048', y: '0.12026014040233270174', zoom: 30.6 },
    {
        name: 'tower, 2^50',
        tex: 'c^z',
        x: '-1.244509919957201331151233459',
        y: '0.120260139248245251129895927',
        zoom: 50.6,
    },
    {
        name: 'Julia, 2^8',
        tex: 'z^2+c',
        julia: [-0.5130737943056363, 0.5055118110236221],
        x: '0.0966796875',
        y: '0.1806640625',
        zoom: 8,
    },
    // their inside comes ever closer to a cycle without ever repeating itself
    {
        name: 'Julia inside, 2^21',
        tex: 'z^2+c',
        julia: [-0.12, 0.74],
        x: '0.42668651943119983033751146885288',
        y: '0.38108643338511740572128886912815',
        zoom: 20.8,
        inside: true,
    },
    {
        name: 'Julia inside, 2^60',
        tex: 'z^2+c',
        julia: [-0.12, 0.74],
        x: '0.42668651943119983033751146885288',
        y: '0.38108643338511740572128886912815',
        zoom: 60,
        inside: true,
    },
];

const DIVES = [
    {
        name: 'tight spiral',
        x: '-0.743758766322306719317083402102404588622553082098101851274684',
        y: '0.105930082381119833307963758509123644561492025832811174252044',
    },
    {
        name: 'wide spiral',
        x: '-0.746902666133435117051250816877329012199502175884533860561246',
        y: '0.110510743449791851655889438330871484482867036426673471062671',
    },
];

const vite = await createServer({ server: { port: 0 }, logLevel: 'error' });
await vite.listen();
const url = `${vite.resolvedUrls.local[0]}tools/lab.html`;
const { compileFormula } = await vite.ssrLoadModule('/src/engine/formula.js');
const { BigContext, Escaped, bigEvaluator, toNumber } = await vite.ssrLoadModule('/src/engine/bigfixed.js');
const { readFormula } = await vite.ssrLoadModule('/src/fractal.js');
const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--ignore-gpu-blocklist', '--enable-gpu', ...(process.platform === 'linux' ? ['--use-angle=gl-egl'] : [])],
});
const open = async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.goto(url);
    await page.waitForFunction('window.ready');
    return page;
};
let failures = 0;
const report = (ok, name, detail) => {
    if (!ok) failures++;
    console.log(`${ok ? '✓' : '✗'} ${name.padEnd(24)} ${detail}`);
};

function compile({ tex, params = {}, julia }) {
    const variables = Object.fromEntries(Object.entries(params).map(([k, value]) => [k, { value }]));
    return compileFormula(readFormula(tex, variables).ast, params, { julia });
}

/** The smooth iteration count of one sample, nudged by (dx, dy) sample widths; Infinity if it never escapes. */
function smoothCount(c, s, limit, dx = 0, dy = 0) {
    const { julia } = c;
    const program = compile(c);
    const P = s.bits + 90;
    const k = new BigContext(P);
    const place = (v, d) => (BigInt(v) << 90n) + (BigInt(Math.round(d * 2 ** 40)) << 51n);
    const at = [place(s.x, dx), place(s.y, dy)];
    const step = bigEvaluator(program, k, at);
    let z = julia ? at : [0n, 0n];
    for (let n = 1; n <= limit; n++) {
        try {
            z = step(z);
        } catch (e) {
            if (e instanceof Escaped) return n;
            throw e;
        }
        const size = Math.hypot(toNumber(z[0], P), toNumber(z[1], P));
        if (size > 100) {
            // formulas that grow like no power have no such fraction, so any will do
            return program.degree ? n - Math.log(Math.log(size) / Math.log(100)) / Math.log(program.degree) : n;
        }
    }
    return Infinity;
}

/** The largest difference between a picture and an earlier one after moving by (dx, dy), where both show the same. */
function largestChange(before, now, dx, dy) {
    const { width, height } = now;
    let worst = 0;
    for (let y = Math.max(0, dy); y < height + Math.min(0, dy); y++) {
        for (let x = Math.max(0, dx); x < width + Math.min(0, dx); x++) {
            const to = 4 * (y * width + x);
            const from = 4 * ((y - dy) * width + x - dx);
            for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(now.data[to + k] - before.data[from + k]));
        }
    }
    return worst;
}

const sections = {
    async exact() {
        for (const c of CASES) {
            const page = await open();
            const info = await page.evaluate((x) => window.show(x), c);
            const samples = await page.evaluate((n) => window.samples(n), c.count || 40);
            await page.close();
            let bad = 0;
            let checked = 0;
            // without a power to go by, only whole counts can be compared
            const slack = compile(c).degree ? 0.03 : 1.03;
            for (const s of samples) {
                const count = s.status === 1 ? s.count : Infinity;
                const limit = s.status === 1 ? s.count + 4000 : 3000;
                const fits = (counts) => count >= Math.min(...counts) - slack && count <= Math.max(...counts) + slack;
                const want = smoothCount(c, s, limit);
                checked++;
                if (fits([want])) continue;
                // counts change wildly between neighbours near the set, so ask what's true a hair away instead
                const near = Array.from({ length: 8 }, (_, i) =>
                    smoothCount(c, s, limit, 0.05 * Math.cos(i * 0.785), 0.05 * Math.sin(i * 0.785)),
                );
                if (!fits([...near, want])) bad++;
            }
            // what's inside has to be known to be, rather than given up on
            const unsure = c.inside ? samples.filter((s) => s.status > 2).length : 0;
            // a couple of samples per hundred sit in true chaos, where eight probes can't bracket the answer
            report(
                checked > 0 && bad <= checked * 0.04 && !unsure,
                `exact: ${c.name}`,
                `${checked - bad}/${checked} samples, orbit ${info.orbit ?? 'not needed'}`,
            );
        }
    },

    async rigid() {
        for (const c of [CASES[0], CASES[2]]) {
            const page = await open();
            const shot = async () => PNG.sync.read(await page.screenshot());
            await page.evaluate((x) => window.show(x), c);
            const before = await shot();
            await page.mouse.move(450, 300);
            await page.mouse.down();
            let worst = 0;
            for (const [x, y] of [
                [23, 11],
                [83, -9],
                [173, 31],
                [143, 56],
                [263, 116],
                [223, -14],
            ]) {
                await page.mouse.move(450 + x, 300 + y, { steps: 6 });
                await page.evaluate(() => window.frame().then(window.frame));
                worst = Math.max(worst, largestChange(before, await shot(), x, y));
            }
            await page.close();
            report(worst <= 1, `rigid: ${c.name}`, `largest change while sliding ${worst}/255 (1 is dithering)`);
        }
    },

    async dive() {
        for (const c of DIVES) {
            const page = await open();
            const seen = await page.evaluate((x) => window.dive(x), {
                tex: 'z^2+c',
                zoom: 8,
                speed: 1.6,
                seconds: 9,
                ...c,
            });
            await page.close();
            const worst = Math.max(...seen.map((s) => s.wrong));
            report(
                worst < 0.15,
                `dive: ${c.name}`,
                `${seen.map((s) => `2^${s.zoom.toFixed(0)}: ${(100 * s.wrong).toFixed(1)}%`).join(', ')} of the screen off`,
            );
        }
    },

    async strain() {
        const page = await open();
        const worst = await page.evaluate((x) => window.strain(x), {
            tex: '\\sin\\left(z^a+c\\right)',
            params: { a: 3.201 },
            x: '-1.16182449',
            y: '-0.00589416',
            zoom: 2.048,
        });
        await page.close();
        report(worst < 80, 'strain: sin(z^3.201+c)', `longest frame ${worst.toFixed(0)} ms of GPU work`);
    },

    async slider() {
        for (const [name, c] of [
            ['default, 2^8', { x: '-0.7436', y: '0.1318', zoom: 8 }],
            ['default, 2^75', { ...CASES[2], zoom: 74.9 }],
        ]) {
            const page = await open();
            const took = await page.evaluate((x) => window.slide(x), {
                ...c,
                tex: CASES[4].tex,
                name: 'a',
                from: 0,
                step: 2 ** (-c.zoom - 6),
                seconds: 3,
            });
            await page.close();
            const worst = Math.max(...took);
            report(
                took.length > 20 && worst < 200,
                `slider: ${name}`,
                `${(took.length / 3).toFixed(0)} pictures a second, the longest ${worst.toFixed(0)} ms of GPU work`,
            );
        }
    },

    async flight() {
        for (const [name, c] of [
            ['home', CASES[0]],
            ['default', { ...CASES[4], x: '-0.7', y: '0.12', zoom: 0 }],
            ['sine', { tex: '\\sin\\left(z^2+c\\right)', x: '0', y: '0', zoom: -1 }],
            ['tower, from 2^18', { ...CASES.find((c) => c.name === 'tower, 2^30'), zoom: 18 }],
        ]) {
            const page = await open();
            const { seen, from, to } = await page.evaluate((x) => window.fly(x), {
                zoom: 0,
                speed: 1.5,
                seconds: 9,
                ...c,
            });
            await page.close();
            report(
                Math.min(...seen) > 0.05 && to - from > 5,
                `flight: ${name}`,
                `${(to - from).toFixed(1)} octaves, detail in ${(100 * Math.min(...seen)).toFixed(0)} to ${(100 * Math.max(...seen)).toFixed(0)}% of the middle`,
            );
        }
    },
};

const chosen = process.argv.slice(2);
for (const [name, check] of Object.entries(sections)) {
    if (!chosen.length || chosen.includes(name)) await check();
}

await browser.close();
await vite.close();
process.exit(failures ? 1 : 0);
