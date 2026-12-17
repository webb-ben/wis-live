// A file that's neither BUFR nor text, shown as it is: the runs of readable characters in
// it (a EUMETSAT DCP message's readings follow a binary header), then a hex dump. For a
// notification's inline content, which may be any format (see fetchData)
import { formatBytes } from '../format.js';

const DUMP_MAX = 4096;  // Bytes dumped; the rest is only counted

const printable = (b) => b >= 32 && b < 127;

// Runs of at least `min` printable characters (tabs and line breaks included)
function readable(bytes, min = 4) {
    var runs = [], run = '';
    for (var b of bytes) {
        if (printable(b) || b === 9 || b === 10 || b === 13) run += String.fromCharCode(b);
        else {
            if (run.trim().length >= min) runs.push(run.trim());
            run = '';
        }
    }
    if (run.trim().length >= min) runs.push(run.trim());
    return runs;
}

// Offset, 16 bytes in hex, and the same bytes as characters (. for the unprintable)
function hexDump(bytes) {
    var lines = [];
    for (var i = 0; i < Math.min(bytes.length, DUMP_MAX); i += 16) {
        var row = bytes.subarray(i, i + 16);
        var hex = [...row].map((b) => b.toString(16).padStart(2, '0')).join(' ');
        var chars = [...row].map((b) => (printable(b) ? String.fromCharCode(b) : '.')).join('');
        lines.push(`${i.toString(16).padStart(6, '0')}  ${hex.padEnd(47)}  ${chars}`);
    }
    if (bytes.length > DUMP_MAX) lines.push(`… ${formatBytes(bytes.length - DUMP_MAX)} more`);
    return lines.join('\n');
}

export function renderBinary(out, bytes) {
    var runs = readable(bytes);
    out.innerHTML = `<div class="pp-status">${formatBytes(bytes.length)} of binary data, neither BUFR nor text${runs.length ? '. The readable parts:' : ''}</div>
        ${runs.length ? '<pre class="pp-text pp-binary-text"></pre>' : ''}
        <div class="pp-status">Hex</div>
        <pre class="pp-text pp-hex"></pre>`;
    if (runs.length) out.querySelector('.pp-binary-text').textContent = runs.join('\n');
    out.querySelector('.pp-hex').textContent = hexDump(bytes);
}
