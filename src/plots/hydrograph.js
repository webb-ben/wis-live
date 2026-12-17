// ECCC hydrometric CSV (e.g. BC_08GA076_hourly_hydrometric.csv): about two days of
// 5-minute water level and discharge at one station. Shown in the popup as the latest
// values and a hydrograph of both, in the station's own time (each row gives its offset)
//
//   ID,Date,Water Level / Niveau d'eau (m),Grade,Symbol / Symbole,QA/QC,Discharge / Débit (cms),Grade,Symbol / Symbole,QA/QC
//   08GA076,2026-12-14T00:00:00-08:00,1.798,,,1,3.20,,,1
import { esc, svgEl } from '../lib/util.js';
import { timeAgo } from '../lib/format.js';

const ROWS_MAX = 5000;  // A file holds about 600

// QA/QC: real-time data are preliminary until reviewed
const STATUS = { 1: 'Preliminary', 2: 'Reviewed' };

export function isHydrometricCsv(text) {
    var head = text.slice(0, 300).split('\n', 1)[0];
    return /Water Level/i.test(head) && /Discharge/i.test(head);
}

// { station, points: [{ time, local, level, discharge }], status }, oldest first
export function parseHydrometric(text) {
    var lines = text.replace(/^﻿/, '').replace(/\r/g, '').split('\n');
    var head = lines[0].split(',').map((h) => h.trim());
    var col = (re) => head.findIndex((h) => re.test(h));
    var iLevel = col(/^Water Level/i), iFlow = col(/^Discharge/i), iDate = col(/^Date$/i);
    if (iDate < 0 || (iLevel < 0 && iFlow < 0)) return null;
    var num = (s) => (s && s.trim() !== '' && isFinite(Number(s)) ? Number(s) : null);
    var points = [], station = null, status = null;
    for (var line of lines.slice(1, ROWS_MAX + 1)) {
        var c = line.split(',');
        var time = Date.parse(c[iDate] || '');
        if (!isFinite(time)) continue;
        var level = iLevel >= 0 ? num(c[iLevel]) : null, discharge = iFlow >= 0 ? num(c[iFlow]) : null;
        if (level === null && discharge === null) continue;
        station = station || (c[0] || '').trim();
        status = STATUS[(c[iLevel + 3] || c[iFlow + 3] || '').trim()] || status;
        points.push({ time, local: c[iDate].trim(), level, discharge });
    }
    points.sort((a, b) => a.time - b.time);
    return points.length ? { station, points, status } : null;
}

// "2026-12-16 03:35 (UTC−08:00)": the station's clock, as the file gives it
function localLabel(local) {
    var m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?(Z|[+-]\d{2}:\d{2})?$/.exec(local);
    if (!m) return local;
    return `${m[1]} ${m[2]}${m[3] ? ` (UTC${m[3] === 'Z' ? '' : m[3].replace('-', '−')})` : ''}`;
}

export function renderHydrometric(out, data, text, resized) {
    var last = (key) => [...data.points].reverse().find((p) => p[key] !== null);
    var level = last('level'), flow = last('discharge');
    var latest = data.points[data.points.length - 1];
    var first = data.points[0];
    // The change over the last 24 hours, where the file goes back that far
    var change = (key, p) => {
        var then = p && data.points.find((q) => q[key] !== null && q.time >= p.time - 864e5);
        return then && then.time <= p.time - 864e5 + 6e5 ? p[key] - then[key] : null;
    };
    var signed = (v, digits) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(digits);
    var rows = [
        level && ['Water level', `${level.level.toFixed(3)} m${change('level', level) !== null ? ` (${signed(change('level', level), 3)} m in 24 h)` : ''}`],
        flow && ['Discharge', `${flow.discharge.toFixed(2)} m³/s${change('discharge', flow) !== null ? ` (${signed(change('discharge', flow), 2)} in 24 h)` : ''}`],
        ['Observed', `${localLabel(latest.local)}, ${timeAgo(new Date(latest.time).toISOString())}`],
        data.status && ['Status', data.status],
    ].filter(Boolean);
    out.innerHTML = `<table class="pp-table grib-table">${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>
        <div class="hydro-chart"></div>
        <div class="pp-status">${esc(data.points.length)} readings from ${esc(localLabel(first.local))}</div>
        <details class="pp-more"><summary>CSV</summary><pre class="pp-text"></pre></details>`;
    out.querySelector('pre').textContent = text.trim();
    renderHydrograph(out.querySelector('.hydro-chart'), data.points, { width: 300, height: level && flow ? 190 : 110 });
    if (resized) resized();
}

// Water level above, discharge below, on one time axis; hover reads off both
export function renderHydrograph(container, points, opts) {
    var W = opts.width, H = opts.height;
    var m = { top: 14, right: 8, bottom: 16, left: 40 };
    var w = W - m.left - m.right;
    var series = [
        { key: 'level', label: 'Water level (m)', digits: 3, cls: 'hydro-level' },
        { key: 'discharge', label: 'Discharge (m³/s)', digits: 2, cls: 'hydro-flow' },
    ].filter((s) => points.some((p) => p[s.key] !== null));
    var gap = 14, ph = (H - m.top - m.bottom - gap * (series.length - 1)) / series.length;
    var t0 = points[0].time, t1 = points[points.length - 1].time;
    var x = (t) => m.left + (t1 > t0 ? w * (t - t0) / (t1 - t0) : w / 2);

    var svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'hourly hydrograph', role: 'img',
        'aria-label': series.map((s) => s.label).join(' and ') + ' over time' });
    series.forEach((s, k) => {
        var top = m.top + k * (ph + gap);
        var values = points.map((p) => p[s.key]).filter((v) => v !== null);
        var lo = Math.min(...values), hi = Math.max(...values);
        if (hi - lo < 1e-9) { lo -= 0.5; hi += 0.5; }
        var pad = (hi - lo) * 0.08;
        lo -= pad; hi += pad;
        s.y = (v) => top + ph * (hi - v) / (hi - lo);
        svgEl('text', { x: m.left, y: top - 3, class: 'skewt-label' }, svg).textContent = s.label;
        [hi - pad, lo + pad].forEach((v) => {
            svgEl('text', { x: m.left - 3, y: s.y(v) + 3, class: 'skewt-label', 'text-anchor': 'end' }, svg).textContent = v.toFixed(s.digits === 3 ? 2 : 1);
            svgEl('line', { x1: m.left, x2: m.left + w, y1: s.y(v), y2: s.y(v), class: 'hydro-grid' }, svg);
        });
        // Broken where a reading is missing
        var path = '', pen = false;
        for (var p of points) {
            if (p[s.key] === null) { pen = false; continue; }
            path += `${pen ? 'L' : 'M'}${x(p.time).toFixed(1)},${s.y(p[s.key]).toFixed(1)}`;
            pen = true;
        }
        svgEl('path', { d: path, class: s.cls }, svg);
    });
    // Midnight at the station, by the dates in its own times
    var bottom = H - m.bottom;
    svgEl('line', { x1: m.left, x2: m.left + w, y1: bottom, y2: bottom, class: 'skewt-tick' }, svg);
    points.forEach((p, i) => {
        if (i && p.local.slice(0, 10) !== points[i - 1].local.slice(0, 10)) {
            svgEl('line', { x1: x(p.time), x2: x(p.time), y1: m.top, y2: bottom, class: 'hydro-grid' }, svg);
            svgEl('text', { x: x(p.time), y: H - 4, class: 'skewt-label', 'text-anchor': 'middle' }, svg).textContent = p.local.slice(5, 10);
        }
    });

    var readout = svgEl('text', { x: W - m.right, y: 10, class: 'skewt-readout', 'text-anchor': 'end' }, svg);
    var guide = svgEl('line', { y1: m.top, y2: bottom, class: 'skewt-guide', visibility: 'hidden' }, svg);
    svg.addEventListener('mousemove', (e) => {
        var box = svg.getBoundingClientRect();
        var t = t0 + ((e.clientX - box.left) * W / box.width - m.left) / w * (t1 - t0);
        var p = points.reduce((a, b) => (Math.abs(b.time - t) < Math.abs(a.time - t) ? b : a));
        guide.setAttribute('x1', x(p.time));
        guide.setAttribute('x2', x(p.time));
        guide.setAttribute('visibility', 'visible');
        readout.textContent = [p.local.slice(11, 16),
            ...series.map((s) => (p[s.key] === null ? null : `${p[s.key].toFixed(s.digits)} ${s.key === 'level' ? 'm' : 'm³/s'}`))].filter(Boolean).join(' · ');
    });
    svg.addEventListener('mouseleave', () => {
        guide.setAttribute('visibility', 'hidden');
        readout.textContent = '';
    });
    container.replaceChildren(svg);
}
