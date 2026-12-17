import { filters, filterModes, topicTerms, POLICY_LABELS, CHANNEL_LABELS } from './filters.js';
import { FORMATS, DISCIPLINES } from '../messages/messages.js';
import { SATELLITE_STYLE, WAVE_STYLE, METRICS, CENTRE_STYLE } from '../config.js';
import { hiddenLayers } from '../map/layers.js';
import { SATELLITE_PAGE, GBON_PAGE, GTS_PAGE, FORECAST_PAGE, REPLAY_START_MINUTES, metricOnPage } from '../page.js';
import { setState, state } from '../state.js';
import { setStartDataset, shownDataset, startDataset, setShownDataset } from '../data/catalogue.js';
import { setReplayWindowMs, REPLAY_RANGE_MINUTES, replayWindowMs } from '../messages/replay.js';


// Filters and point styling in the address bar, so a view can be shared:
// ?topic=synop,temp&centre=de-dwd,jp-jma&format=bufr,csv&discipline=ocean&policy=core&hide=centres
// (a list keeps what matches any of it)
// (hide lists the filters set to Hide rather than Only), and style=temp&require=1&base=1
// (the measure points are coloured by, Require value, the model base layer; style is
// left out for the default, observation type). Other parameters are kept.
export const FILTER_PARAMS = { text: 'topic', centres: 'centre', format: 'format', disciplines: 'discipline', policy: 'policy', channels: 'channel' };

export const DEFAULT_COLOUR = SATELLITE_PAGE ? SATELLITE_STYLE : 'kind';

export let startColour = DEFAULT_COLOUR;  // The measure the page opens coloured by

export function readFiltersFromUrl() {
    var params = new URLSearchParams(location.search);
    var list = (name) => (params.get(name) || '').split(',').map((s) => s.trim()).filter(Boolean);
    filters.text = (params.get(FILTER_PARAMS.text) || '').trim().toLowerCase();
    list(FILTER_PARAMS.centres).forEach((c) => filters.centres.add(c));
    list(FILTER_PARAMS.format).filter((f) => FORMATS.hasOwnProperty(f) && (!FORECAST_PAGE || ['grib', 'hdf', 'json'].includes(f))).forEach((f) => filters.format.add(f));
    list(FILTER_PARAMS.disciplines).filter((d) => DISCIPLINES.hasOwnProperty(d) && !FORECAST_PAGE).forEach((d) => filters.disciplines.add(d));
    list(FILTER_PARAMS.policy).filter((p) => POLICY_LABELS.hasOwnProperty(p) && !FORECAST_PAGE).forEach((p) => filters.policy.add(p));
    list(FILTER_PARAMS.channels).filter((c) => CHANNEL_LABELS.hasOwnProperty(c)).forEach((c) => filters.channels.add(c));
    list('hide').filter((key) => filterModes.hasOwnProperty(key)).forEach((key) => { filterModes[key] = 'hide'; });
    // Only the styles this page offers (see page.js); another page's are ignored. Wave
    // spectra are ships' and buoys', which the GBON page doesn't show (the metocean and
    // GTS pages do)
    var style = params.get('style');
    var onPage = style === CENTRE_STYLE || (SATELLITE_PAGE ? style === SATELLITE_STYLE || (METRICS[style] && metricOnPage(METRICS[style]))
        : style === 'kind' || (style === WAVE_STYLE && !GBON_PAGE) || (METRICS[style] && metricOnPage(METRICS[style])));
    if (onPage) startColour = style;
    // The satellite page has no Require value / Satellites only checkbox: it's always on there (see state.js)
    setState({ colouredOnly: SATELLITE_PAGE || params.get('require') === '1', modelFieldOn: params.get('base') === '1' });
    // The full id, or without its urn:wmo:md: (dataset=ma-marocmeteo:h6vqw6); either may be URL-encoded or not
    var dataset = (params.get('dataset') || '').trim();
    if (/^[a-z0-9-]+:\S+$/i.test(dataset) && !/^urn:/i.test(dataset)) dataset = `urn:wmo:md:${dataset}`;
    if (/^urn:wmo:md:/i.test(dataset)) setStartDataset(dataset);
    // replay=off: switched off where it starts on (the GBON page)
    if (params.get('replay') === 'off') hiddenLayers.add('replay');
    // Not on the GTS page, which has no replay (see layers.js)
    var replayMinutes = params.has('replay') && !GTS_PAGE ? replayMinutesFrom(params.get('replay')) : null;
    if (replayMinutes) {
        hiddenLayers.delete('replay');
        setReplayWindowMs(replayMinutes * 60 * 1000);
    }
}

// ?replay= turns the Global Replay on, reaching back a duration (90m, 2h, or plain
// minutes) or to a time (ISO 8601, URL-encoded: 2026-11-17T12%3A00Z), held within
// what its slider allows (5 minutes to 12 hours). Null if it reads as neither
export function replayMinutesFrom(value) {
    var duration = /^(\d+(?:\.\d+)?)\s*(m|min|h)?$/i.exec(value.trim());
    var minutes = duration ? Number(duration[1]) * (/^h$/i.test(duration[2] || '') ? 60 : 1)
        : (Date.now() - Date.parse(value)) / 60000;
    if (!(minutes > 0)) return null;
    var [far, near] = REPLAY_RANGE_MINUTES;
    return Math.round(Math.min(far, Math.max(near, minutes)));
}

// The replay window as written in the URL: whole hours as 2h, anything else as 90m
export function replayParam(minutes) {
    return minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
}

export function writeFiltersToUrl() {
    var params = new URLSearchParams(location.search);
    var set = (name, value) => (value ? params.set(name, value) : params.delete(name));
    // A dataset shown on the map stands for its topic filter; changing the filter leaves it a plain filter
    if (shownDataset && !startDataset && filters.text !== shownDataset.topic) setShownDataset(null);
    set(FILTER_PARAMS.text, shownDataset && filters.text === shownDataset.topic ? '' : filters.text);
    set(FILTER_PARAMS.centres, [...filters.centres].sort().join(','));
    set(FILTER_PARAMS.format, [...filters.format].sort().join(','));
    set(FILTER_PARAMS.disciplines, [...filters.disciplines].join(','));
    set(FILTER_PARAMS.policy, [...filters.policy].sort().join(','));
    set(FILTER_PARAMS.channels, [...filters.channels].sort().join(','));
    // A mode only matters while its filter is set
    set('hide', Object.keys(filterModes).filter((key) => filterModes[key] === 'hide'
        && (key === 'text' ? topicTerms().length : filters[key].size)).join(','));
    // The options only count while colouring by a measure (and the base layer only for one with a model field)
    var m = METRICS[state.colourBy];
    set('style', state.colourBy !== DEFAULT_COLOUR ? state.colourBy : '');
    set('require', !SATELLITE_PAGE && state.colouredOnly && (m || state.colourBy === SATELLITE_STYLE) ? '1' : '');
    set('base', state.modelFieldOn && m && m.wms ? '1' : '');
    if (!startDataset) set('dataset', shownDataset ? shownDataset.id : '');  // Kept while a link's dataset is still loading
    // A duration, not a time, so the link still means something tomorrow
    // Left out as the page opens: off, or on at its start window where it starts on (GBON)
    var minutes = Math.round(replayWindowMs / 60000);
    set('replay', hiddenLayers.has('replay') ? (REPLAY_START_MINUTES ? 'off' : '')
        : minutes === REPLAY_START_MINUTES ? '' : replayParam(minutes));
    var share = document.querySelector('.queue-share');
    if (share) share.hidden = !['topic', 'centre', 'format', 'discipline', 'policy', 'channel', 'style', 'require', 'base', 'dataset', 'replay'].some((p) => params.has(p));
    // Commas, colons and slashes read better unescaped (a dataset's urn:wmo:md:..., a
    // topic's a/b/c), and are all allowed as they are in a query
    var query = params.toString().replace(/%2C/gi, ',').replace(/%3A/gi, ':').replace(/%2F/gi, '/');
    try {
        history.replaceState(history.state, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash}`);
    } catch (err) {
        // Some embedded views don't allow it; the filters still apply
    }
}
