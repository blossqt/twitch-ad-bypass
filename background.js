// Routes one family of hostnames through the proxy: Twitch's media playlists
// under their second name, useNN.playlist.live-video.net.
//
// Twitch decides whether to stitch ads into a stream by the country of
// whoever fetches its media playlist. Fetched from a country where Twitch
// sells no ads, the playlist comes back ad-free at full quality. Twitch's own
// player always uses the other name, useNN.playlist.ttvnw.net, so nothing
// reaches the proxy unless race.js asks for the live-video.net name, which it
// does only for the full-quality copy it fetches during an ad break. The
// video itself, the access token, the master playlist, the stream outside
// breaks and the rest of your browsing all stay direct.
//
// When the proxy can't be reached the browser goes direct instead; that copy
// has the ads, race.js notices, and the break stays on 360p.

// Edge and newer Chrome define `browser` too, so ask for something only
// Firefox has.
const isFirefox = typeof browser !== 'undefined' && typeof browser.runtime?.getBrowserInfo === 'function';
const api = isFirefox ? browser : chrome;

// The TTV LOL PRO project's free public proxy (in the Netherlands,
// forwarding to Russia), provided as-is, with a separate host per browser.
const DEFAULT_SERVER = isFirefox ? 'firefox.api.cdn-perfprod.com:2023' : 'chromium.api.cdn-perfprod.com:2023';
const PROXIED_HOST = /\.playlist\.live-video\.net$/i;

let settings = { enabled: true, servers: [DEFAULT_SERVER] };

// "host:port", several separated by commas or spaces, tried in order.
// Anything else is ignored, and an empty list means the default.
function parseServers(text) {
  const list = String(text || '')
    .split(/[\s,]+/)
    .filter((s) => /^[a-z0-9.-]+:\d{1,5}$/i.test(s));
  return list.length ? list : [DEFAULT_SERVER];
}

async function load() {
  const saved = await api.storage.local.get(['proxyEnabled', 'proxyServer']);
  settings = { enabled: saved.proxyEnabled !== false, servers: parseServers(saved.proxyServer) };
}

// Chromium: one PAC script for the whole browser, which hands back DIRECT
// for everything but the proxied playlist name. Firefox decides per request
// below instead.
async function apply() {
  if (isFirefox) {
    return;
  }
  if (!settings.enabled) {
    await chrome.proxy.settings.clear({ scope: 'regular' });
    return;
  }
  const route = settings.servers.map((s) => 'PROXY ' + s).concat('DIRECT').join('; ');
  const pac = `function FindProxyForURL(url, host) {
    if (${PROXIED_HOST}.test(host)) {
      return ${JSON.stringify(route)};
    }
    return "DIRECT";
  }`;
  await chrome.proxy.settings.set({ value: { mode: 'pac_script', pacScript: { data: pac } }, scope: 'regular' });
}

const ready = load().then(apply).catch((err) => console.error('[Twitch Ad Bypass] proxy setup failed', err));

if (isFirefox) {
  browser.proxy.onRequest.addListener(async (details) => {
    await ready;
    if (!settings.enabled || !PROXIED_HOST.test(new URL(details.url).hostname)) {
      return { type: 'direct' };
    }
    return settings.servers
      .map((s) => {
        const [host, port] = s.split(':');
        return { type: 'http', host, port: Number(port), failoverTimeout: 5 };
      })
      .concat({ type: 'direct' });
  }, { urls: ['*://*.live-video.net/*'] });
}

api.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.proxyEnabled || changes.proxyServer)) {
    load().then(apply).catch(() => {});
  }
});

async function status() {
  await ready;
  let blocked = false;
  if (!isFirefox) {
    try {
      const { levelOfControl } = await chrome.proxy.settings.get({});
      // Another extension (a VPN, say) can own the browser's proxy
      // settings, and then this one can't route anything.
      blocked = levelOfControl === 'controlled_by_other_extensions' || levelOfControl === 'not_controllable';
    } catch {}
  }
  return { ...settings, defaultServer: DEFAULT_SERVER, blocked };
}

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'proxy-status') {
    status().then(sendResponse, () => sendResponse(null));
    return true;
  }
  return false;
});
