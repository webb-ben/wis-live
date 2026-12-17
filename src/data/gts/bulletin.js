// The reports in a GTS text bulletin, read by whichever code it's in: CREX (tide gauges),
// FM 65 WAVEOB (wave buoys), FM 12/13 SYNOP and TRACKOB. Each is { rows, tac, code }:
// BUFR-style rows, the report as sent, and the code's name. For a bulletin opened in the
// info panel (popup.js); the decode queue plots them through each parser itself
import { isCrex, parseCrexBulletin } from './crex.js';
import { isWaveob, parseWaveob } from './waveob.js';
import { parseSynopBulletin, synopReportRows } from './synop.js';

export function textReports(text, pubtime) {
    if (isCrex(text)) return parseCrexBulletin(text).map((r) => ({ rows: r.rows, tac: r.text, code: 'CREX' }));
    if (isWaveob(text)) return parseWaveob(text, pubtime).map((r) => ({ rows: r.rows, tac: r.text, code: 'WAVEOB' }));
    if (/(^|\s)(AAXX|BBXX|NNXX)\s/.test(text)) {
        return parseSynopBulletin(text, pubtime).map((r) => ({ rows: synopReportRows(r), tac: r.text, code: /^NNXX/.test(r.text) ? 'TRACKOB' : 'SYNOP' }));
    }
    return [];
}
