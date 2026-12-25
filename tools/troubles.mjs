// Prints what has gone wrong in people's browsers lately, newest first. The admin password comes in on stdin:
//
//   agentbox login use juliascope.com/admin -- node tools/troubles.mjs [how many] [site]
const [, , count = 5, site = 'https://juliascope.com'] = process.argv;

let password = '';
for await (const chunk of process.stdin) password += chunk;
const response = await fetch(`${site}/api/admin/getTroubles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: password.trim() }),
});
if (!response.ok) throw new Error(`The server says ${response.status}`);
for (const { createdAt, report } of (await response.json()).troubles.slice(0, count)) {
    const { reason, path, age, device, state, fractal, diary } = JSON.parse(report);
    console.log(`\n${createdAt}  ${reason} at ${path}, ${Math.round(age / 1000)} s after opening`);
    console.log(' ', JSON.stringify(device));
    console.log(' ', JSON.stringify(state));
    if (fractal) console.log(' ', JSON.stringify(fractal));
    for (const [at, what, details] of diary) {
        console.log(`  ${(at / 1000).toFixed(1).padStart(8)} s  ${what} ${details ? JSON.stringify(details) : ''}`);
    }
}
