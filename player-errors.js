// When Twitch's player gives up with an error it can retry, such as "The
// video download was cancelled. Please try again. (Error #1000)" after a
// buffering timeout, it offers "Click Here to Reload Player". This presses it,
// a few seconds after the error shows, so the stream comes back on its own.
//
// Only that overlay counts: its message must carry "(Error #<number>)" and it
// must have a button, so the mature-content and age gates (the same overlay,
// with a "Start Watching" button) and errors with nothing to retry ("This
// video is unavailable. (Error #5000)") are left alone. At most once every 30
// seconds and three times in ten minutes, so a stream that is really down is
// not reloaded in a loop.
(function () {
    'use strict';
    const GATE = '[data-a-target="player-overlay-content-gate"]';
    const ERROR = /\(Error #(\d+)\)/;
    const SETTLE_MS = 3000;
    const GAP_MS = 30000;
    const WINDOW_MS = 10 * 60 * 1000;
    const MAX_IN_WINDOW = 3;
    const pressed = [];
    let seenAt = 0;

    function retryableError() {
        for (const gate of document.querySelectorAll(GATE)) {
            const button = gate.querySelector('button');
            if (button && ERROR.test(gate.textContent || '')) {
                const text = gate.querySelector('strong, p');
                return { message: ((text || gate).textContent || '').trim(), button };
            }
        }
        return null;
    }

    setInterval(() => {
        const error = retryableError();
        if (!error) {
            seenAt = 0;
            return;
        }
        const now = Date.now();
        if (!seenAt) {
            seenAt = now;
        }
        while (pressed.length && now - pressed[0] > WINDOW_MS) {
            pressed.shift();
        }
        if (now - seenAt < SETTLE_MS || pressed.length >= MAX_IN_WINDOW || (pressed.length && now - pressed[pressed.length - 1] < GAP_MS)) {
            return;
        }
        pressed.push(now);
        seenAt = 0;
        console.log('[Twitch Ad Bypass] the player stopped ("' + error.message.slice(0, 120) + '") - reloading it');
        error.button.click();
    }, 1000);
})();
