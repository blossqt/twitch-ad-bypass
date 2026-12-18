// Client-side ads. Twitch now fetches most prerolls (and some midrolls) from
// edge.ads.twitch.tv and plays them in a separate <video> over the paused
// stream, so they never pass through the stream playlist that vaft rewrites:
// vaft only logs them ("CSAI ad request ... vaft never saw this ad"). This
// answers that request with an empty ad list, so the player has nothing to
// play and goes straight to the stream.
//
// It loads before vaft.js, so vaft's own fetch and XHR hooks wrap these and
// still log each request. localStorage twitchAdBypass_csaiStub = 'false'
// turns it off (the popup's first checkbox).
//
// Live prerolls ask for rt=vast3 and normally get a VAST document listing the
// ads, so the answer is a VAST document listing none, the standard "no fill"
// reply. Anything else gets an empty JSON list. Either is a real data: URL
// response rather than new Response(): a synthesised Response has an empty
// .url, which Twitch's player can reject as a network error. Approach from
// TwitchAdSolutions PR #252 (zurarah).
//
// Twitch also asks its GraphQL API for ads: the FetchAdsService_FetchAds
// query returns the video ad it plays above chat or beside the stream, the
// display ads it squeezes the stream for, and some prerolls. Twitch reads a
// null fetchAds as "no ad to show" and carries on. That query usually goes
// alone, but Twitch batches GraphQL queries, so in a batch it is taken out
// and answered here, the rest goes to Twitch, and the answers are put back
// together in order.
(function () {
    'use strict';
    let enabled = true;
    try {
        enabled = localStorage.getItem('twitchAdBypass_csaiStub') !== 'false';
    } catch {}
    if (!enabled) {
        console.log('[Twitch Ad Bypass] client-side ad stub is off');
        return;
    }

    const NO_ADS_VAST = 'data:application/xml,' + encodeURIComponent('<VAST version="3.0"></VAST>');
    const NO_ADS_JSON = 'data:application/json,%5B%5D';// []

    function noAds(url) {
        return /[?&]rt=vast/.test(String(url)) ? NO_ADS_VAST : NO_ADS_JSON;
    }

    function isAdRequest(url) {
        try {
            return new URL(String(url), location.href).hostname === 'edge.ads.twitch.tv';
        } catch {
            return false;
        }
    }

    function note(url) {
        const breakType = /[?&]bp=([a-z]+)/.exec(String(url));
        console.log('[Twitch Ad Bypass] answered a ' + (breakType ? breakType[1] : 'client-side') + ' ad request with no ads');
    }

    const AD_QUERY = 'FetchAdsService_FetchAds';
    const NO_ADS_GQL = { data: { fetchAds: null } };

    function isGraphQL(url) {
        try {
            return new URL(String(url), location.href).hostname === 'gql.twitch.tv';
        } catch {
            return false;
        }
    }

    function isAdQuery(operation) {
        return !!operation && operation.operationName === AD_QUERY;
    }

    function asDataUrl(value) {
        return 'data:application/json,' + encodeURIComponent(JSON.stringify(value));
    }

    // A GraphQL request body that asks for ads, answered without the ads.
    // send(body) makes the request with a different body. Null when the body
    // has no ad query in it.
    function answerAdQuery(body, send) {
        let parsed;
        try {
            parsed = JSON.parse(body);
        } catch {
            return null;
        }
        const batch = Array.isArray(parsed);
        const operations = batch ? parsed : [parsed];
        if (!operations.some(isAdQuery)) {
            return null;
        }
        console.log('[Twitch Ad Bypass] answered Twitch\'s ad query (' + AD_QUERY + ') with no ads');
        if (!batch) {
            return realFetch.call(window, asDataUrl(NO_ADS_GQL));
        }
        const rest = operations.filter((operation) => !isAdQuery(operation));
        if (!rest.length) {
            return realFetch.call(window, asDataUrl(operations.map(() => NO_ADS_GQL)));
        }
        return send(JSON.stringify(rest)).then(async (response) => {
            let answers;
            try {
                answers = await response.clone().json();
            } catch {
                return response;
            }
            // An error for the whole batch (not a list) goes back as it is.
            if (!Array.isArray(answers) || answers.length !== rest.length) {
                return response;
            }
            let next = 0;
            const merged = operations.map((operation) => (isAdQuery(operation) ? NO_ADS_GQL : answers[next++]));
            const headers = new Headers(response.headers);
            headers.delete('content-length');
            headers.delete('content-encoding');
            return new Response(JSON.stringify(merged), { status: response.status, statusText: response.statusText, headers });
        });
    }

    // Twitch checks some of its hooked natives with toString(); vaft does the same.
    function looksNative(fn, name) {
        fn.toString = () => 'function ' + name + '() { [native code] }';
        return fn;
    }

    const realFetch = window.fetch;
    window.fetch = looksNative(function (input, init) {
        const url = input instanceof Request ? input.url : input;
        if (isAdRequest(url)) {
            note(url);
            return realFetch.call(window, noAds(url));
        }
        if (isGraphQL(url)) {
            if (init && typeof init.body === 'string') {
                if (init.body.includes(AD_QUERY)) {
                    const answer = answerAdQuery(init.body, (body) => realFetch.call(window, input, Object.assign({}, init, { body })));
                    if (answer) {
                        return answer;
                    }
                }
            } else if (input instanceof Request && input.method === 'POST' && !(init && init.body)) {
                return input.clone().text().then((text) => {
                    const answer = text.includes(AD_QUERY) && answerAdQuery(text, (body) => realFetch.call(window, new Request(input, Object.assign({}, init, { body }))));
                    return answer || realFetch.call(window, input, init);
                });
            }
        }
        return realFetch.apply(this, arguments);
    }, 'fetch');

    // An XHR is pointed at the data: URL instead. It is opened as GET, since
    // the real request may be a POST, and the headers Twitch then sets on it
    // are dropped.
    const answered = new WeakSet();
    const realOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = looksNative(function (method, url) {
        if (isAdRequest(url)) {
            answered.add(this);
            note(url);
            return realOpen.call(this, 'GET', noAds(url), true);
        }
        answered.delete(this);
        return realOpen.apply(this, arguments);
    }, 'open');

    const realSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.setRequestHeader = looksNative(function () {
        if (answered.has(this)) {
            return;
        }
        return realSetRequestHeader.apply(this, arguments);
    }, 'setRequestHeader');
})();
