// The API, and the site itself. Everything it needs from outside is handed in, so that it can be tested.
const { createHash, timingSafeEqual } = require('crypto');
const compression = require('compression');
const express = require('express');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const path = require('path');
const { ObjectId } = require('mongodb');

const MINUTE = 60 * 1000;
const NAMELESS = 'Fractal';
const LONGEST_REPORT = 40000; // characters
const DEEDS = new Set(['opened', 'explored', 'typed', 'dived', 'shared', 'saved']);

/** Something to tell whoever asked, with an HTTP status. */
class Refusal extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

/** Turns a function of the request into a route that answers with what it returns. */
const answer = (handle) => async (req, res, next) => {
    try {
        res.json(await handle(req));
    } catch (error) {
        next(error);
    }
};

function toId(text) {
    if (!/^[0-9a-f]{24}$/i.test(text)) throw new Refusal(400, 'Invalid fractal ID');
    return new ObjectId(text);
}

const digest = (text) => createHash('sha256').update(text).digest();

/**
 * fractals: a Db with the saved fractals and the pool of random ones; metrics: one for counting
 * visits; adminPassword: without one, nobody gets in; nameImage: resolves an image to a name;
 * site: the folder with the built site.
 */
function createApp({ fractals, metrics, adminPassword, nameImage, site }) {
    const saved = fractals.collection('fractals');
    const pool = fractals.collection('randomFractals');
    const visits = metrics.collection('pageVisits');
    const visitors = metrics.collection('uniqueVisitors');
    const troubles = metrics.collection('troubles');
    const usage = metrics.collection('usage');

    const app = express();
    app.set('trust proxy', 'loopback'); // Nginx
    app.use(
        helmet({
            contentSecurityPolicy: {
                directives: {
                    defaultSrc: ["'self'"],
                    styleSrc: ["'self'", "'unsafe-inline'"], // MathQuill brings its own
                    imgSrc: ["'self'", 'data:'],
                    fontSrc: ["'self'", 'data:'],
                },
            },
        }),
    );
    app.use(compression());
    app.use(rateLimit({ windowMs: 15 * MINUTE, limit: 10000 }));
    app.use(express.json({ limit: '10mb' })); // pictures to be named

    // ---- counting visits ----

    async function count(ip) {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        await Promise.all([
            visits.updateOne({ _id: 'total' }, { $inc: { count: 1 } }, { upsert: true }),
            visits.updateOne({ date: today }, { $inc: { count: 1 } }, { upsert: true }),
            visitors.updateOne({ ip }, { $setOnInsert: { ip, firstVisit: new Date() } }, { upsert: true }),
        ]);
    }

    // pages, and fractals loaded into one
    app.use((req, res, next) => {
        const isPage = !req.path.startsWith('/api/') && !path.extname(req.path);
        if (isPage || req.path.startsWith('/api/loadFractal/')) {
            count(req.ip).catch((error) => console.error('Visit not counted:', error));
        }
        next();
    });

    app.get(
        '/api/metrics',
        answer(async () => {
            const [total, days, uniqueVisitors] = await Promise.all([
                visits.findOne({ _id: 'total' }),
                visits
                    .find({ date: { $exists: true } })
                    .sort({ date: -1 })
                    .toArray(),
                visitors.countDocuments(),
            ]);
            return {
                totalVisits: total?.count || 0,
                dailyVisits: days.map(({ date, count: n }) => ({ date, count: n })),
                uniqueVisitors,
            };
        }),
    );

    // ---- fractals ----

    // The site encodes them in base64. What's inside is its own business: see src/fractal.js
    app.post(
        '/api/saveFractal',
        answer(async (req) => {
            const { encodedState } = req.body;
            if (typeof encodedState !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(encodedState)) {
                throw new Refusal(400, 'Not a fractal');
            }
            const { insertedId } = await saved.insertOne({ encodedState, createdAt: new Date() });
            return { id: insertedId.toString() };
        }),
    );

    app.get(
        '/api/loadFractal/:id',
        answer(async (req) => {
            const fractal = await saved.findOne({ _id: toId(req.params.id) });
            if (!fractal) throw new Refusal(404, 'Fractal not found');
            return { encodedState: fractal.encodedState };
        }),
    );

    app.get(
        '/api/randomFractal',
        answer(async () => {
            const [drawn] = await pool.aggregate([{ $sample: { size: 1 } }]).toArray();
            if (!drawn) throw new Refusal(404, 'No random fractals available');
            return { id: drawn.fractalId };
        }),
    );

    app.post(
        '/api/getFractalName',
        rateLimit({ windowMs: MINUTE, limit: 6, handler: (req, res) => res.json({ name: NAMELESS }) }),
        answer(async (req) => {
            const [, mimeType, data] =
                String(req.body.imageData).match(/^data:(image\/(?:png|jpeg));base64,(.+)$/) || [];
            if (!data) throw new Refusal(400, 'Not a picture');
            try {
                return { name: await nameImage({ mimeType, data }) };
            } catch (error) {
                console.error('Error getting fractal name:', error);
                return { name: NAMELESS };
            }
        }),
    );

    // What went wrong in somebody's browser: see src/trouble/report.js. Kept for a while, then dropped.
    app.post(
        '/api/trouble',
        rateLimit({ windowMs: 15 * MINUTE, limit: 30 }),
        answer(async (req) => {
            const { report } = req.body;
            if (typeof report !== 'string' || report.length > LONGEST_REPORT) throw new Refusal(400, 'Not a report');
            await troubles.insertOne({ createdAt: new Date(), report });
            return {};
        }),
    );

    // What people do: see src/usage.js. Only totals per day are kept.
    app.post(
        '/api/usage',
        rateLimit({ windowMs: 15 * MINUTE, limit: 100 }),
        answer(async (req) => {
            const { what, again } = req.body;
            if (!DEEDS.has(what)) throw new Refusal(400, 'Nothing to count');
            const day = new Date().toISOString().slice(0, 10);
            const counts = again === true ? { [what]: 1, [`${what}Again`]: 1 } : { [what]: 1 };
            await usage.updateOne({ _id: day }, { $inc: counts }, { upsert: true });
            return {};
        }),
    );

    // ---- the admin page ----

    if (!adminPassword) console.warn('No adminPassword in dbConfig.json: admin routes are closed.');

    // ten wrong passwords per address, then a quarter of an hour's wait
    app.use(
        '/api/admin',
        rateLimit({
            windowMs: 15 * MINUTE,
            limit: 10,
            skipSuccessfulRequests: true,
            message: { error: 'Too many attempts' },
        }),
        (req, res, next) => {
            const { password } = req.body;
            // comparing digests takes the same time however much of a guess is right
            const known =
                adminPassword &&
                typeof password === 'string' &&
                timingSafeEqual(digest(password), digest(adminPassword));
            next(known ? undefined : new Refusal(401, 'Unauthorized'));
        },
    );

    app.post(
        '/api/admin/getAllFractals',
        answer(async () => {
            const [all, drawn] = await Promise.all([
                saved.find().sort({ createdAt: -1 }).project({ createdAt: 1 }).toArray(),
                pool.find().toArray(),
            ]);
            const inPool = new Set(drawn.map(({ fractalId }) => fractalId));
            return {
                fractals: all.map(({ _id, createdAt }) => ({
                    id: _id.toString(),
                    createdAt,
                    isInRandomPool: inPool.has(_id.toString()),
                })),
            };
        }),
    );

    app.post(
        '/api/admin/getTroubles',
        answer(async () => ({
            troubles: await troubles.find().sort({ createdAt: -1 }).limit(200).toArray(),
        })),
    );

    app.post(
        '/api/admin/getUsage',
        answer(async () => ({ days: await usage.find().sort({ _id: -1 }).limit(60).toArray() })),
    );

    app.post(
        '/api/admin/addToRandomPool',
        answer(async (req) => {
            const { fractalId } = req.body;
            if (!(await saved.findOne({ _id: toId(fractalId) }))) throw new Refusal(404, 'Fractal not found');
            await pool.updateOne({ fractalId }, { $setOnInsert: { fractalId, addedAt: new Date() } }, { upsert: true });
            return {};
        }),
    );

    app.post(
        '/api/admin/removeFromRandomPool',
        answer(async (req) => {
            await pool.deleteOne({ fractalId: toId(req.body.fractalId).toString() });
            return {};
        }),
    );

    // ---- the site ----

    app.use('/api', (req, res, next) => next(new Refusal(404, 'No such route')));
    // these have a hash of their contents in their names, so a missing one is from an earlier version
    app.use('/assets', express.static(path.join(site, 'assets'), { immutable: true, maxAge: '1y' }));
    app.use('/assets', (req, res, next) => next(new Refusal(404, 'No such file')));
    app.use(express.static(site));
    // the page works out what to show from the address
    app.use((req, res) => res.sendFile(path.join(site, 'index.html')));

    app.use((error, req, res, next) => {
        if (res.headersSent) {
            next(error);
            return;
        }
        const { status = 500 } = error;
        if (status >= 500) console.error(error);
        res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server' : error.message });
    });

    return app;
}

module.exports = { createApp };
