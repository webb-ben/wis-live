// Refreshes public/assets/data/hydrometric-stations.json, ECCC's real-time hydrometric
// stations (number -> position, name, province), from its OGC API:
//
//   node scripts/hydrometric-stations.mjs
//
// A snapshot rather than a request from each page: the collection is 16 MB as GeoJSON,
// and stations change rarely. Only real-time ones publish through WIS2
import { writeFileSync } from 'node:fs';

const URL = 'https://api.weather.gc.ca/collections/hydrometric-stations/items?lang=en&f=json&limit=10000&REAL_TIME=1';
const OUT = new globalThis.URL('../public/assets/data/hydrometric-stations.json', import.meta.url);

const response = await fetch(URL);
if (!response.ok) throw new Error(`HTTP ${response.status}`);
const { features } = await response.json();
const stations = {};
for (const f of features) {
    const p = f.properties;
    if (p.REAL_TIME !== 1 || !f.geometry || f.geometry.type !== 'Point') continue;
    const [lon, lat] = f.geometry.coordinates.map((v) => Math.round(v * 1e5) / 1e5);
    stations[p.STATION_NUMBER] = [lon, lat, p.STATION_NAME, p.PROV_TERR_STATE_LOC];
}
writeFileSync(OUT, `${JSON.stringify({
    source: 'https://api.weather.gc.ca/collections/hydrometric-stations',
    fetched: new Date().toISOString().slice(0, 10),
    stations,
})}\n`);
console.log(`${Object.keys(stations).length} stations`);
