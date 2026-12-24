const { MongoClient } = require('mongodb');
const geoip = require('geoip-lite');
const fs = require('fs');
const config = require('./dbConfig.json');

(async () => {
    const mongoUri = `mongodb+srv://${config.dbUsername}:${config.dbPassword}@${config.dbHostname}`;
    const client = new MongoClient(mongoUri);

    try {
        await client.connect();
        const db = client.db('metrics');
        const visitors = await db.collection('uniqueVisitors').find({}).toArray();

        console.log(`Found ${visitors.length} unique visitors. Geolocating...`);

        // Aggregate by city
        const cityMap = {};
        const countryCount = {};
        let resolved = 0;
        let unresolved = 0;

        for (const v of visitors) {
            const geo = geoip.lookup(v.ip);
            if (geo && geo.ll && geo.ll[0] !== 0 && geo.ll[1] !== 0) {
                const key = `${geo.city || 'Unknown'},${geo.country}`;
                if (!cityMap[key]) {
                    cityMap[key] = { city: geo.city || 'Unknown', country: geo.country, ll: geo.ll, count: 0 };
                }
                cityMap[key].count++;
                countryCount[geo.country] = (countryCount[geo.country] || 0) + 1;
                resolved++;
            } else {
                unresolved++;
            }
        }

        const cities = Object.values(cityMap).sort((a, b) => b.count - a.count);
        const countries = Object.entries(countryCount)
            .sort((a, b) => b[1] - a[1])
            .map(([code, count]) => ({ code, count }));

        console.log(`Resolved: ${resolved}, Unresolved: ${unresolved}`);
        console.log(`Top countries:`, countries.slice(0, 10));

        const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>JuliaScope Visitor Map</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #1a1a2e; color: #eee; }
  #map { width: 100vw; height: 100vh; }
  #sidebar {
    position: absolute; top: 10px; right: 10px; z-index: 1000;
    background: rgba(26,26,46,0.95); border-radius: 10px; padding: 16px;
    max-height: 90vh; overflow-y: auto; width: 260px; box-shadow: 0 4px 20px rgba(0,0,0,0.5);
  }
  #sidebar h2 { font-size: 16px; margin-bottom: 4px; color: #7eb8f7; }
  #sidebar .stat { font-size: 13px; color: #aaa; margin-bottom: 12px; }
  #sidebar table { width: 100%; font-size: 13px; border-collapse: collapse; }
  #sidebar td { padding: 3px 6px; border-bottom: 1px solid rgba(255,255,255,0.05); }
  #sidebar td:last-child { text-align: right; font-variant-numeric: tabular-nums; }
  #sidebar .rank { color: #666; width: 20px; }
</style>
</head>
<body>
<div id="map"></div>
<div id="sidebar">
  <h2>JuliaScope Visitors</h2>
  <div class="stat">${resolved.toLocaleString()} located of ${visitors.length.toLocaleString()} unique IPs</div>
  <div class="stat">${cities.length} cities across ${countries.length} countries</div>
  <table>
    ${countries
        .slice(0, 40)
        .map((c, i) => `<tr><td class="rank">${i + 1}</td><td>${c.code}</td><td>${c.count}</td></tr>`)
        .join('\n    ')}
  </table>
</div>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
const cities = ${JSON.stringify(cities)};

const map = L.map('map', { zoomControl: false }).setView([25, 0], 2);
L.control.zoom({ position: 'bottomleft' }).addTo(map);

L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
  attribution: '&copy; OpenStreetMap &copy; CARTO',
  maxZoom: 19
}).addTo(map);

const maxCount = Math.max(...cities.map(c => c.count));

cities.forEach(c => {
  const radius = Math.max(3, Math.sqrt(c.count / maxCount) * 30);
  const opacity = Math.min(0.9, 0.3 + (c.count / maxCount) * 0.6);
  L.circleMarker(c.ll, {
    radius,
    fillColor: '#7eb8f7',
    color: '#4a90d9',
    weight: 1,
    fillOpacity: opacity
  }).bindPopup('<b>' + c.city + ', ' + c.country + '</b><br>' + c.count + ' visitor' + (c.count > 1 ? 's' : ''))
    .addTo(map);
});
</script>
</body>
</html>`;

        fs.writeFileSync('visitor-map.html', html);
        console.log(`\nMap written to service/visitor-map.html — open it in a browser!`);
    } finally {
        await client.close();
    }
})();
