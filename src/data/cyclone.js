// Tropical cyclone track forecasts in BUFR (template 3 16 082; ECMWF's ensemble, JSXX..ECEP on
// the GTS, and deterministic ones like it): one subset per ensemble member, each a storm
// (001025 storm identifier, 001027 its name), its run (004001-004005) and, at each forecast
// step (008021 = 4, then 004024 hours), the storm's centre (008005 = 1, or 4 at the analysis)
// with its central pressure (010051), and where its strongest wind is (008005 = 3) with that
// wind (011012). Missing values are left out of the decoded rows, so a member that lost the
// storm simply has no positions after that step.
//
// These are forecasts, not observations: rather than a point per member (where the first
// position that happened to be there would put it), each file is drawn as tracks, as ECMWF
// draws them: every member a thin grey line, faded by how few of the ensemble have the storm,
// and the ensemble mean, where at least half the ensemble has it, a dark line with a dot
// every 12 hours coloured by its central pressure. Hovering a storm brings it forward and
// dims the rest, and a member's track under the mouse lights up with its pressure dots; a click
// shows its tables in the top-right panel, and a time picked there (hover or click a row) shows every member's position then as squares. Each storm keeps only its latest run
import maplibregl from 'maplibre-gl';
import { esc } from '../lib/util.js';
import { effectiveHidden } from '../map/layers.js';
import { reduceMotion } from '../map/pulses.js';
import { subscribe } from '../state.js';
import { track } from '../lib/analytics.js';
import { FORECAST_PAGE } from '../page.js';

const STORMS_MAX = 40;
const storms = new Map();  // storm key -> { key, storm, name, centre, run, layer, total, members, mean }
let map = null;
let deps = { pointAt: () => null };
let panel = null;  // the storm shown, in the top-right column (stormPanel)
let hovered = null;   // the storm under the mouse (or its row in the list)
let hoveredMember = null;  // { storm, member }: the member track under the mouse
let selected = null;  // { storm, member, h } while it is shown in the panel: h the time its members are shown at
// Each centre's ensemble size: the highest member number it has sent. A file holds only the
// members that have its storm, so this is how a storm two members form is told from one all have
const ensembleSize = new Map();

// Central pressure (hPa) colours, ECMWF's bins: [below, colour]
const PRESSURE = [[920, '#000000'], [950, '#6b1205'], [965, '#e03131'], [975, '#f76707'],
    [990, '#fcc419'], [1005, '#22b8cf'], [Infinity, '#adb5bd']];
const NO_PRESSURE = '#ffffff';
function pressureColor(p) {
    return p == null ? NO_PRESSURE : PRESSURE.find(([below]) => p < below)[1];
}
const PRESSURE_EXPR = ['case', ['!', ['has', 'p']], NO_PRESSURE,
    ['step', ['get', 'p'], PRESSURE[0][1], ...PRESSURE.slice(0, -1).flatMap(([below], i) => [below, PRESSURE[i + 1][1]])]];
// A dot's border is its own colour, but for a white one (no pressure), which needs one to show
const PRESSURE_STROKE = ['case', ['!', ['has', 'p']], '#868e96', PRESSURE_EXPR[3]];
// A dot's radius by zoom: small when the whole ocean basin is in view, full size close up
const byZoom = (far, near) => ['interpolate', ['linear'], ['zoom'], 2, far, 5, near];

// The colour bar, ECMWF's: the bins with their bounds between them
export function pressureScaleHtml() {
    return `<div class="cyclone-scale" title="Central pressure (hPa)">${PRESSURE.map(([, color], i) =>
        `<span style="background:${color}"${i ? ` data-at="${PRESSURE[i - 1][0]}"` : ''}></span>`).join('')}</div>
        <div class="cyclone-scale-label">Central pressure (hPa)</div>`;
}

// Whether a subset's decoded rows ([descriptor, name, value, unit]) are a cyclone track:
// a storm identifier, forecast steps and meteorological attribute significance
export function isCycloneTrack(rows) {
    var ids = new Set((rows || []).map((r) => r[0]));
    return (ids.has(1025) || ids.has(1027)) && ids.has(4024) && ids.has(8005);
}

// One member's track from its rows: { storm, name, centre, member, run (ms), points:
// [{ h, lat, lon, p (hPa), wind (m/s) }] in step order, only steps with a position }
export function cycloneTrack(rows) {
    var out = { storm: null, name: null, centre: null, member: null, run: null, points: [] };
    var date = {};
    var at = new Map();  // hours -> point
    var h = 0, sig = null, lat = null;
    var point = () => {
        if (!at.has(h)) at.set(h, { h, lat: null, lon: null, p: null, wind: null });
        return at.get(h);
    };
    for (var [id, , v] of rows) {
        if (id === 1025) out.storm = String(v).trim();
        else if (id === 1027) out.name = String(v).trim();
        else if (id === 1033 && out.centre == null) out.centre = v;
        else if (id === 1091) out.member = v;
        else if (id >= 4001 && id <= 4005 && !(id in date)) date[id] = v;
        else if (id === 4024) h = v;
        else if (id === 8005) { sig = v; lat = null; }
        else if (id === 5001 || id === 5002) lat = v;
        else if ((id === 6001 || id === 6002) && lat != null) {
            // The storm's centre: at the analysis, its position there (4) beats the warning's (1)
            if (sig === 1 || sig === 4) {
                var p = point();
                if (p.lat == null || sig === 4) { p.lat = lat; p.lon = v; }
            }
            lat = null;
        } else if (id === 10051 && (sig === 1 || sig === 4)) point().p = v / 100;
        else if (id === 11012 && sig === 3) point().wind = v;
    }
    if (date[4001]) out.run = Date.UTC(date[4001], (date[4002] || 1) - 1, date[4003] || 1, date[4004] || 0, date[4005] || 0);
    out.points = [...at.values()].filter((p) => p.lat != null && p.lon != null).sort((a, b) => a.h - b.h);
    return out;
}

// Longitudes made continuous along a track, so one crossing 180° doesn't streak across the map
function unwrapped(points) {
    var prev = null;
    return points.map((p) => {
        var lon = p.lon;
        if (prev != null) while (lon - prev > 180) lon -= 360;
        if (prev != null) while (prev - lon > 180) lon += 360;
        prev = lon;
        return { ...p, lon };
    });
}

// The ensemble mean at each step at least half the ensemble (size, when known, else the
// members with any position) still has. A storm only a few members form has none: the
// mean of two unrelated tracks is a place neither goes
function ensembleMean(members, size) {
    var tracks = members.filter((m) => m.points.length);
    if (tracks.length <= 1) return size ? [] : tracks.length ? tracks[0].points : [];
    var need = (size || tracks.length) / 2;
    var steps = new Map();
    for (var m of tracks) for (var p of m.points) {
        if (!steps.has(p.h)) steps.set(p.h, []);
        steps.get(p.h).push(p);
    }
    var ref = tracks[0].points[0].lon;
    var mean = [];
    for (var [h, ps] of [...steps].sort((a, b) => a[0] - b[0])) {
        if (ps.length < need) continue;
        var avg = (key) => {
            var vs = ps.map((p) => p[key]).filter((v) => v != null);
            return vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : null;
        };
        // Longitudes near the first member's start, so the mean of 179° and -179° is 180°
        var lons = ps.map((p) => p.lon + Math.round((ref - p.lon) / 360) * 360);
        mean.push({ h, lat: avg('lat'), lon: lons.reduce((a, b) => a + b, 0) / lons.length,
            p: avg('p'), wind: avg('wind'), members: ps.length });
    }
    return mean;
}

// The share of the ensemble that has the storm, or null when that isn't known
function shareOf(s) {
    var size = ensembleSize.get(s.centre);
    return s.total > 1 && size >= 10 ? Math.min(1, s.members.length / size) : null;
}

// A decoded file's subsets (each its rows), from decodeQueue: drawn as its storm's tracks.
// layer: the legend row whose switch shows or hides them (the decode layer it came by)
export function addCycloneFile(job, subsetRows, layer) {
    var members = subsetRows.map(cycloneTrack).filter((m) => m.points.length);
    if (!members.length) return 0;
    var first = members[0];
    var centre = centreName(first.centre, job.topic);
    var top = Math.max(0, ...members.map((m) => m.member || 0));
    if (top > (ensembleSize.get(centre) || 0)) ensembleSize.set(centre, top);
    var size = subsetRows.length > 1 && ensembleSize.get(centre) >= 10 ? ensembleSize.get(centre) : null;
    var key = `${first.centre}|${first.storm || first.name}`;
    var old = storms.get(key);
    if (old && old.run > (first.run || 0)) return 0;  // An older run than the one drawn
    storms.delete(key);
    storms.set(key, { key, storm: first.storm, name: first.name && first.name !== first.storm ? first.name : null,
        centre, run: first.run, layer, total: subsetRows.length,
        members: members.map((m) => ({ member: m.member, points: unwrapped(m.points) })), mean: unwrapped(ensembleMean(members, size)) });
    if (storms.size > STORMS_MAX) storms.delete(storms.keys().next().value);
    redraw();
    return members.length;
}

const CENTRES = { 98: 'ECMWF', 7: 'NCEP', 34: 'JMA', 74: 'Met Office', 54: 'ECCC', 38: 'CMA', 85: 'Météo-France' };
function centreName(id, topic) {
    return CENTRES[id] || (id != null ? `Centre ${id}` : (topic || '').split('/a/wis2/')[1]?.split('/', 1)[0]) || '';
}

const point = (props, p) => ({ type: 'Feature', properties: p.p != null ? { ...props, p: p.p } : props,
    geometry: { type: 'Point', coordinates: [p.lon, p.lat] } });

function redraw() {
    if (!map || !map.getSource('cyclones')) return;
    var hidden = effectiveHidden();
    var features = [];
    // The likeliest storms last, so they're drawn over the rest
    var list = [...storms.values()].filter((s) => !hidden.includes(s.layer))
        .sort((a, b) => (shareOf(a) ?? 1) - (shareOf(b) ?? 1));
    for (var s of list) {
        var share = shareOf(s) ?? 1;
        s.members.forEach((m, i) => {
            if (m.points.length > 1) features.push({ type: 'Feature', properties: { kind: 'member', storm: s.key, member: i, share },
                geometry: { type: 'LineString', coordinates: m.points.map((p) => [p.lon, p.lat]) } });
            // Where the member first has the storm: at the start, or where it forms later on
            features.push(point({ kind: 'begin', storm: s.key, member: i }, m.points[0]));
        });
        if (s.mean.length > 1) features.push({ type: 'Feature', properties: { kind: 'mean', storm: s.key },
            geometry: { type: 'LineString', coordinates: s.mean.map((p) => [p.lon, p.lat]) } });
        s.mean.forEach((p, i) => {
            if (p.h % 12 === 0 || i === 0) features.push(point({ kind: i === 0 ? 'start' : 'step', storm: s.key, h: p.h }, p));
        });
    }
    map.getSource('cyclones').setData({ type: 'FeatureCollection', features });
    if (selected && !storms.has(selected.storm)) closeStorm();
    drawPositions();
    if (FORECAST_PAGE) renderCycloneList();
}

// The selected storm's members where each is at the time picked: squares coloured by pressure
function drawPositions() {
    var source = map && map.getSource('cyclone-positions');
    if (!source) return;
    var s = selected && storms.get(selected.storm);
    var features = [];
    if (s && selected.h != null) {
        s.members.forEach((m, i) => {
            var p = m.points.find((q) => q.h === selected.h);
            if (p) features.push(point({ kind: 'position', storm: s.key, member: i, h: p.h }, p));
        });
    }
    // The member lit (hovered, else picked): its track every 12 hours, a dot coloured by its pressure then
    var shown = shownMember();
    var lit = shown && storms.get(shown.storm)?.members[shown.member];
    if (lit) {
        lit.points.filter((p, i) => p.h % 12 === 0 || i === 0)
            .forEach((p) => features.push(point({ kind: 'track', storm: shown.storm, member: shown.member, h: p.h }, p)));
    }
    source.setData({ type: 'FeatureCollection', features });
}

// Brings the hovered storm forward and dims the rest; only its members' starts show
// While a storm is shown in the panel, it's the only one drawn and the legend makes way for it
function applyFocus() {
    if (!map || !map.getLayer('cyclone-members')) return;
    var focus = selected ? selected.storm : hovered;
    var only = selected ? ['==', ['get', 'storm'], selected.storm] : true;
    var kind = (...kinds) => ['all', ['in', ['get', 'kind'], ['literal', kinds]], only];
    map.setFilter('cyclone-members', kind('member'));
    map.setFilter('cyclone-mean', kind('mean'));
    map.setFilter('cyclone-steps', kind('step', 'start'));
    map.getContainer().classList.toggle('cyclone-viewing', !!selected);
    var mine = ['==', ['get', 'storm'], focus || ''];
    var shown = shownMember();
    var member = shown && shown.storm === focus ? shown.member : -1;
    var pick = ['all', mine, ['==', ['get', 'member'], member]];
    var by = (on, off, normal) => (focus ? ['case', mine, on, off] : normal);
    map.setPaintProperty('cyclone-members', 'line-color', ['case', pick, '#1c7ed6', '#868e96']);
    map.setPaintProperty('cyclone-members', 'line-width', ['case', pick, 2.5, 1]);
    map.setPaintProperty('cyclone-members', 'line-opacity', ['case', pick, 1,
        by(0.7, 0.06, ['interpolate', ['linear'], ['get', 'share'], 0, 0.2, 0.5, 0.5])]);
    map.setPaintProperty('cyclone-mean', 'line-opacity', by(1, 0.12, 0.9));
    for (var prop of ['circle-opacity', 'circle-stroke-opacity']) map.setPaintProperty('cyclone-steps', prop, by(1, 0.12, 1));
    map.setFilter('cyclone-begins', ['all', ['==', ['get', 'kind'], 'begin'], mine]);
}

// The member whose track is lit (blue, its pressure dots): the one under the mouse, else
// the one picked in the panel
function shownMember() {
    if (hoveredMember && (!selected || selected.storm === hoveredMember.storm)) return hoveredMember;
    return selected && selected.member != null ? { storm: selected.storm, member: selected.member } : null;
}

function setHovered(key, member = null) {
    var same = (a, b) => (a && a.storm) === (b && b.storm) && (a && a.member) === (b && b.member);
    var next = member != null ? { storm: key, member } : null;
    if (hovered === key && same(hoveredMember, next)) return;
    var redrawDots = !same(hoveredMember, next);
    hovered = key;
    hoveredMember = next;
    applyFocus();
    if (redrawDots) drawPositions();
}

// The storm's details sit in the top-right column under the legend, not in a popup on
// the map, so they never cover the tracks they describe
function stormPanel() {
    if (panel && panel.isConnected) return panel;
    var column = map.getContainer().querySelector('.maplibregl-ctrl-top-right');
    if (!column) return null;
    panel = document.createElement('section');
    panel.className = 'maplibregl-ctrl map-key cyclone-panel';
    panel.setAttribute('aria-label', 'Tropical cyclone forecast');
    panel.hidden = true;
    column.appendChild(panel);
    // Refitted when the window or the world map panel changes size
    window.addEventListener('resize', fitPanel);
    var corner = map.getContainer().querySelector('.maplibregl-ctrl-bottom-right');
    if (corner && window.ResizeObserver) new ResizeObserver(fitPanel).observe(corner);
    return panel;
}

// The panel ends above the world map in the bottom right, however tall that is now
// (it can be minimized, and the window resized), and scrolls inside
function fitPanel() {
    if (!panel || panel.hidden) return;
    var container = map.getContainer();
    var below = [...container.querySelectorAll('.maplibregl-ctrl-bottom-right > *')].filter((el) => el.offsetParent);
    var floor = below.length ? Math.min(...below.map((el) => el.getBoundingClientRect().top)) : container.getBoundingClientRect().bottom;
    panel.style.maxHeight = `${Math.max(120, floor - panel.getBoundingClientRect().top - 10)}px`;
}

function closeStorm() {
    if (panel) {
        panel.hidden = true;
        panel.replaceChildren();
    }
    selected = null;
    applyFocus();
    drawPositions();
}

// Shows a storm in the panel: member, the one picked (else the mean); h, the time shown
function openStorm(s, member, h, from) {
    var box = stormPanel();
    if (!box) return;
    selected = { storm: s.key, member, h: h ?? null };
    var el = document.createElement('div');
    el.innerHTML = `<div class="map-key-heading">Cyclone track forecast</div>`
        + `<button type="button" class="map-key-min-toggle cyclone-close" aria-label="Close" title="Close">×</button>${stormHtml(s, member)}`;
    box.replaceChildren(el);
    box.hidden = false;
    box.scrollTop = 0;
    // A row's time (hover, or a click to keep it) shows the members' positions then
    var kept = selected.h;
    var show = (h) => {
        if (!selected || selected.storm !== s.key) return;
        selected.h = h;
        el.querySelectorAll('tr[data-h]').forEach((tr) => tr.classList.toggle('cyclone-at', Number(tr.dataset.h) === h));
        drawPositions();
    };
    el.addEventListener('mouseover', (e) => {
        var tr = e.target.closest('tr[data-h]');
        if (tr) show(Number(tr.dataset.h));
    });
    el.addEventListener('mouseleave', () => show(kept));
    el.addEventListener('click', (e) => {
        if (e.target.closest('.cyclone-close')) { closeStorm(); return; }
        var tr = e.target.closest('tr[data-h]');
        if (tr) { kept = Number(tr.dataset.h); show(kept); return; }
        var row = e.target.closest('tr[data-member]');
        if (row) { openStorm(s, Number(row.dataset.member), null, 'members'); return; }
        if (e.target.closest('[data-mean]')) openStorm(s, null, selected.h, 'mean');
    });
    show(selected.h);
    applyFocus();
    fitPanel();
    track('cyclone_open', { storm: s.storm, centre: s.centre, from });
}

// Every point of a storm's tracks, for zooming to it
function stormBounds(s) {
    var bounds = new maplibregl.LngLatBounds();
    for (var m of s.members) for (var p of m.points) bounds.extend([p.lon, p.lat]);
    return bounds;
}

// Lowest pressure and strongest wind over a set of points
function extremes(points) {
    var ps = points.map((p) => p.p).filter((v) => v != null), ws = points.map((p) => p.wind).filter((v) => v != null);
    return { p: ps.length ? Math.min(...ps) : null, wind: ws.length ? Math.max(...ws) : null };
}

const swatch = (p) => `<i class="cyclone-swatch" style="background:${pressureColor(p)}"></i>`;

// "2 of 51 members (4%)", or "ensemble, 2 members" when the ensemble's size isn't known
function membersText(s) {
    if (s.total <= 1) return 'forecast';
    var share = shareOf(s);
    return share != null ? `${s.members.length} of ${ensembleSize.get(s.centre)} members (${Math.round(share * 100)}%)`
        : `${s.members.length} members`;
}

// On the forecasts page, the storms above the forecast products: hovering one brings it
// forward on the map, a click zooms to its tracks and shows it in the panel
function renderCycloneList() {
    var section = document.querySelector('.legend-section-forecast');
    if (!section) return;
    var box = section.querySelector('.forecast-cyclones');
    if (!box) {
        box = document.createElement('div');
        box.className = 'forecast-cyclones';
        var products = section.querySelector('.forecast-products');
        products ? products.before(box) : section.appendChild(box);
        var stormOf = (e) => {
            var button = e.target.closest('button[data-storm]');
            return button && storms.get(button.dataset.storm);
        };
        box.addEventListener('click', (e) => {
            var s = stormOf(e);
            if (!s) return;
            openStorm(s, null, null, 'list');
            // Clear of the panel on the right, where it sits beside the map
            var wide = map.getContainer().clientWidth > 900;
            map.fitBounds(stormBounds(s), { padding: { top: 60, bottom: 60, left: 60, right: wide ? 440 : 60 }, maxZoom: 6, animate: !reduceMotion });
        });
        box.addEventListener('mouseover', (e) => setHovered(stormOf(e)?.key || null));
        box.addEventListener('mouseleave', () => setHovered(null));
    }
    // The likeliest first, then the latest run
    var list = [...storms.values()].sort((a, b) => (shareOf(b) ?? 1) - (shareOf(a) ?? 1) || (b.run || 0) - (a.run || 0));
    box.hidden = !list.length;
    box.innerHTML = list.length ? `<div class="forecast-centre"><strong>Tropical cyclones</strong><ul>${list.map((s) => {
        var low = extremes(s.mean.length ? s.mean : s.members.flatMap((m) => m.points)).p;
        return `<li><button type="button" data-storm="${esc(s.key)}" title="Zoom to its tracks" style="--cat:${pressureColor(low)}">`
            + `${esc(s.name || s.storm || 'Storm')}${low != null ? ` <span class="forecast-cyclone-p">${low.toFixed(0)} hPa</span>` : ''}`
            + `<small>${esc(s.centre)} ${esc(membersText(s))}${s.run ? ` · run ${validTime(s.run, 0)}` : ''}</small></button></li>`;
    }).join('')}</ul>${pressureScaleHtml()}</div>` : '';
}

function fmt(v, digits = 0) {
    return v == null ? '–' : v.toFixed(digits);
}

const lonText = (lon) => fmt(((lon + 540) % 360) - 180, 1);

// "24/11 12 UTC"
function validTime(run, h) {
    if (!run) return `+${h} h`;
    var d = new Date(run + h * 3600e3);
    return `${d.getUTCDate()}/${d.getUTCMonth() + 1} ${String(d.getUTCHours()).padStart(2, '0')} UTC`;
}

// A track every 12 hours as a table, each row a time whose member positions it shows
// (members: a Members column, for the ensemble mean)
function trackTable(run, points, members) {
    var rows = points.filter((p, i) => p.h % 12 === 0 || i === 0).map((p) => `<tr data-h="${p.h}"><td>+${p.h} h</td><td>${validTime(run, p.h)}</td>
        <td>${fmt(p.lat, 1)}, ${lonText(p.lon)}</td><td>${swatch(p.p)}${fmt(p.p)}</td><td>${fmt(p.wind)}</td>
        ${members ? `<td>${p.members}</td>` : ''}</tr>`).join('');
    return `<table class="grib-products cyclone-table"><tr><th>Lead</th><th>Valid</th><th>Centre</th><th>hPa</th><th>Wind m/s</th>
        ${members ? '<th>Members</th>' : ''}</tr>${rows}</table>`;
}

// ECMWF numbers storms that form during the forecast from 70 (70E: the eastern Pacific's
// first such): there's no storm yet, only members that make one
const isGenesis = (s) => /^([7-9]\d)[A-Z]$/.test(s.storm || '');

function heading(s) {
    var run = s.run ? new Date(s.run).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '';
    var all = extremes(s.members.flatMap((m) => m.points));
    var facts = [all.p != null ? `${swatch(all.p)}lowest ${fmt(all.p)} hPa` : '', all.wind != null ? `top wind ${fmt(all.wind)} m/s` : '']
        .filter(Boolean).join(' · ');
    return `<div class="cyclone-head"><strong>${isGenesis(s) ? 'Possible new storm' : 'Tropical cyclone'} ${esc(s.name || s.storm || '')}</strong>
        <small>${esc(s.centre)} ${s.total > 1 ? 'ensemble' : ''} · run ${esc(run)}</small></div>
        <div class="cyclone-facts">${s.total > 1 ? `<b>${esc(membersText(s))}</b> ${isGenesis(s) ? 'form it' : 'have it'}` : ''}
        ${facts ? `<span>${facts}</span>` : ''}</div>`;
}

// Each member in a line: when it has the storm, where it starts, its deepest pressure and strongest wind
function membersTable(s, picked) {
    var rows = s.members.map((m, i) => {
        var x = extremes(m.points);
        var a = m.points[0], b = m.points[m.points.length - 1];
        return `<tr data-member="${i}"${i === picked ? ' class="cyclone-at"' : ''} title="Show this member's track"><td>${m.member ?? '–'}</td>
            <td>+${a.h}–${b.h} h</td><td>${fmt(a.lat, 1)}, ${lonText(a.lon)}</td><td>${swatch(x.p)}${fmt(x.p)}</td><td>${fmt(x.wind)}</td></tr>`;
    }).join('');
    return `<table class="grib-products cyclone-table cyclone-members"><tr><th>Member</th><th>Has it</th><th>Starts at</th><th>Lowest hPa</th><th>Top wind</th></tr>${rows}</table>`;
}

// A storm in the panel: the member picked (its track), else the ensemble mean, and every member
function stormHtml(s, member) {
    var m = member != null ? s.members[member] : null;
    var parts = [heading(s)];
    if (m) {
        parts.push(`<div class="cyclone-sub">Member ${m.member ?? ''}${s.mean.length > 1 ? ' <button type="button" class="cyclone-link" data-mean>Ensemble mean</button>' : ''}</div>`,
            trackTable(s.run, m.points, false));
    } else if (s.mean.length > 1) {
        parts.push(`<div class="cyclone-sub">Ensemble mean <small>where at least half the ensemble has it; point at a time to see every member then</small></div>`,
            trackTable(s.run, s.mean, s.total > 1));
    } else if (s.members.length > 1) {
        parts.push(`<p class="cyclone-note">Too few members have this storm for an ensemble mean: each grey line is one member's track.</p>`);
    }
    if (s.members.length > 1) {
        var open = !m && s.mean.length <= 1;
        parts.push(`<details class="cyclone-all"${open ? ' open' : ''}><summary>All ${s.members.length} members</summary>${membersTable(s, member)}</details>`);
    }
    parts.push(pressureScaleHtml());
    return `<div class="cyclone-popup">${parts.join('')}</div>`;
}

// The message popup's view of one decoded member (popup.js renderDecoded)
export function cycloneMemberHtml(rows) {
    var t = cycloneTrack(rows);
    var s = { name: t.name, storm: t.storm, centre: centreName(t.centre), run: t.run, total: 1, members: [t], mean: [] };
    var drawn = [...storms.values()].some((x) => x.storm === t.storm);
    return `<div class="cyclone-popup">${heading(s)}${t.points.length ? trackTable(t.run, t.points, false) : '<p>This member has no positions.</p>'}
        ${drawn ? '<p class="cyclone-note">Every member is drawn on the map: click a track for all of them.</p>' : ''}</div>`;
}

export function initCyclones(options) {
    deps = { ...deps, ...options };
    map = options.map;
    subscribe(['hiddenLayers'], redraw);
}

export function addCycloneLayers(before) {
    var empty = { type: 'FeatureCollection', features: [] };
    map.addSource('cyclones', { type: 'geojson', data: empty });
    map.addSource('cyclone-positions', { type: 'geojson', data: empty });
    var kind = (...kinds) => ['in', ['get', 'kind'], ['literal', kinds]];
    map.addLayer({ id: 'cyclone-members', type: 'line', source: 'cyclones', filter: kind('member'),
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#868e96', 'line-width': 1 } }, before);
    map.addLayer({ id: 'cyclone-mean', type: 'line', source: 'cyclones', filter: kind('mean'),
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#212529', 'line-width': 2 } }, before);
    // Where each member first has the storm: small open rings, for the storm in focus only
    map.addLayer({ id: 'cyclone-begins', type: 'circle', source: 'cyclones', filter: kind('begin'),
        paint: { 'circle-color': '#ffffff', 'circle-radius': 3, 'circle-stroke-color': '#495057', 'circle-stroke-width': 1.5 } }, before);
    // The mean every 12 hours, coloured by central pressure; its start bigger
    map.addLayer({ id: 'cyclone-steps', type: 'circle', source: 'cyclones', filter: kind('step', 'start'),
        paint: { 'circle-color': PRESSURE_EXPR,
            'circle-radius': byZoom(['match', ['get', 'kind'], 'start', 3, 1.5], ['match', ['get', 'kind'], 'start', 6, 4]),
            'circle-stroke-color': PRESSURE_STROKE, 'circle-stroke-width': 1 } }, before);
    // The members' positions at the time picked in the panel
    // The member picked: its track every 12 hours, coloured by central pressure
    map.addLayer({ id: 'cyclone-track-steps', type: 'circle', source: 'cyclone-positions', filter: kind('track'),
        paint: { 'circle-color': PRESSURE_EXPR, 'circle-radius': byZoom(1.5, 4), 'circle-stroke-color': PRESSURE_STROKE, 'circle-stroke-width': 1 } }, before);
    map.addLayer({ id: 'cyclone-positions', type: 'symbol', source: 'cyclone-positions', filter: kind('position'),
        layout: { 'icon-image': 'square', 'icon-size': byZoom(0.3, 0.6), 'icon-allow-overlap': true, 'icon-ignore-placement': true },
        paint: { 'icon-color': PRESSURE_EXPR, 'icon-halo-color': PRESSURE_STROKE, 'icon-halo-width': 1 } }, before);
    var layers = ['cyclone-members', 'cyclone-begins', 'cyclone-mean', 'cyclone-steps', 'cyclone-track-steps', 'cyclone-positions'];
    var hitsAt = (pt) => map.queryRenderedFeatures([[pt.x - 4, pt.y - 4], [pt.x + 4, pt.y + 4]], { layers });
    map.on('click', (e) => {
        if (deps.pointAt(e.point)) return;  // An observation there takes the click
        var hits = hitsAt(e.point);
        // The storm in focus first; then the mean (or its dots), else the member clicked
        var focus = hovered || (selected && selected.storm);
        var ofFocus = hits.filter((f) => f.properties.storm === focus);
        var pool = ofFocus.length ? ofFocus : hits;
        var hit = pool.find((f) => ['step', 'start'].includes(f.properties.kind)) || pool.find((f) => f.properties.kind === 'mean')
            || pool.find((f) => f.layer.id === 'cyclone-positions') || pool[0];
        var s = hit && storms.get(hit.properties.storm);
        if (!s) return;
        var member = ['member', 'begin', 'track', 'position'].includes(hit.properties.kind) ? Number(hit.properties.member) : null;
        var h = hit.properties.h != null ? Number(hit.properties.h) : null;
        openStorm(s, member, h, 'map');
    });
    // Hovering a storm brings it forward, and a member's track (not the mean's) lights up.
    // Within a few pixels, as the member lines are a pixel wide
    var pointing = false;
    map.on('mousemove', (e) => {
        var hits = hitsAt(e.point);
        if (hits.length || pointing) map.getCanvas().style.cursor = hits.length ? 'pointer' : '';
        pointing = hits.length > 0;
        if (!hits.length) { setHovered(null); return; }
        var storm = hits.some((f) => f.properties.storm === hovered) ? hovered : hits[0].properties.storm;
        var ofStorm = hits.filter((f) => f.properties.storm === storm);
        var onMean = ofStorm.some((f) => ['mean', 'step', 'start'].includes(f.properties.kind));
        // The member already lit while it's still under the mouse, else the first there
        var members = ofStorm.filter((f) => ['member', 'begin', 'track'].includes(f.properties.kind));
        var keep = hoveredMember && members.find((f) => Number(f.properties.member) === hoveredMember.member);
        var m = onMean ? null : (keep || members[0]);
        setHovered(storm, m ? Number(m.properties.member) : null);
    });
    map.getCanvas().addEventListener('mouseleave', () => setHovered(null));
    redraw();
    applyFocus();
}
