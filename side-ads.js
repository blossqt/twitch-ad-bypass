// Video ads Twitch plays in a <video> of their own: beside the stream, which
// it squeezes over to make room, or above chat. They never pass through the
// stream, so vaft never sees them; csai.js stops Twitch asking for most of
// them, and this catches any that still turn up.
//
// They give themselves away in three ways: they are labelled "Video
// Advertisement" (directly, or through aria-labelledby pointing at a hidden
// span), they sit in the slot Twitch keeps for them, and they often load from
// an ad server (Amazon's, sometimes Google's; some now come from a CloudFront
// address, so that test alone misses them). The stream itself always plays
// from a blob: URL (Media Source), which none of the tests can match, so it
// is never touched.
//
// Each ad is muted and hidden together with the panel it sits in. It is left
// playing: Twitch puts its layout back when the ad ends, and a paused ad
// could hold the squeeze open. While any ad is hidden, <html> carries
// data-twitch-ad-bypass-hiding, and page.css uses that to put the squeezed
// stream back to full size (only then, so an ad this missed is never left
// lying on top of the stream).
//
// The approach, the ad label and the rules for finding the ad's panel come
// from TTV-AB by GosuDRM, https://github.com/GosuDRM/TTV-AB (MIT, with
// attribution).
(function () {
    'use strict';
    const AD_HOST = /(?:^|\.)(?:media-amazon\.com|amazon-adsystem\.com|2mdn\.net|doubleclick\.net|googlesyndication\.com)$/i;
    const AD_LABEL = /^(?:video advertisement|this advertisement)/i;
    // Where Twitch puts these ads: the panel above chat (beside .stream-chat
    // inside .chat-shell) and the one beside the squeezed stream (selectors
    // from uBlock Origin's quick-fixes list, uAssets issue #5184).
    const AD_SLOT = '.chat-shell > * > :not(.stream-chat), .stream-display-ad__wrapper + * > * > *';
    // The ad player's own controls (play, unmute, captions).
    const AD_CONTROLS = '.outstream-controls';
    // The panel search never climbs into the player, chat or page frame.
    const BOUNDARY = [
        'main', '#root', '.chat-shell', '.stream-chat', '.channel-root', '.persistent-player',
        '.video-player', '.stream-display-ad__wrapper', '[data-a-target="video-player"]',
        '[data-a-target="chat-scroller"]', '[data-a-target="chat-input"]', '[data-a-target="side-nav-bar"]',
        '[data-test-selector="chat-scrollable-area__message-container"]', '.stream-chat-header',
    ].join(',');
    const PANEL_DEPTH = 4;
    const PANEL_RELEASE_MS = 10000;

    // video -> what it looked like before, to put back if Twitch reuses the
    // element for something that isn't an ad.
    const hidden = new WeakMap();
    // The same videos, while they are on the page, for the re-check below.
    const live = new Set();
    const reported = new WeakSet();

    function markPage() {
        const root = document.documentElement;
        if (live.size && !root.hasAttribute('data-twitch-ad-bypass-hiding')) {
            root.setAttribute('data-twitch-ad-bypass-hiding', '');
        } else if (!live.size && root.hasAttribute('data-twitch-ad-bypass-hiding')) {
            root.removeAttribute('data-twitch-ad-bypass-hiding');
        }
    }

    function sourcesOf(video) {
        return [video.currentSrc, video.getAttribute('src')]
            .concat(Array.from(video.querySelectorAll('source[src]'), (s) => s.getAttribute('src')))
            .filter(Boolean);
    }

    function hostOf(src) {
        try {
            return new URL(src, location.href).hostname;
        } catch {
            return '';
        }
    }

    // aria-label, or the text of whatever aria-labelledby points at.
    function labelOf(video) {
        const label = (video.getAttribute('aria-label') || '').trim();
        if (label) {
            return label;
        }
        return (video.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
            .map((id) => (document.getElementById(id)?.textContent || '').trim())
            .filter(Boolean).join(' ');
    }

    // The ad slot holding this video, if it is one.
    function slotOf(video) {
        const slot = video.closest(AD_SLOT);
        if (slot && !isBoundary(slot, video)) {
            return slot;
        }
        // Or the nearest wrapper that also holds the ad player's controls.
        let element = video.parentElement;
        for (let depth = 0; element && depth < 6 && !isBoundary(element, video); depth++, element = element.parentElement) {
            if (element.querySelector(AD_CONTROLS)) {
                return element;
            }
        }
        return null;
    }

    function isAd(video) {
        const sources = sourcesOf(video);
        if (!sources.length || sources.some((s) => s.startsWith('blob:'))) {
            return false;
        }
        return sources.some((s) => AD_HOST.test(hostOf(s))) || AD_LABEL.test(labelOf(video)) || !!slotOf(video);
    }

    // Host, label, and the nearest named element around it, e.g.
    // "cdn.example.com, "Video Advertisement", in .chat-shell".
    function describe(video) {
        const src = sourcesOf(video)[0] || '';
        let place = '';
        for (let element = video.parentElement; element && element !== document.body; element = element.parentElement) {
            const named = Array.from(element.classList).find((c) => !/^(?:Layout|Sc|Inject|Core)[A-Za-z]*-|^tw-|^[a-zA-Z]{5,7}$/.test(c));
            if (named) {
                place = ', in .' + named;
                break;
            }
        }
        return (hostOf(src) || src.slice(0, 40) || 'no source') + (labelOf(video) ? ', "' + labelOf(video).slice(0, 60) + '"' : '') + place;
    }

    function isBoundary(element, video) {
        if (!(element instanceof HTMLElement) || element === document.body || element === document.documentElement || !element.parentElement) {
            return true;
        }
        if (element.matches(BOUNDARY) || element.querySelector(BOUNDARY)) {
            return true;
        }
        // Anything holding another video (the stream, above all) is not the ad's own panel.
        return Array.from(element.querySelectorAll('video')).some((other) => other !== video && !hidden.has(other));
    }

    // The ad's own panel: the slot Twitch keeps for it, with its countdown and
    // buttons. Failing that, its parent, and further up only through wrappers
    // that hold nothing else.
    function findPanel(video) {
        const slot = slotOf(video);
        if (slot) {
            return slot;
        }
        let panel = video.parentElement;
        if (isBoundary(panel, video)) {
            return null;
        }
        for (let depth = 1; depth < PANEL_DEPTH; depth++) {
            const parent = panel.parentElement;
            if (!parent || parent.childElementCount !== 1 || isBoundary(parent, video)) {
                break;
            }
            panel = parent;
        }
        return panel;
    }

    function setHidden(element, saved) {
        saved.display = [element.style.getPropertyValue('display'), element.style.getPropertyPriority('display')];
        element.style.setProperty('display', 'none', 'important');
    }

    function putBack(element, saved) {
        if (saved.display && saved.display[0]) {
            element.style.setProperty('display', saved.display[0], saved.display[1]);
        } else {
            element.style.removeProperty('display');
        }
    }

    function hide(video) {
        let state = hidden.get(video);
        if (!state) {
            state = { video: {}, muted: video.muted, volume: video.volume, panel: null, panelSaved: {} };
            hidden.set(video, state);
            live.add(video);
            markPage();
            setHidden(video, state.video);
            console.log('[Twitch Ad Bypass] hid a video ad beside the stream or chat (' + describe(video) + ')');
        } else if (video.style.getPropertyValue('display') !== 'none') {
            // Twitch re-rendered the element and dropped the style.
            video.style.setProperty('display', 'none', 'important');
        }
        if (!video.muted) {
            video.muted = true;
        }
        if (video.volume !== 0) {
            video.volume = 0;
        }
        if (!state.panel || !state.panel.isConnected || !state.panel.contains(video)) {
            if (state.panel) {
                putBack(state.panel, state.panelSaved);
            }
            state.panel = findPanel(video);
            if (state.panel) {
                setHidden(state.panel, state.panelSaved);
            }
        }
    }

    function restore(video) {
        const state = hidden.get(video);
        hidden.delete(video);
        live.delete(video);
        markPage();
        putBack(video, state.video);
        video.muted = state.muted;
        video.volume = state.volume;
        if (state.panel) {
            putBack(state.panel, state.panelSaved);
        }
        console.log('[Twitch Ad Bypass] a hidden video is no longer an ad (' + describe(video) + '), showing it again');
    }

    function check(video) {
        if (!(video instanceof HTMLVideoElement)) {
            return;
        }
        if (isAd(video)) {
            hide(video);
        } else if (hidden.has(video)) {
            restore(video);
        } else if (!reported.has(video) && sourcesOf(video).length && !sourcesOf(video).some((s) => s.startsWith('blob:'))) {
            // Not the stream and not recognised as an ad. Noted once, so a new
            // kind of ad that slips through can be identified from the console.
            reported.add(video);
            console.log('[Twitch Ad Bypass] left a non-stream video alone (' + describe(video) + ')');
        }
    }

    function checkWithin(node) {
        if (node instanceof HTMLVideoElement) {
            check(node);
        } else if (node instanceof Element) {
            node.querySelectorAll('video').forEach(check);
        }
    }

    // Once an ad's video is gone, its panel is shown again if Twitch keeps it
    // around (normally it goes with the video).
    function released(node) {
        const videos = node instanceof HTMLVideoElement ? [node] : node instanceof Element ? Array.from(node.querySelectorAll('video')) : [];
        for (const video of videos) {
            const state = hidden.get(video);
            live.delete(video);
            markPage();
            if (!state || !state.panel) {
                continue;
            }
            const panel = state.panel;
            setTimeout(() => {
                if (!video.isConnected && panel.isConnected && !Array.from(panel.querySelectorAll('video')).some((v) => hidden.has(v))) {
                    putBack(panel, state.panelSaved);
                }
                try {
                    if (!video.isConnected) {
                        video.pause();
                    }
                } catch {}
            }, PANEL_RELEASE_MS);
        }
    }

    new MutationObserver((records) => {
        for (const record of records) {
            if (record.type === 'attributes') {
                check(record.target instanceof HTMLSourceElement ? record.target.closest('video') : record.target);
                continue;
            }
            record.addedNodes.forEach(checkWithin);
            record.removedNodes.forEach(released);
        }
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'aria-label'] });

    // Media events don't bubble, but a capturing listener on the document
    // still sees them: catches a source set late and attempts to unmute.
    for (const type of ['loadstart', 'play', 'playing', 'volumechange']) {
        document.addEventListener(type, (event) => check(event.target), true);
    }

    // React re-renders can drop the hiding style without touching anything
    // watched above, so the ads currently on the page are re-checked each second.
    setInterval(() => {
        for (const video of live) {
            if (video.isConnected) {
                check(video);
            } else {
                live.delete(video);
            }
        }
        markPage();
    }, 1000);

    if (document.readyState !== 'loading') {
        checkWithin(document.documentElement);
    }
})();
