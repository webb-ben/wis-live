// No request the page makes sends credentials, so a server that answers 401 with
// WWW-Authenticate (a centre's password-protected copy, a cache's private bucket) can't
// make the browser pop up a login dialog: browsers only ask when credentials may be sent.
// The page never needs cookies or HTTP auth; everything it reads is public. Imported
// first, so MapLibre's tile requests and every module's fetch go through it
const fetchWithCredentials = globalThis.fetch.bind(globalThis);

globalThis.fetch = (input, init = {}) => {
    var request = input instanceof Request ? input : null;
    // A Request made with its own credentials mode keeps it; anything else omits them
    if (request && !init.credentials) return fetchWithCredentials(new Request(request, { credentials: 'omit' }), init);
    return fetchWithCredentials(input, { ...init, credentials: init.credentials || 'omit' });
};
