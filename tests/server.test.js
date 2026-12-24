import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const { createApp } = createRequire(import.meta.url)('../service/app.js');

const PASSWORD = 'open sesame';

/** As much of MongoDB as the server uses, in memory. */
function fakeDb() {
    const collections = {};
    const matches = (doc, filter) =>
        Object.entries(filter).every(([key, want]) => (want?.$exists ? key in doc : String(doc[key]) === String(want)));
    let ids = 0;
    const makeCollection = () => {
        const docs = [];
        const insertOne = async (doc) => {
            const _id = doc._id ?? (++ids).toString(16).padStart(24, '0');
            docs.push({ ...doc, _id });
            return { insertedId: _id };
        };
        const cursor = (found) => ({
            sort: (by) => {
                const [[key, way]] = Object.entries(by);
                return cursor([...found].sort((a, b) => way * (a[key] - b[key])));
            },
            project: () => cursor(found),
            limit: (n) => cursor(found.slice(0, n)),
            toArray: async () => found,
        });
        return {
            docs,
            insertOne,
            findOne: async (filter) => docs.find((doc) => matches(doc, filter)) ?? null,
            find: (filter = {}) => cursor(docs.filter((doc) => matches(doc, filter))),
            countDocuments: async () => docs.length,
            aggregate: () => cursor(docs.slice(0, 1)),
            deleteOne: async (filter) => {
                const i = docs.findIndex((doc) => matches(doc, filter));
                if (i >= 0) docs.splice(i, 1);
            },
            updateOne: async (filter, { $inc = {}, $setOnInsert = {} }) => {
                const doc = docs.find((d) => matches(d, filter));
                if (!doc) await insertOne({ ...filter, ...$setOnInsert, ...$inc });
                else for (const [key, by] of Object.entries($inc)) doc[key] = (doc[key] ?? 0) + by;
            },
        };
    };
    return { collection: (name) => (collections[name] ??= makeCollection()) };
}

let server;
let url;
const metrics = fakeDb();
const nameImage = vi.fn(async () => 'Neon Reef');

const get = (route) => fetch(url + route);
const post = (route, body) =>
    fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const admin = (route, body) => post(`/api/admin/${route}`, { password: PASSWORD, ...body });

async function expectRefusal(response, status, message) {
    expect(response.status).toBe(status);
    expect((await response.json()).error).toMatch(message);
}

beforeAll(async () => {
    const site = mkdtempSync(path.join(tmpdir(), 'site-'));
    mkdirSync(path.join(site, 'assets'));
    writeFileSync(path.join(site, 'index.html'), 'the page');
    writeFileSync(path.join(site, 'robots.txt'), 'robots');
    writeFileSync(path.join(site, 'assets/index-abc.js'), 'the code');
    const app = createApp({ fractals: fakeDb(), metrics, adminPassword: PASSWORD, nameImage, site });
    await new Promise((resolve) => {
        server = app.listen(0, resolve);
    });
    url = `http://localhost:${server.address().port}`;
});
afterAll(() => server.close());

describe('the server', () => {
    const encodedState = btoa(JSON.stringify({ input: 'z^2+c?' }));

    it('gives back what was saved', async () => {
        const { id } = await (await post('/api/saveFractal', { encodedState })).json();
        expect(await (await get(`/api/loadFractal/${id}`)).json()).toEqual({ encodedState });
    });

    it('refuses what makes no sense', async () => {
        await expectRefusal(await post('/api/saveFractal', { encodedState: '<script>' }), 400, 'Not a fractal');
        await expectRefusal(await post('/api/saveFractal', {}), 400, 'Not a fractal');
        await expectRefusal(await get('/api/loadFractal/nonsense'), 400, 'Invalid');
        await expectRefusal(await get(`/api/loadFractal/${'f'.repeat(24)}`), 404, 'not found');
        await expectRefusal(await get('/api/nothing'), 404, 'No such route');
    });

    it('lets only the password into the admin routes', async () => {
        await expectRefusal(await post('/api/admin/getAllFractals', { password: 'guess' }), 401, 'Unauthorized');
        await expectRefusal(await post('/api/admin/getAllFractals', { password: { $ne: '' } }), 401, 'Unauthorized');
        expect((await admin('getAllFractals')).status).toBe(200);
    });

    it('draws random fractals from the pool', async () => {
        await expectRefusal(await get('/api/randomFractal'), 404, 'No random');
        const { id: fractalId } = await (await post('/api/saveFractal', { encodedState })).json();
        await admin('addToRandomPool', { fractalId });
        await admin('addToRandomPool', { fractalId });
        expect(await (await get('/api/randomFractal')).json()).toEqual({ id: fractalId });
        const { fractals } = await (await admin('getAllFractals')).json();
        expect(fractals.filter((f) => f.isInRandomPool).map((f) => f.id)).toEqual([fractalId]);
        await admin('removeFromRandomPool', { fractalId });
        await expectRefusal(await get('/api/randomFractal'), 404, 'No random');
        await expectRefusal(await admin('addToRandomPool', { fractalId: 'f'.repeat(24) }), 404, 'not found');
    });

    it('has pictures named, for as long as it isn’t asked too often', async () => {
        const imageData = 'data:image/jpeg;base64,AAAA';
        const name = async () => (await (await post('/api/getFractalName', { imageData })).json()).name;
        expect(await name()).toBe('Neon Reef');
        expect(nameImage).toHaveBeenCalledWith({ mimeType: 'image/jpeg', data: 'AAAA' });
        await expectRefusal(await post('/api/getFractalName', { imageData: 'AAAA' }), 400, 'Not a picture');
        for (let i = 0; i < 4; i++) await name();
        expect(await name()).toBe('Fractal');
        expect(nameImage).toHaveBeenCalledTimes(5);
    });

    it('keeps reports of trouble for whoever has the password', async () => {
        const report = JSON.stringify({ reason: 'lost' });
        expect((await post('/api/trouble', { report })).status).toBe(200);
        await expectRefusal(await post('/api/trouble', { report: { $gt: '' } }), 400, 'Not a report');
        await expectRefusal(await post('/api/trouble', { report: 'x'.repeat(50000) }), 400, 'Not a report');
        await expectRefusal(await post('/api/admin/getTroubles', {}), 401, 'Unauthorized');
        const { troubles } = await (await admin('getTroubles')).json();
        expect(troubles.map((t) => t.report)).toEqual([report]);
    });

    it('counts what people do by the day, and only that', async () => {
        expect((await post('/api/usage', { what: 'opened', again: true })).status).toBe(200);
        await post('/api/usage', { what: 'opened' });
        await post('/api/usage', { what: 'dived' });
        await expectRefusal(await post('/api/usage', { what: '$set' }), 400, 'Nothing to count');
        await expectRefusal(await post('/api/admin/getUsage', {}), 401, 'Unauthorized');
        const { days } = await (await admin('getUsage')).json();
        expect(days).toEqual([{ _id: new Date().toISOString().slice(0, 10), opened: 2, openedAgain: 1, dived: 1 }]);
    });

    it('serves the page at any address, and code to keep', async () => {
        for (const route of ['/', '/share/abc', '/manage-fractals']) {
            expect(await (await get(route)).text()).toBe('the page');
        }
        const code = await get('/assets/index-abc.js');
        expect(await code.text()).toBe('the code');
        expect(code.headers.get('cache-control')).toMatch('immutable');
        expect((await get('/assets/index-old.js')).status).toBe(404); // and not the page
    });

    it('counts pages and fractals, and nothing else', async () => {
        const visits = async () => (await (await get('/api/metrics')).json()).totalVisits;
        const before = await visits();
        await get('/');
        await get('/share/abc');
        await get(`/api/loadFractal/${'f'.repeat(24)}`);
        await get('/robots.txt');
        await get('/assets/index-abc.js');
        expect(await visits()).toBe(before + 3);
        expect(metrics.collection('uniqueVisitors').docs).toHaveLength(1);
    });
});
