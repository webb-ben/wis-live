// ECCC's hydrometric files (water level and discharge, e.g. BC_08GA076_hourly_hydrometric.csv)
// come with no geometry, but name their station: each is placed at its station, from a
// snapshot of ECCC's real-time stations (scripts/hydrometric-stations.mjs refreshes it).
// The snapshot is fetched with the first such notification; those that come meanwhile
// wait, and are handed back once it's here (onHydrometricReady)
export const HYDROMETRIC_STATIONS = 'assets/data/hydrometric-stations.json';

// The station number (two digits, two letters, three digits) after the province's code
const HYDROMETRIC_FILE = /\/hydrology\/.*\/[A-Z]{2}_(\d{2}[A-Z]{2}\d{3})_[^/]*hydrometric/;
const WAITING_MAX = 500;

let stations = null;  // number -> [lon, lat, name, province]; null until loaded
let loading = null;
let waiting = [];  // [topic, feature, replay] that came while loading
let ready = () => {};

// The station number a notification's file is for, or null if it isn't one of these
export function hydrometricNumber(topic, feature) {
    if (!/\/ca-eccc-msc\/data\/core\/hydrology\//.test(topic)) return null;
    var names = [(feature.properties || {}).data_id, ...(feature.links || []).map((l) => l.href)];
    for (var name of names) {
        var match = HYDROMETRIC_FILE.exec(String(name || ''));
        if (match) return match[1];
    }
    return null;
}

// Its station: { number, coords, name, province }, or null. Undefined while the snapshot
// loads, the notification kept to be handed back
export function hydrometricStation(topic, feature, replay) {
    var number = hydrometricNumber(topic, feature);
    if (!number) return null;
    if (!stations) {
        waiting.push([topic, feature, replay]);
        if (waiting.length > WAITING_MAX) waiting.shift();
        load();
        return undefined;
    }
    var s = stations[number];
    return s ? { number, coords: [s[0], s[1]], name: s[2], province: s[3] } : null;
}

// Called with each notification that waited for the snapshot
export function onHydrometricReady(fn) {
    ready = fn;
}

function load() {
    if (loading) return;
    loading = fetch(HYDROMETRIC_STATIONS)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((data) => { stations = data.stations || {}; })
        .catch((err) => {
            console.debug(`Could not load ${HYDROMETRIC_STATIONS}: ${err.message}`);
            stations = {};  // Not asked again; these stay off the map
        })
        .then(() => {
            var list = waiting;
            waiting = [];
            list.forEach(([topic, feature, replay]) => ready(topic, feature, replay));
        });
}
