// CREX (FM 95), BUFR's character form, as the GTS still carries it: tide gauges' sea
// level series (e.g. SZIO01 AMMC, from Cocos and Christmas Islands), which come as
// text with no position in their notification. Each report is read into BUFR-style
// rows, so it's plotted, shown and coloured like decoded BUFR (see plotDecodedReport).
//
//   CREX++ T000103 A001 D01021 D06025++ <report>+ <report>+ ... <report>++ 7777
//
// Section 1 lists the descriptors; section 2 holds one report (subset) per '+', values
// in that order, space-separated. Only the descriptors in CREX_B and CREX_D are known:
// a bulletin that uses any other is skipped, as its values can't be lined up

// Element descriptors: [name, unit, scale, width if characters]. CREX units and scales,
// from WMO's Table B (they match BUFR's for these)
const CREX_B = {
    '001075': ['Tide station identification', 'CCITT IA5', 0, 5],
    '004001': ['Year', 'a', 0], '004002': ['Month', 'mon', 0], '004003': ['Day', 'd', 0],
    '004004': ['Hour', 'h', 0], '004005': ['Minute', 'min', 0],
    '004015': ['Time increment', 'min', 0],
    '004065': ['Short time increment', 'min', 0],
    '005001': ['Latitude (high accuracy)', 'deg', 5],
    '006001': ['Longitude (high accuracy)', 'deg', 5],
    '022038': ['Tidal elevation with respect to local chart datum', 'm', 3],
    '022039': ['Meteorological residual tidal elevation (surge or offset)', 'm', 3],
    '022042': ['Sea/water temperature', 'K', 1],
    '022120': ['Tide station automated water level check', 'Code table', 0],
    '022121': ['Tide station manual water level check', 'Code table', 0],
};

// Sequence descriptors, as BUFR's 3 xx yyy (R = replication, as BUFR's 1 xx yyy)
const CREX_D = {
    D01011: ['B04001', 'B04002', 'B04003'],
    D01012: ['B04004', 'B04005'],
    D01021: ['B05001', 'B06001'],
    // Tide station: id, time, sea temperature, the checks done, and the time between samples
    // Tidal elevation: one sea level and its residual (China's SZCI01 BABJ)
    D06022: ['B01075', 'D01011', 'D01012', 'B22038', 'B22039'],
    D06019: ['B01075', 'D01011', 'D01012', 'B22042', 'B22120', 'B22121', 'B04015', 'B04065'],
    // Tide elevation series: six samples of the sea level and its residual
    D06025: ['D06019', 'R02006', 'B22038', 'B22039'],
};

// Code tables 0 22 120 and 0 22 121: what's worth saying in a popup
const CODES = {
    22120: { 0: 'Good data', 10: 'Multiple QC checks failed', 11: 'Not performed' },
    22121: { 0: 'Operational', 3: 'Sensor status unknown', 6: 'Bad data', 7: 'Not performed' },
};

export const isCrex = (text) => /\bCREX\+\+/.test(text);

// Section 1's descriptors expanded into elements, replication left for the data to
// resolve (delayed replication, R..000, takes its count from the data). Null if unknown
function expand(list) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
        var d = list[i];
        if (d[0] === 'D') {
            if (!CREX_D[d]) return null;
            var inner = expand(CREX_D[d]);
            if (!inner) return null;
            out.push(...inner);
        } else if (d[0] === 'R') {
            var n = Number(d.slice(1, 3)), times = Number(d.slice(3));
            var body = expand(list.slice(i + 1, i + 1 + n));
            if (!body || body.length !== n) return null;  // Replicating a sequence isn't needed yet
            out.push({ times, body });
            i += n;
        } else if (d[0] === 'B' && CREX_B[`0${d.slice(1)}`]) {
            out.push(`0${d.slice(1)}`);
        } else {
            return null;
        }
    }
    return out;
}

// One report's values against the elements, as BUFR-style rows [id, name, value, unit]
function readReport(text, elements, checkDigits) {
    var rows = [], at = 0;
    var next = (width) => {
        while (at < text.length && /\s/.test(text[at])) at++;
        if (at >= text.length) return undefined;
        var start = at;
        if (width) at += width;  // Characters may hold spaces, so they're read by width
        else while (at < text.length && !/\s/.test(text[at])) at++;
        var token = text.slice(start, at);
        return checkDigits ? token.slice(1) : token;
    };
    var read = (list) => {
        for (var e of list) {
            if (typeof e === 'object') {
                var times = e.times || Number(next());
                if (!(times >= 0 && times <= 1000)) return false;
                for (var k = 0; k < times; k++) if (!read(e.body)) return false;
                continue;
            }
            var [name, unit, scale, width] = CREX_B[e];
            var token = next(width);
            if (token === undefined) return false;
            var id = Number(e);
            var value = /^\/+$/.test(token.trim()) ? null
                : width ? token.trim()
                : /^-?\d+$/.test(token) ? Number(token) / 10 ** scale : undefined;
            if (value === undefined) return false;
            if (value !== null && scale) value = Math.round(value * 10 ** scale) / 10 ** scale;
            if (value !== null && CODES[id] && CODES[id][value]) value = CODES[id][value];
            if (value !== null) rows.push([id, name, value, unit]);
        }
        return true;
    };
    return read(elements) ? rows : null;
}

// Each report in a bulletin: { rows, text }, the text being the report as sent
export function parseCrexBulletin(text) {
    var start = text.indexOf('CREX++');
    if (start < 0) return [];
    var rest = text.slice(start + 'CREX++'.length);
    var end1 = rest.indexOf('++');
    if (end1 < 0) return [];
    var section1 = rest.slice(0, end1).trim().split(/\s+/);
    var data = rest.slice(end1 + 2);
    var end2 = data.indexOf('++');
    if (end2 >= 0) data = data.slice(0, end2);
    // T (table versions) and A (data category) first; E says each value has a check digit
    var descriptors = section1.filter((s) => /^[BDR]\d{5}$/.test(s));
    var elements = expand(descriptors);
    if (!elements) {
        console.debug(`CREX: unknown descriptors in ${descriptors.join(' ')}`);
        return [];
    }
    var checkDigits = section1.includes('E');
    var reports = [];
    for (var report of data.split('+')) {
        if (!report.trim()) continue;
        var rows = readReport(report, elements, checkDigits);
        if (rows) reports.push({ rows, text: `${section1.join(' ')}++\n${report.trim().replace(/\s*\n\s*/g, '\n')}++` });
    }
    return reports;
}
