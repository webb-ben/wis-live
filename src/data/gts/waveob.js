// FM 65 WAVEOB: wave reports from buoys in traditional alphanumeric code (MMXX), e.g. the
// Australian waverider buoys' SWWE01 AMMC. Each starts
//
//   MMXX A1bwnbnbnb YYMMJ GGgg/ QcLaLaLaLa LoLoLoLoLo ...=
//
// (buoy number, day, month and the year's last digit, hour and minute, then the position in
// degrees and minutes, Qc 1 north-east, 3 south-east, 5 south-west, 7 north-west). Only
// that much is read, so each buoy is plotted where and when it reported; the wave groups
// and spectra that follow are shown as sent in the popup, not decoded

export const isWaveob = (text) => /(^|\s)MMXX\s/.test(text);

export function parseWaveob(text, pubtime) {
    var pub = new Date(Date.parse(pubtime) || Date.now());
    var reports = [];
    for (var chunk of text.replace(/\r/g, '').split('=')) {
        var start = chunk.search(/(^|\s)MMXX\s/);
        if (start < 0) continue;
        var report = chunk.slice(start).trim();
        var [, id, date, time, la, lo] = report.split(/\s+/);
        var d = /^(\d{2})(\d{2})(\d)$/.exec(date || ''), t = /^(\d{2})(\d{2})\/$/.exec(time || '');
        if (!/^\d{5}$/.test(id || '') || !d || !t || !/^[1357]\d{4}$/.test(la || '') || !/^\d{5}$/.test(lo || '')) continue;
        var q = la[0];
        var lat = (Number(la.slice(1, 3)) + Number(la.slice(3)) / 60) * (/[35]/.test(q) ? -1 : 1);
        var lon = (Number(lo.slice(0, 3)) + Number(lo.slice(3)) / 60) * (/[57]/.test(q) ? -1 : 1);
        if (lat > 90 || lon > 180 || Number(la.slice(3)) >= 60 || Number(lo.slice(3)) >= 60) continue;
        // The year from its last digit: the latest year so ending, not after the notification
        var year = pub.getUTCFullYear() - ((pub.getUTCFullYear() % 10) - Number(d[3]) + 10) % 10;
        var [month, day, hour, minute] = [d[2], d[1], t[1], t[2]].map(Number);
        if (!(month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour <= 23 && minute <= 59)) continue;
        reports.push({
            rows: [
                // The buoy's whole number (A1bwnbnbnb), as it's known
                [1005, 'Buoy/platform identifier', Number(id), 'Numeric'],
                [4001, 'Year', year, 'a'], [4002, 'Month', month, 'mon'], [4003, 'Day', day, 'd'],
                [4004, 'Hour', hour, 'h'], [4005, 'Minute', minute, 'min'],
                [5001, 'Latitude (high accuracy)', Math.round(lat * 1e5) / 1e5, 'deg'],
                [6001, 'Longitude (high accuracy)', Math.round(lon * 1e5) / 1e5, 'deg'],
            ],
            text: `${report.replace(/\s*\n\s*/g, '\n')}=`,
        });
    }
    return reports;
}
