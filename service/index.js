// Starts the server: node index.js [port]. Needs dbConfig.json, which isn't in git, with dbUsername,
// dbPassword, dbHostname, geminiKey and adminPassword.
const path = require('path');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { MongoClient } = require('mongodb');
const { createApp } = require('./app.js');
const config = require('./dbConfig.json');

const port = process.argv[2] || 3000;
const PROMPT =
    "Give this fractal a one to three word name roughly describing it, probably ending in Fractal or something of the sort. Try to make it creative but memorable and elegant, and avoid the word 'rainbow.' Reply with just that name, nothing else.";

const model = new GoogleGenerativeAI(config.geminiKey).getGenerativeModel({ model: 'gemini-flash-lite-latest' });

async function nameImage(image) {
    const { response } = await model.generateContent([PROMPT, { inlineData: image }]);
    return response.text().trim().replace(/\.$/, '');
}

async function start() {
    const client = new MongoClient(`mongodb+srv://${config.dbUsername}:${config.dbPassword}@${config.dbHostname}`);
    await client.connect();
    const fractals = client.db('fractals');
    const metrics = client.db('metrics');
    await metrics.collection('pageVisits').createIndex({ date: 1 });
    await metrics.collection('uniqueVisitors').createIndex({ ip: 1 }, { unique: true });
    await metrics.collection('troubles').createIndex({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

    const app = createApp({
        fractals,
        metrics,
        adminPassword: config.adminPassword,
        nameImage,
        site: path.join(__dirname, 'public'),
    });
    app.listen(port, () => console.log(`Listening on port ${port}`));
}

start().catch((error) => {
    console.error('Could not start:', error.message);
    process.exit(1);
});
