// Uses the whole interface the way a visitor would, in Chrome, against a made-up server.
//
//   npm run verify:ui               everything
//   npm run verify:ui -- sharing    only the sections named
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const IDLE = 2500; // ms after which the controls step aside: see src/ui/hooks/idle.js
const ID = 'a'.repeat(24);
const PICTURE = [700, 420]; // a point on it, clear of any controls

const vite = await createServer({ logLevel: 'error', server: { port: 0, proxy: {} } });
await vite.listen();
const url = `http://localhost:${vite.httpServer.address().port}`;
const gl = process.platform === 'linux' ? ['--use-angle=gl-egl'] : [];
const browser = await chromium.launch({ channel: 'chrome', args: ['--ignore-gpu-blocklist', '--enable-gpu', ...gl] });

let failures = 0;
function report(name, good) {
    if (!good) failures++;
    console.log(good ? '✓' : '✗', name);
}

/** Reports whether `test` comes true within a few seconds. */
async function eventually(name, test, patience = 6000) {
    const deadline = Date.now() + patience;
    for (;;) {
        const good = await test().catch(() => false);
        if (good || Date.now() > deadline) {
            report(name, good);
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

/** The server behind the page. Nothing may reach a real one. */
class FakeServer {
    constructor() {
        this.saved = null;
        this.failing = false;
        this.reports = []; // the reasons given in reports of trouble
        this.fractal = null; // and what the last one said was being drawn
        this.deeds = []; // what people have done
    }

    async handle(route) {
        const request = route.request();
        const name = new URL(request.url()).pathname.replace('/api/', '');
        if (name === 'saveFractal') {
            if (this.failing) return route.fulfill({ status: 500, json: { error: 'no' } });
            this.saved = request.postDataJSON().encodedState;
            return route.fulfill({ json: { id: ID } });
        }
        if (name === `loadFractal/${ID}`) return route.fulfill({ json: { encodedState: this.saved } });
        if (name === 'trouble') {
            const { reason, fractal } = JSON.parse(request.postDataJSON().report);
            this.reports.push(reason);
            this.fractal = fractal;
            return route.fulfill({ json: {} });
        }
        if (name === 'usage') {
            this.deeds.push(request.postDataJSON().what);
            return route.fulfill({ json: {} });
        }
        if (name === 'admin/getAllFractals') return route.fulfill({ json: { fractals: [] } });
        if (name === 'admin/getUsage') {
            const day = { _id: new Date().toISOString().slice(0, 10), opened: 9, explored: 4, exploredAgain: 1 };
            return route.fulfill({ json: { days: [day] } });
        }
        if (name === 'getFractalName') return route.fulfill({ json: { name: 'Neon Reef' } });
        return route.fulfill({ status: 404, json: { error: 'gone' } });
    }
}

const server = new FakeServer();
const surprises = [];

/** Opens the site in a window of its own. */
async function visit(path = '/', viewport = { width: 1280, height: 800 }) {
    const context = await browser.newContext({ viewport, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => surprises.push(String(error)));
    await page.route(
        (u) => u.pathname.startsWith('/api/'),
        (route) => server.handle(route),
    );
    await page.goto(url + path);
    await page.waitForSelector('.marble.ready');
    await page.waitForFunction(() => engine.presentable);
    return page;
}

const textOf = (page, selector) => page.$eval(selector, (el) => el.innerText.replace(/\s+/g, ' ').trim());
const isGone = async (page, selector) => !(await page.$(selector));
const zoomOf = (page) => page.evaluate(() => engine.view.zoom);
const speedOf = (page) => page.evaluate(() => gestures.drive);
const variable = (page, name) => page.evaluate((n) => engine.settings.params[n], name);
const bare = (page) => page.$eval('.app', (el) => el.classList.contains('bare'));
/** What's in the middle of the part of the picture that can be seen. */
const middle = (page) => page.evaluate(() => camera.framed().toDoubles());
const distance = ([ax, ay], [bx, by]) => Math.hypot(ax - bx, ay - by);

/** What sticks out of a container on either side, though it can't be scrolled to. */
const sticksOut = (page, selector) =>
    page.$eval(selector, (box) => {
        const { left, right } = box.getBoundingClientRect();
        const hidden = (el) => el.closest('.examples, .mq-editable-field') || !el.checkVisibility();
        return [...box.querySelectorAll('*')]
            .filter((el) => !hidden(el))
            .map((el) => [el, el.getBoundingClientRect()])
            .filter(([, r]) => r.width && (r.left < left - 1 || r.right > right + 1))
            .map(([el]) => `${el.tagName} ${el.classList}`);
    });

const KIND = (n) => `section > .segments label:nth-child(${n})`;
const COLOR = (n) => `.palette label:nth-child(${n})`;
const EQUATION = '.entry .mq-root-block';

async function zoomIn(page, notches = 12) {
    await page.mouse.move(...PICTURE);
    const before = await zoomOf(page);
    for (let i = 0; i < notches; i++) await page.mouse.wheel(0, -120);
    await page.waitForFunction((z) => engine.view.zoom > z && !gestures.pending, before);
}

const sections = {
    async equation() {
        const page = await visit();
        await page.click(EQUATION);
        await page.keyboard.press('Control+a');
        await page.keyboard.type('z^3+c+k', { delay: 15 });
        await eventually(
            'an unknown letter offers a slider',
            async () => (await textOf(page, '.offer')) === 'Add a slider for k',
        );
        await page.waitForTimeout(IDLE * 1.4);
        report('nothing hides while someone is typing', !(await bare(page)));
        await page.click('.offer');
        await eventually(
            'it reads what was typed',
            async () => (await variable(page, 'k')) === 1 && (await isGone(page, '.complaint')),
        );

        await page.click(EQUATION);
        await page.click('.examples button:nth-child(5)');
        await eventually('an example loads', async () =>
            (await textOf(page, EQUATION)).replace(/\s/g, '').startsWith('cez'),
        );
        const typing = () => page.evaluate(() => !!document.activeElement.closest('.equation'));
        report('and leaves the field', !(await typing()));
        await page.click(EQUATION);
        await page.click('.grid button[aria-label=delete]');
        report('a key keeps the field', await typing());
        await page.keyboard.press('Enter');
        report('Enter leaves it', !(await typing()));
    },

    async variables() {
        const page = await visit();
        await page.fill('[aria-label="Value of a"]', '-0.25');
        await eventually('a value can be typed', async () => (await variable(page, 'a')) === -0.25);
        await page.focus('[aria-label="Value of a"]');
        await page.keyboard.press('ArrowUp');
        await eventually('and nudged', async () => (await variable(page, 'a')) === -0.24);
        await page.click('[aria-label="Play a"]');
        await eventually('it plays', async () => (await variable(page, 'a')) !== -0.24);
        await page.click('.variable .more');
        await page.click('[aria-label="Remove a"]');
        await eventually('and goes', () => isGone(page, '.variable'));
    },

    async colors() {
        const page = await visit();
        const scheme = () => page.evaluate(() => engine.look[0]);
        await page.hover(COLOR(12));
        await eventually('pointing at a palette previews it', async () => (await scheme()) === 'Orchid');
        report('and names it', (await textOf(page, '.panel h2 output')) === 'Orchid');
        await page.mouse.move(...PICTURE);
        await eventually('leaving puts the old one back', async () => (await scheme()) === 'Rainbow');
        await page.click(COLOR(10));
        await page.mouse.move(...PICTURE);
        await eventually('choosing keeps it', async () => (await scheme()) === 'Midnight Gold');
    },

    async julia() {
        const page = await visit();
        const c = () => page.evaluate(() => engine.settings.julia && engine.settings.c);
        await page.click('[aria-label="Pause a"]');
        await zoomIn(page);
        const base = await middle(page);
        await page.keyboard.press('j');
        await eventually('it’s the Julia set of what was in the middle', async () => distance(await c(), base) < 1e-9);
        await eventually('shown whole', async () => (await zoomOf(page)) < 1);
        await page.focus('.chart');
        await page.keyboard.press('ArrowRight');
        await eventually('arrows move the point', async () => Math.abs((await c())[0] - base[0] - 0.002) < 1e-9);
        await page.keyboard.press('j');
        await eventually(
            'the base fractal is where it was left',
            async () => distance(await middle(page), base) < 1e-9,
        );
    },

    async sharing() {
        const page = await visit();
        await page.click('[aria-label="Pause a"]');
        await zoomIn(page);
        await page.keyboard.press('s');
        const link = () => page.inputValue('.share input');
        await eventually('there’s a link', async () => (await link()).endsWith(`/share/${ID}`));
        await page.click('.share .main');
        await eventually('to copy', async () =>
            (await page.evaluate(() => navigator.clipboard.readText())).endsWith(`/share/${ID}`),
        );
        await page.waitForTimeout(IDLE * 1.4);
        report('an open card stays, and everything with it', !(await bare(page)));
        await page.click('[aria-label="Share this spot"]');
        await eventually('its button closes it', () => isGone(page, '.share'));

        const phone = await visit(`/share/${ID}`, { width: 420, height: 800 });
        const pixel = await phone.evaluate(() => 2 ** -engine.view.density);
        report(
            'it leads to the same spot on another screen',
            distance(await middle(page), await middle(phone)) < pixel,
        );

        server.failing = true;
        await zoomIn(page, 2);
        await page.keyboard.press('s');
        await eventually('a failure is admitted', async () =>
            (await textOf(page, '.share p')).startsWith('The link couldn'),
        );
        server.failing = false;
        await page.click('.share .main');
        await eventually('and can be retried', async () => (await link()) !== '');
        await page.keyboard.press('Escape');
        await eventually('Escape closes it', () => isGone(page, '.share'));

        const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('p')]);
        report('pictures are saved under a name', download.suggestedFilename() === 'Neon Reef.png');
        await eventually('and it says so', async () => (await textOf(page, '.toast')) === 'Saved as Neon Reef');
    },

    async keyboard() {
        const page = await visit();
        const last = {
            'a color': COLOR(11),
            'a kind': KIND(2),
            'the other kind': KIND(1),
            'fine tuning': '.toggle',
            'a slider': '.setting .slider',
            home: '[aria-label="Show it whole"]',
        };
        for (const [name, selector] of Object.entries(last)) {
            await page.click(selector);
            await page.keyboard.press(' ');
            await eventually(`Space dives after clicking ${name}`, async () => (await speedOf(page)) === 1);
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => gestures.drive === 0);
        }
        await page.focus('.toggle');
        await page.keyboard.press(' ');
        await eventually(
            'but presses a button that Tab went to',
            async () => (await page.getAttribute('.toggle', 'aria-expanded')) === 'false',
        );
        await zoomIn(page, 6);
        await page.keyboard.press('0');
        await eventually('0 shows it whole', async () => (await zoomOf(page)) < 1);
    },

    async diving() {
        const page = await visit();
        await page.click('[aria-label="Dive forever"]');
        await eventually('it dives', async () => (await speedOf(page)) === 1 && (await zoomOf(page)) > 1, 15000);
        await page.mouse.move(...PICTURE);
        await page.mouse.wheel(0, -300);
        await eventually('scrolling sets the speed', async () => (await speedOf(page)) > 1.3);
        await page.mouse.down();
        await page.mouse.up();
        await eventually('a click on the picture stops it', async () => (await speedOf(page)) === 0);

        const before = await zoomOf(page);
        await page.click('[aria-label="Zoom out"]');
        await eventually('zoom buttons take a step', async () => Math.abs((await zoomOf(page)) - before + 0.8) < 0.05);
        await page.hover('[aria-label="Zoom in"]');
        await page.mouse.down();
        await eventually('and keep going while held', async () => (await speedOf(page)) > 1);
        await page.mouse.up();
        await eventually('until let go', async () => (await speedOf(page)) === 0);
    },

    async hiding() {
        const page = await visit();
        const everything = ['.panel', '.rail', '.depth'];
        const visible = () =>
            page.evaluate(
                (all) => all.map((s) => getComputedStyle(document.querySelector(s)).visibility === 'visible'),
                everything,
            );
        const shown = async () => (await visible()).every(Boolean);
        const hidden = async () => !(await visible()).some(Boolean);
        const rest = () => eventually('  everything steps aside once nobody moves', hidden, IDLE + 4000);
        await page.mouse.move(...PICTURE);
        await rest();
        await page.mouse.move(PICTURE[0] + 1, PICTURE[1] + 1);
        await page.waitForTimeout(200);
        report('a pointer that only trembles changes nothing', await hidden());
        await page.mouse.move(PICTURE[0] + 20, PICTURE[1]);
        await eventually('moving it brings everything back', shown, 1000);
        await rest();
        await page.mouse.wheel(0, -20);
        await eventually('so does scrolling', shown, 1000);
        await rest();
        await page.keyboard.press('Shift');
        await eventually('and any key', shown, 1000);
        await page.keyboard.press('h');
        await eventually('H hides everything for good', hidden);
        await page.mouse.move(...PICTURE);
        await page.waitForTimeout(300);
        report('whatever moves', await hidden());
    },

    /** On a desktop, on a phone held either way. */
    async fitting() {
        for (const [name, viewport] of Object.entries({
            desktop: { width: 1280, height: 800 },
            phone: { width: 375, height: 667 },
            'phone on its side': { width: 667, height: 375 },
        })) {
            const page = await visit('/', viewport);
            const out = [];
            const look = async (selector) => {
                await page.waitForSelector(selector);
                out.push(...(await sticksOut(page, selector)));
            };
            if (name !== 'desktop') await page.click('.brand');
            await page.click(KIND(2));
            await page.click('.variable .more');
            await page.click('.tuning .toggle');
            await page.waitForTimeout(500);
            await look('.panel.open');
            await page.click('.panel header button');
            await page.keyboard.press('s');
            await look('.share .main');
            await look('.share');
            await page.keyboard.press('s');
            await page.keyboard.press('?');
            await look('.help[open]');
            report(`everything fits on a ${name} ${[...new Set(out)].join(', ')}`, !out.length);
        }
    },

    /** Phones cut off apps that use the GPU in the background, and don't forgive easily. */
    async background() {
        const page = await visit();
        await page.evaluate(() => {
            window.drawn = 0;
            const { prototype } = WebGL2RenderingContext;
            for (const name of ['drawArrays', 'drawArraysInstanced', 'texStorage2D', 'texStorage3D', 'linkProgram']) {
                const real = prototype[name];
                prototype[name] = function (...args) {
                    window.drawn++;
                    return real.apply(this, args);
                };
            }
            let away = false;
            Object.defineProperty(document, 'hidden', { get: () => away });
            window.putAway = (hidden) => {
                away = hidden;
                document.dispatchEvent(new Event('visibilitychange'));
            };
        });
        await page.keyboard.press(' ');
        await page.waitForTimeout(2500);
        const quietly = async (name, act) => {
            const before = await page.evaluate(() => window.drawn);
            await act();
            await page.waitForTimeout(2000);
            report(name, (await page.evaluate(() => window.drawn)) === before);
        };
        await page.evaluate(() => window.putAway(true));
        await quietly('nothing is drawn while the page is out of sight', async () => {});
        await quietly('nor when it changes size', async () => {
            await page.setViewportSize({ width: 800, height: 1280 });
            await page.setViewportSize({ width: 1280, height: 800 });
        });
        await quietly('nor when the GPU is taken away', () =>
            page.evaluate(() => engine.gl.getExtension('WEBGL_lose_context').loseContext()),
        );
        const { zoom } = await page.evaluate(() => ({ zoom: engine.view.zoom }));
        await page.evaluate(() => window.putAway(false));
        await eventually('it goes on where it was', () =>
            page.evaluate((z) => !engine.lost && engine.presentable && Math.abs(engine.view.zoom - z) < 1e-9, zoom),
        );
    },

    /** Browsers may take the GPU away at any time, and phones do. */
    async losing() {
        const page = await visit();
        await zoomIn(page);
        const before = { at: await middle(page), zoom: await zoomOf(page) };
        const isBack = async () =>
            Math.abs((await zoomOf(page)) - before.zoom) < 1e-9 && distance(await middle(page), before.at) < 1e-9;
        const lose = async () => {
            await page.evaluate(() => {
                window.lost = engine;
                engine.gl.getExtension('WEBGL_lose_context').loseContext();
            });
            await page.waitForFunction(() => engine !== window.lost && engine.presentable, null, { timeout: 6000 });
        };
        await lose();
        report('a new canvas takes over at the same spot', await isBack());
        await lose();
        await lose();
        await lose().catch(() => null);
        await eventually('when that keeps happening, it stops and says so', async () =>
            (await textOf(page, '.failure')).startsWith('This got too much'),
        );
        report('having told the server', server.reports.includes('lost') && server.reports.includes('heavy'));
        report('and what was being drawn', !!server.fractal?.input);
        await page.click('.failure button');
        await eventually('trying again brings it back', async () => (await isBack()) && !(await page.$('.failure')));

        // a GPU that takes orders and does nothing
        const silence = async () => {
            await page.evaluate(() => {
                window.readPixels ??= WebGL2RenderingContext.prototype.readPixels;
                WebGL2RenderingContext.prototype.readPixels = () => {};
                engine.gl.getExtension('WEBGL_lose_context').loseContext();
            });
            await page.waitForFunction(() => document.querySelector('.failure')?.innerText.startsWith('Your browser'));
        };
        await silence();
        report('one that has gone silent is found out', true);
        await page.evaluate(() => (WebGL2RenderingContext.prototype.readPixels = window.readPixels));
        await eventually(
            'and the picture is back once it is',
            async () => (await isBack()) && !(await page.$('.failure')) && server.reports.includes('revived'),
        );
        await silence();
        await page.reload();
        await page.waitForFunction(() => window.engine?.presentable);
        report('and the next visit goes on from there', await isBack());
        await page.reload();
        await page.waitForFunction(() => window.engine?.presentable);
        report('but only once', (await zoomOf(page)) < 1);
    },

    async counting() {
        server.deeds = [];
        const page = await visit();
        await eventually('opening the page counts', async () => server.deeds.includes('opened'));
        report('but not yet as somebody looking around', !server.deeds.includes('explored'));
        await page.mouse.click(...PICTURE);
        await page.keyboard.press(' ');
        await page.keyboard.press(' ');
        await page.keyboard.press(' ');
        await eventually('that takes a touch', async () => server.deeds.includes('explored'));
        await page.waitForTimeout(300);
        report('and each thing counts once', server.deeds.sort().join() === 'dived,explored,opened');
        await page.goto(`${url}/manage-fractals`);
        await page.fill('input[type=password]', 'anything');
        await page.keyboard.press('Enter');
        await eventually('the admin page sums it up', async () =>
            (await textOf(page, 'main')).includes('9 opened it, 4 looked around (1 not for the first time)'),
        );
    },

    async addresses() {
        const page = await visit('/share/nowhere');
        await eventually('a dead link says so', async () =>
            (await textOf(page, '.toast')).startsWith('That fractal couldn'),
        );
        report('and starts over', new URL(page.url()).pathname === '/');
        await page.goto(`${url}/manage-fractals`);
        await eventually('the admin page asks for its password', async () => !!(await page.$('input[type=password]')));
    },
};

const wanted = process.argv.slice(2);
for (const [name, run] of Object.entries(sections)) {
    if (wanted.length && !wanted.includes(name)) continue;
    console.log(`\n${name}`);
    await run().catch((error) => report(`${name} came to an end: ${error.message.split('\n')[0]}`, false));
    await Promise.all(browser.contexts().map((context) => context.close()));
}
console.log();
report(`no errors along the way ${surprises.join(' | ')}`, !surprises.length);
await browser.close();
await vite.close();
process.exit(failures ? 1 : 0);
