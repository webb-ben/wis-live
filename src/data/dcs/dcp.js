// Meteosat Data Collection Service (DCS) messages: what a data collection platform (a
// river gauge, a buoy, a weather station) sent through Meteosat, as EUMETSAT relays it to
// WIS2 (int-eumetsat-dcs, …DCP-REP-0DEG-<discipline>-<address>_C_EUMG_<time>.bin, gzipped
// in the notification). Each file is one or more records of:
//   DCP_QUALITY (31 bytes): how the ground station received it, and when
//   DCP_MESSAGE: length, DCP address, the message, the end-of-transmission word
// (EUM/MSG/SPE/057, MSG LRIT/HRIT Mission Specific Implementation, appendix A.6). A
// high-rate platform's (HRDCP) message starts with the rest of its 12-byte header and
// ends in a CRC-32 (EUM/OPS/DOC/08/0325, Technical Reference for the Meteosat DCS, 3.2).
// Files from the DCS Web Service put an 88-byte text header before each record; it's
// skipped. What the platform's data means is up to its operator: it's shown as sent
import { esc } from '../../lib/util.js';

const QUALITY_BYTES = 31;
const SERVICE_HEADER_BYTES = 88;
const RECORDS_MAX = 200;
const CDS_EPOCH = Date.UTC(1958, 0, 1);
const CHANNEL_TYPES = ['100 bps self-timed', '100 bps alert', '100 bps long message'];
const ABORT_REASONS = ['', 'carrier unlocked before the end of acquisition', 'no modulation detected',
    'no bit sync detected', 'no frame sync detected'];
// The end-of-transmission word, 31 bits and a spare
const isEot = (v, i) => v.getUint8(i) === 0x20 && v.getUint8(i + 1) === 0xbb && v.getUint8(i + 2) === 0x53
    && (v.getUint8(i + 3) & 0xfe) === 0xc6;

// CRC-32 with polynomial 0x741B8CD7, starting from zero, MSB first (an HRDCP message's
// trailer, over its header and data)
function crc32k(bytes) {
    var crc = 0;
    for (var b of bytes) {
        crc ^= b << 24;
        for (var k = 0; k < 8; k++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x741b8cd7 : crc << 1;
    }
    return crc >>> 0;
}

const hex = (n) => n.toString(16).toUpperCase().padStart(8, '0');

function quality(v, at) {
    var flags = v.getUint8(at + 23);
    var days = v.getUint16(at + 25), ms = v.getUint32(at + 27);
    return {
        receiver: `${v.getUint8(at)}/${v.getUint8(at + 1)}/${v.getUint8(at + 2)}`,
        channelType: CHANNEL_TYPES[v.getUint8(at + 3)] || `type ${v.getUint8(at + 3)}`,
        frequency: v.getUint32(at + 4),          // Hz
        offset: v.getInt32(at + 8),              // Hz
        carrier: v.getFloat32(at + 12),          // dBm
        modulation: v.getFloat32(at + 16),       // degrees
        syncErrors: v.getUint8(at + 20),         // 0xFF: not locked / not detected
        addressErrors: v.getUint8(at + 21),
        eotErrors: v.getUint8(at + 22),
        tooLong: !!(flags & 0x80),
        eotCorrect: !!(flags & 0x40),
        timeUnreliable: !!(flags & 0x10),
        abort: v.getUint8(at + 24),
        time: new Date(CDS_EPOCH + days * 86400000 + ms),
    };
}

// The records in a file, or null if it isn't a DCS file
export function parseDcp(bytes) {
    var v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var records = [];
    var at = 0;
    while (at < bytes.length && records.length < RECORDS_MAX) {
        // The DCS Web Service's text header: "<operator> <name>\r\n<id>-ALL <seq> at …"
        if (at + SERVICE_HEADER_BYTES <= bytes.length && String.fromCharCode(...bytes.subarray(at + 35, at + 40)) === '-ALL ') {
            at += SERVICE_HEADER_BYTES;
        }
        var start = at + QUALITY_BYTES;
        if (start + 2 > bytes.length) break;
        var length = v.getUint16(start);
        var end = start + 2 + length;
        if (length < 8 || end > bytes.length || !isEot(v, end - 4)) break;
        var q = quality(v, at);
        var address = v.getUint32(start + 2);
        var message = bytes.subarray(start + 6, end - 4);
        var record = { quality: q, address: hex(address), data: message, hrdcp: null };
        // HRDCP: the header's data length agrees with the message's, and a CRC follows the data
        if (message.length >= 12 && ((message[0] << 8) | message[1]) === message.length - 12) {
            var mv = new DataView(message.buffer, message.byteOffset, message.length);
            var eng = mv.getUint16(4);
            var data = message.subarray(8, message.length - 4);
            // The platform sent its address with the reserved bit (the LSB) set; the ground
            // station passes it on cleared, so it's set again for the CRC
            var header = Uint8Array.from(bytes.subarray(start + 2, start + 2 + 12));
            header[3] |= 1;
            record.hrdcp = {
                sequence: mv.getUint16(2),
                version: eng >> 13,
                alert: !!(eng & 0x1000),
                compression: (eng >> 10) & 3,
                health: eng & 0x3ff,
                crcOk: crc32k([...header, ...data]) === mv.getUint32(message.length - 4),
            };
            record.data = data;
        } else {
            // A 100 bps platform's IA5 characters carry an odd parity bit, the 8th
            record.data = message.map((b) => b & 0x7f);
        }
        records.push(record);
        at = end;
    }
    return records.length && at === bytes.length ? records : null;
}

// A platform's data as text when it's mostly readable, else null (pseudo-binary or binary)
function asText(data) {
    var readable = data.filter((b) => b === 9 || b === 10 || b === 13 || (b >= 32 && b < 127)).length;
    return data.length && readable / data.length > 0.9 ? new TextDecoder('latin1').decode(data) : null;
}

function utc(t) {
    return `${t.toISOString().slice(0, 23).replace('T', ' ')} UTC`;
}

function recordHtml(r) {
    var q = r.quality;
    var errors = (n) => (n === 0xff ? 'not detected' : String(n));
    var problems = [
        q.abort && `aborted: ${ABORT_REASONS[q.abort] || `reason ${q.abort}`}`,
        q.tooLong && 'too long (no end of transmission)',
        !q.eotCorrect && 'end of transmission not received correctly',
        q.timeUnreliable && 'reception time may be unreliable',
        r.hrdcp && !r.hrdcp.crcOk && 'CRC does not match',
    ].filter(Boolean);
    var h = r.hrdcp;
    var rows = [
        ['Platform', `<span class="pp-mono">${esc(r.address)}</span>`],
        ['Received', esc(utc(q.time))],
        ['Kind', esc(h ? `High-rate (HRDCP${h.version ? ` v${h.version}` : ''}), ${h.alert ? 'alert' : 'self-timed'}` : q.channelType)],
        h && ['Sequence', esc(String(h.sequence))],
        ['Channel', esc(`${(q.frequency / 1e6).toFixed(4)} MHz, ${q.offset > 0 ? '+' : ''}${q.offset} Hz off`)],
        ['Signal', esc(`${q.carrier.toFixed(1)} dBm, modulation ${q.modulation.toFixed(1)}°`)],
        ['Bit errors', esc(`sync ${errors(q.syncErrors)}, address ${errors(q.addressErrors)}, end ${errors(q.eotErrors)}`)],
        h && ['CRC', h.crcOk ? 'OK' : '<strong>does not match</strong>'],
        problems.length && ['Check', esc(problems.join('; '))],
        ['Data', esc(`${r.data.length} bytes`)],
    ].filter(Boolean);
    var text = asText(r.data);
    return `<table class="pp-table">${rows.map(([k, val]) => `<tr><th>${esc(k)}</th><td>${val}</td></tr>`).join('')}</table>
        <pre class="pp-text dcp-data">${esc(text !== null ? text.trim()
            : [...r.data].map((b) => b.toString(16).padStart(2, '0')).join(' '))}</pre>`;
}

export function renderDcp(out, records) {
    out.innerHTML = `<div class="pp-status">Meteosat data collection platform message${records.length > 1 ? `s (${records.length})` : ''}.
        What the data means is up to the platform's operator; it's shown as sent.</div>
        ${records.map(recordHtml).join('<hr>')}`;
}
