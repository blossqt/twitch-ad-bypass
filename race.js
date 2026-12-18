// Full quality through ad breaks, by way of a proxy, with 360p as the
// fallback.
//
// Twitch decides whether a copy of the stream carries ads by the country of
// whoever fetches its playlist, so a full-quality copy whose playlist is
// fetched through a proxy in a country without Twitch ads comes back clean.
// The proxy is slower (1-3 seconds per request) and sometimes fails, so that
// copy is prepared ahead of time:
//
//  - While the stream plays normally, a full-quality "standby" copy is kept
//    warm: its playlist is fetched through the proxy every 20 seconds. That
//    keeps the proxy connection open and the copy's session alive, at about
//    three small requests a minute.
//  - When a break starts, the standby is refreshed at once and the player's
//    playlist request is held for up to 2.5 seconds while it comes back. If
//    it is clean, the stream goes straight to full quality.
//  - Otherwise the 360p copy plays, and the stream switches up once that has
//    played for 10 seconds and the standby has caught up with it. Switching
//    again any sooner is what hurts: Twitch's player, changed to 360p and
//    back within two seconds, stalled for 14 seconds in testing, while either
//    switch on its own was seamless.
//  - When every copy vaft tries has ads (some channels, some breaks), there
//    is no 360p to wait on: vaft would strip the ads out and replay the last
//    few seconds over and over. The full-quality copy is taken as soon as it
//    is ready, and kept even if it stops updating for a while.
//  - On the full-quality copy, the standby is refreshed back to back, and the
//    player is given each new playlist as soon as it arrives (its request is
//    held for up to 2 seconds for one), never one older than it already has.
//    If the copy stops updating for 10 seconds, or Twitch serves ads through
//    the proxy too, the stream drops to 360p, under the same rule for going
//    back up.
//  - When a break ends on the full-quality copy, vaft's usual player reload
//    is skipped: the copy is the same stream, segment for segment, so the
//    player carries straight on. The reload would put it at the live edge,
//    skipping the few seconds it was behind.
//
// The proxy only ever sees the standby. Twitch serves each media playlist
// under two names, useNN.playlist.ttvnw.net and useNN.playlist.live-video.net,
// and its own player uses the first. background.js sends only the second
// through the proxy, so the standby is fetched under that name, while the
// stream, the 360p copy and everything else stay direct.
//
// Renumbering. Every copy of a stream is cut into the same segments, byte for
// byte, and a clean copy numbers them as the stream does (MEDIA-SEQUENCE).
// A copy that has had ads stitched in does not: after a preroll its numbers
// restart from where the ads began (18 for what the stream calls 55187), and
// each midroll moves them again. Twitch's player keeps its place by these
// numbers, so swapping its own copy for a clean one, which vaft does at
// every break, threw it: it waited for numbers it thought it already had,
// then skipped the gap, stalling for 10 to 100 seconds in testing and by
// more the longer it had been watching. Each playlist also carries the
// stream's number for its first segment (EXT-X-TWITCH-LIVE-SEQUENCE), so
// every playlist on its way to the player is numbered by that, whichever
// copy it came from. This is on whether or not the proxy is.
//
// These functions run inside Twitch's video worker, which vaft builds: they
// are handed to vaft as text and called from five hooks update_engine.py
// adds to vaft.js (marked "[twitch-ad-bypass]"). They use vaft's worker
// helpers getAccessToken, getStreamUrlForResolution, parseAttributes and
// hasAdTags, and its V2API flag.
//
// localStorage twitchAdBypass_proxy = 'false' turns the full-quality copy off
// (the popup's proxy checkbox), leaving vaft's own choice of copy.
(function () {
    'use strict';
    let enabled = true;
    try {
        enabled = localStorage.getItem('twitchAdBypass_proxy') !== 'false';
    } catch {}

    // Every playlist on its way to the player, ads or not, from any copy:
    // numbered as the stream numbers its segments. Playlists still carrying
    // ads (vaft's fallback when no clean copy is found) are left as they are.
    function twitchAdBypassRenumber(text) {
        if (typeof text !== 'string') {
            return text;
        }
        const live = /#EXT-X-TWITCH-LIVE-SEQUENCE:(\d+)/.exec(text);
        const media = /#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text);
        if (!live || !media || live[1] === media[1] || hasAdTags(text)) {
            return text;
        }
        const offset = parseInt(media[1], 10) - parseInt(live[1], 10);
        if (offset !== twitchAdBypassRenumbered) {
            twitchAdBypassRenumbered = offset;
            console.log('[Twitch Ad Bypass] renumbering the stream\'s playlist to match its other copies (' + (offset > 0 ? '+' : '') + offset + ' segments)');
        }
        return text.replace(/#EXT-X-MEDIA-SEQUENCE:\d+/, '#EXT-X-MEDIA-SEQUENCE:' + live[1]);
    }

    // Timings, in milliseconds (see the top of this file).
    const twitchAdBypassTiming = {
        startWait: 2500,// hold the player at a break's start for the full-quality copy
        settle: 10000,// time on 360p before switching up
        hold: 2000,// hold the player for a newer full-quality playlist
        stalled: 10000,// no new segment for this long: drop to 360p
        gap: 300,// between back-to-back refreshes during a break
    };

    // Every playlist poll, ads or not: keeps the standby going for as long as
    // the stream is being played, at the quality the player is asking for.
    function twitchAdBypassRaceWatch(streamInfo, url, realFetch) {
        let standby = streamInfo.TwitchAdBypassStandby;
        if (standby) {
            standby.lastPoll = Date.now();
            if (streamInfo.Urls[url]) {
                standby.wanted = streamInfo.Urls[url];
            }
        } else if (streamInfo.Urls[url]) {
            standby = streamInfo.TwitchAdBypassStandby = {
                wanted: streamInfo.Urls[url],
                lastPoll: Date.now(),
                master: null,
                masterAt: 0,
                playlist: null,// newest clean playlist
                playlistLast: -1,// its newest segment's sequence number
                playlistKey: '',// and quality
                fetchedAt: 0,
                progressAt: 0,// when a playlist last brought a new segment
                exact: false,// the copy is the very variant the player asked for
                failures: 0,
                adSessions: 0,
                retrySoon: false,
                adsUntil: 0,
                inflight: null,
                wake: null,
                breakId: null,
                breakFetchAt: 0,
                switchedAt: 0,// on the full-quality copy since
                backupSince: 0,// on vaft's copy (360p) since
                servedLast: -1,// newest segment the player has been given
            };
            twitchAdBypassStandbyLoop(streamInfo, standby, realFetch);
        }
    }

    // Before vaft's search for an ad-free copy. Puts 360p first, so there is
    // something to fall back on at once (vaft only includes 360p when its
    // "drop to 360p" setting is on), and on a break's first poll refreshes
    // the standby, so the refresh runs while vaft searches.
    //
    // While the full-quality copy is playing and keeping up, vaft does not
    // search at all: the search only delays every playlist the player asks
    // for, by 1.5 to 2 seconds when every copy has ads (five tokens fetched
    // per poll). It searches again once the copy has gone half the time
    // allowed without a new segment, so 360p is ready if the copy stops.
    function twitchAdBypassRaceOrder(playerTypesToTry, startIndex, streamInfo, realFetch) {
        const i = playerTypesToTry.indexOf('autoplay');
        if (i > startIndex) {
            playerTypesToTry.splice(i, 1);
            playerTypesToTry.splice(startIndex, 0, 'autoplay');
        }
        const standby = streamInfo.TwitchAdBypassStandby;
        if (standby && standby.switchedAt && standby.breakId === streamInfo.AdBreakStartedAt && standby.playlist
            && Date.now() >= standby.adsUntil && Date.now() - standby.progressAt < twitchAdBypassTiming.stalled / 2) {
            playerTypesToTry.length = Math.min(playerTypesToTry.length, startIndex);
        }
        if (standby && standby.breakId !== streamInfo.AdBreakStartedAt) {
            standby.breakId = streamInfo.AdBreakStartedAt;
            standby.breakFetchAt = Date.now();
            standby.switchedAt = 0;
            standby.backupSince = 0;
            standby.servedLast = -1;
            twitchAdBypassStandbyRefresh(streamInfo, standby, realFetch);
            if (standby.wake) {
                standby.wake();
            }
        }
    }

    // The stream's number for the newest segment in a media playlist, or -1
    // (see Renumbering at the top of this file).
    function twitchAdBypassLastSeq(text) {
        const sequence = /#EXT-X-TWITCH-LIVE-SEQUENCE:(\d+)/.exec(text || '') || /#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text || '');
        const segments = sequence ? (text.match(/#EXTINF:/g) || []).length : 0;
        return segments ? parseInt(sequence[1], 10) + segments - 1 : -1;
    }

    // Which of the stream's qualities a playlist is.
    function twitchAdBypassVariantKey(resolution) {
        return resolution ? resolution.Resolution + '@' + resolution.FrameRate : '';
    }

    async function twitchAdBypassWaitFor(test, ms) {
        const until = Date.now() + ms;
        while (!test() && Date.now() < until) {
            await new Promise((resolve) => setTimeout(resolve, Math.min(100, until - Date.now())));
        }
        return test();
    }

    // After vaft's search, on every poll of a break. backupM3u8 is the copy
    // vaft found (normally 360p, fetched just now). Returns the standby to
    // play instead, or null to leave vaft's copy.
    async function twitchAdBypassRacePick(streamInfo, resolution, backupM3u8) {
        const picked = await twitchAdBypassRaceDecide(streamInfo, resolution, backupM3u8);
        try {
            twitchAdBypassReport(streamInfo, resolution, backupM3u8, picked);
        } catch {}
        return picked;
    }

    // Diagnostics for breaks that may loop or freeze: whenever vaft's copy
    // has ads, or vaft's copy is left playing, one line with everything the
    // choice depended on. Repeated when anything in it changes, otherwise
    // every 10 seconds.
    function twitchAdBypassReport(streamInfo, resolution, backupM3u8, picked) {
        const standby = streamInfo.TwitchAdBypassStandby;
        const vaftHasAds = !backupM3u8 || hasAdTags(backupM3u8);
        // vaft's search is skipped while full quality keeps up (see
        // RaceOrder): nothing to report then.
        if (picked && (!vaftHasAds || (!backupM3u8 && streamInfo.TwitchAdBypassReport && streamInfo.TwitchAdBypassReport.picked))) {
            return;
        }
        const now = Date.now();
        const age = (t) => t ? ((now - t) / 1000).toFixed(1) + 's ago' : 'never';
        const vaftCopy = !backupM3u8 ? (standby && standby.switchedAt ? 'vaft\'s search skipped' : 'vaft found no copy') : vaftHasAds ? 'vaft\'s copy has ads (' + ((backupM3u8.match(/#EXTINF:[^\n]*/g) || []).filter((l) => !l.includes(',live')).length) + ' ad segments)' : 'vaft\'s copy is clean';
        const playing = picked ? 'playing the full-quality copy' : vaftHasAds ? 'playing vaft\'s copy with the ads stripped (replays the last few seconds)' : 'playing vaft\'s copy';
        let full = 'no full-quality copy (proxy off or not started)';
        if (standby) {
            full = 'full-quality copy: ' + (standby.playlist ? 'has a playlist' : 'no playlist yet')
                + ', fetched ' + age(standby.fetchedAt)
                + ', last new segment ' + age(standby.progressAt)
                + ', ' + (standby.playlistKey || '?') + ' (player wants ' + twitchAdBypassVariantKey(resolution) + ')'
                + ', proxy failures in a row ' + standby.failures
                + ', proxy sessions with ads in a row ' + (standby.adSessions || 0)
                + (standby.adsUntil > now ? ', proxy resting ' + Math.round((standby.adsUntil - now) / 1000) + 's more' : '')
                + (standby.switchedAt ? ', on it since ' + age(standby.switchedAt) : standby.backupSince ? ', off it since ' + age(standby.backupSince) : '');
        }
        const key = vaftCopy.replace(/\d+ ad segments/, '') + playing + (standby ? !!standby.playlist + standby.failures + '' + (standby.adSessions || 0) + (standby.adsUntil > now) : '');
        const report = streamInfo.TwitchAdBypassReport || (streamInfo.TwitchAdBypassReport = { key: '', at: 0 });
        if (key === report.key && now - report.at < 10000) {
            return;
        }
        report.key = key;
        report.at = now;
        report.picked = !!picked;
        console.log('[Twitch Ad Bypass] break ' + Math.round((now - (streamInfo.AdBreakStartedAt || now)) / 1000) + 's: ' + vaftCopy + '; ' + playing + ' | ' + full);
    }

    async function twitchAdBypassRaceDecide(streamInfo, resolution, backupM3u8) {
        const standby = streamInfo.TwitchAdBypassStandby;
        if (!standby || standby.breakId !== streamInfo.AdBreakStartedAt) {
            return null;
        }
        standby.wanted = resolution;
        // When every copy vaft tried has ads, it hands over the last one
        // anyway, and playing that means stripping the ads out and replaying
        // the last few seconds of stream, poll after poll, for the whole
        // break. Then any clean full-quality playlist is better, at once.
        // Its segment count would also include the ads, so it says nothing
        // about how far along the stream is.
        const backupHasAds = !backupM3u8 || hasAdTags(backupM3u8);
        if (backupM3u8) {
            standby.othersHaveAds = backupHasAds;
        }
        const backupLast = backupHasAds ? -1 : twitchAdBypassLastSeq(backupM3u8);
        const usable = () => !!standby.playlist && Date.now() >= standby.adsUntil;
        // The player can switch quality mid-break (it drops in a background
        // tab, for one); the standby follows on its next refresh.
        const sameQuality = () => standby.playlistKey === twitchAdBypassVariantKey(resolution);
        // At least as far along as vaft's copy, less some slack; against a
        // copy with ads, just fresh.
        const caughtUp = (slack) => usable() && (backupLast >= 0 ? standby.playlistLast >= backupLast - slack : Date.now() - standby.fetchedAt <= 4000);

        if (standby.switchedAt) {
            // Hand over the newest playlist, waiting a little for one with a
            // new segment, at the quality asked for, if there is none yet.
            await twitchAdBypassWaitFor(() => usable() && sameQuality() && standby.playlistLast > standby.servedLast, twitchAdBypassTiming.hold);
            // A copy that stopped updating is still kept when the only
            // other choice has ads.
            if (usable() && (backupHasAds || Date.now() - standby.progressAt < twitchAdBypassTiming.stalled)) {
                standby.servedLast = Math.max(standby.servedLast, standby.playlistLast);
                return { type: 'proxy', m3u8: standby.playlist };
            }
            standby.switchedAt = 0;
            standby.backupSince = Date.now();
            standby.servedLast = backupLast;
            console.log('[Twitch Ad Bypass] full-quality copy ' + (Date.now() < standby.adsUntil ? 'is getting ads through the proxy' : 'stopped updating') + (backupHasAds ? ' - no ad-free copy until it recovers' : ' - 360p until it recovers'));
            return null;
        }

        if (!standby.backupSince) {
            // The break's first poll: wait for the refresh started with it.
            if (standby.failures < 3) {
                await twitchAdBypassWaitFor(() => caughtUp(1) && sameQuality(), standby.breakFetchAt + twitchAdBypassTiming.startWait - Date.now());
            }
            if (caughtUp(1)) {
                return twitchAdBypassSwitchUp(streamInfo, standby, 'full quality from the start of the break');
            }
            standby.backupSince = Date.now();
            console.log('[Twitch Ad Bypass] full-quality copy not ready - ' + (backupHasAds ? 'every other copy has ads' : '360p for now'));
        } else if (backupHasAds && caughtUp(0) && sameQuality()) {
            // No waiting to settle: what plays now is the ad-stripped copy.
            return twitchAdBypassSwitchUp(streamInfo, standby, 'every other copy has ads - full quality ' + Math.round((Date.now() - standby.breakId) / 1000) + 's into the break');
        } else if (Date.now() - standby.backupSince >= twitchAdBypassTiming.settle && caughtUp(0) && sameQuality()) {
            return twitchAdBypassSwitchUp(streamInfo, standby, 'switching up to full quality ' + Math.round((Date.now() - standby.breakId) / 1000) + 's into the break');
        }
        standby.servedLast = backupLast;
        return null;
    }

    function twitchAdBypassSwitchUp(streamInfo, standby, message) {
        standby.switchedAt = Date.now();
        standby.progressAt = Date.now();
        standby.servedLast = standby.playlistLast;
        console.log('[Twitch Ad Bypass] ' + message + ' (' + standby.wanted.Resolution + ')');
        return { type: 'proxy', m3u8: standby.playlist };
    }

    // At the end of a break, before vaft decides whether to reload the
    // player: no reload when the break ended on the full-quality copy of the
    // very variant the player is playing.
    function twitchAdBypassRaceEnd(streamInfo) {
        const standby = streamInfo.TwitchAdBypassStandby;
        if (streamInfo.LastCommittedBackupPlayerType === 'proxy' && standby && standby.switchedAt && standby.exact) {
            streamInfo.LastCommittedBackupPlayerType = null;
            console.log('[Twitch Ad Bypass] break ended on the full-quality copy - carrying straight on, no player reload');
        }
    }

    async function twitchAdBypassStandbyLoop(streamInfo, standby, realFetch) {
        // Ends once the player stops polling (paused, or on another channel);
        // the next poll starts a new one.
        while (Date.now() - standby.lastPoll < 30000) {
            await twitchAdBypassStandbyRefresh(streamInfo, standby, realFetch);
            const pause = streamInfo.IsShowingAd ? (standby.failures ? 2000 : standby.retrySoon ? 1500 : twitchAdBypassTiming.gap) : standby.retrySoon ? 3000 : 20000;
            standby.retrySoon = false;
            await new Promise((resolve) => {
                const timer = setTimeout(resolve, pause);
                standby.wake = () => {
                    clearTimeout(timer);
                    resolve();
                };
            });
            standby.wake = null;
        }
        if (streamInfo.TwitchAdBypassStandby === standby) {
            streamInfo.TwitchAdBypassStandby = null;
        }
    }

    // One fetch of the standby's playlist through the proxy. Only one runs at
    // a time; callers share it.
    function twitchAdBypassStandbyRefresh(streamInfo, standby, realFetch) {
        if (!standby.inflight) {
            standby.inflight = twitchAdBypassStandbyFetch(streamInfo, standby, realFetch).finally(() => {
                standby.inflight = null;
            });
        }
        return standby.inflight;
    }

    async function twitchAdBypassStandbyFetch(streamInfo, standby, realFetch) {
        if (!standby.wanted || Date.now() < standby.adsUntil) {
            return;
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
            // A new full-quality session every ten minutes, or when the old one
            // stops answering. Token and master playlist come straight from
            // Twitch; only the media playlist below goes through the proxy.
            if (!standby.master || Date.now() - standby.masterAt > 10 * 60 * 1000) {
                const tokenResponse = await getAccessToken(streamInfo.ChannelName, 'popout');
                const token = await tokenResponse.json();
                const access = token?.data?.streamPlaybackAccessToken || token?.streamPlaybackAccessToken;
                if (!access) {
                    throw new Error('no access token');
                }
                const usher = new URL('https://usher.ttvnw.net/api/' + (V2API ? 'v2/' : '') + 'channel/hls/' + streamInfo.ChannelName + '.m3u8' + streamInfo.UsherParams);
                usher.searchParams.set('sig', access.signature);
                usher.searchParams.set('token', access.value);
                const master = await realFetch(usher.href, { signal: controller.signal });
                if (master.status !== 200) {
                    throw new Error('master playlist HTTP ' + master.status);
                }
                standby.master = await master.text();
                standby.masterAt = Date.now();
            }
            const wanted = standby.wanted;
            const directUrl = getStreamUrlForResolution(standby.master, wanted);
            const proxiedUrl = directUrl && directUrl.replace(/^(https:\/\/[a-z0-9-]+)\.playlist\.ttvnw\.net\//i, '$1.playlist.live-video.net/');
            if (!proxiedUrl || proxiedUrl === directUrl) {
                throw new Error('unexpected playlist address ' + String(directUrl).slice(0, 60));
            }
            const lines = standby.master.split(/\r?\n/);
            const variantLine = lines[lines.indexOf(directUrl) - 1] || '';
            const variant = variantLine.startsWith('#EXT-X-STREAM-INF') ? parseAttributes(variantLine) : {};
            const response = await realFetch(proxiedUrl, { signal: controller.signal });
            if (response.status !== 200) {
                standby.master = null;
                throw new Error('HTTP ' + response.status);
            }
            const playlist = await response.text();
            if (hasAdTags(playlist)) {
                // Twitch puts ads on some sessions through a busy public proxy
                // too, session by session. Start a fresh one in a few seconds;
                // after three in a row, rest the proxy for a minute, unless
                // every other copy has ads as well, when there is nothing to
                // rest on. The last clean playlist is kept, but brings
                // nothing new.
                standby.master = null;
                standby.adSessions = (standby.adSessions || 0) + 1;
                if (streamInfo.IsShowingAd) {
                    console.log('[Twitch Ad Bypass] the proxy\'s full-quality copy has ads too (' + standby.adSessions + ' in a row' + (standby.othersHaveAds ? ', and so has vaft\'s copy' : '') + ') - trying a fresh one');
                }
                if (standby.adSessions >= 3 && !(streamInfo.IsShowingAd && standby.othersHaveAds)) {
                    standby.adSessions = 0;
                    standby.adsUntil = Date.now() + 60000;
                    console.log('[Twitch Ad Bypass] the proxy is getting ads too - 360p for breaks in the next minute');
                } else {
                    standby.retrySoon = true;
                }
                return;
            }
            const last = twitchAdBypassLastSeq(playlist);
            if (last > standby.playlistLast || !standby.playlist || last < standby.playlistLast - 30) {
                standby.progressAt = Date.now();
            }
            standby.playlist = playlist;
            standby.playlistLast = last;
            standby.playlistKey = twitchAdBypassVariantKey(wanted);
            standby.exact = variant['RESOLUTION'] == wanted.Resolution && variant['FRAME-RATE'] == wanted.FrameRate;
            standby.fetchedAt = Date.now();
            standby.failures = 0;
            standby.adSessions = 0;
        } catch (err) {
            standby.failures++;
            if (standby.failures === 1 || standby.failures % 10 === 0 || (streamInfo.IsShowingAd && standby.othersHaveAds)) {
                console.log('[Twitch Ad Bypass] full-quality standby: ' + (err.name === 'AbortError' ? 'proxy timed out' : err.message) + ' (' + standby.failures + ' in a row)');
            }
        } finally {
            clearTimeout(timer);
        }
    }

    // vaft splices this into the worker it builds for Twitch's player.
    const race = enabled ? [
        twitchAdBypassRaceWatch,
        twitchAdBypassRaceOrder,
        twitchAdBypassLastSeq,
        twitchAdBypassVariantKey,
        twitchAdBypassWaitFor,
        twitchAdBypassRacePick,
        twitchAdBypassReport,
        twitchAdBypassRaceDecide,
        twitchAdBypassSwitchUp,
        twitchAdBypassRaceEnd,
        twitchAdBypassStandbyLoop,
        twitchAdBypassStandbyRefresh,
        twitchAdBypassStandbyFetch,
    ] : [];
    window.twitchAdBypassWorker = 'let twitchAdBypassRenumbered = 0;\n'
        + 'const twitchAdBypassTiming = ' + JSON.stringify(twitchAdBypassTiming) + ';\n'
        + [twitchAdBypassRenumber].concat(race).map(String).join('\n');
})();
