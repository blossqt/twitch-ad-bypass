// The settings are localStorage switches on twitch.tv (this extension's
// scripts' and vaft's own), so the popup reads and writes them in the open
// Twitch tab instead of keeping a copy that could drift. The scripts read
// them once as the page loads.
//
// [checkbox id, localStorage key, value stored when the box is unticked]
// A ticked box removes the key, leaving the script on its default.
const SETTINGS = [
  ['skip-csai', 'twitchAdBypass_csaiStub', 'false'],
  ['use-proxy', 'twitchAdBypass_proxy', 'false'],
  ['show-label', 'twitchAdSolutions_hideAdOverlay', 'true'],
  ['low-quality', 'twitchAdSolutions_preferLowQualityBackup', 'false'],
  ['reload-after', 'twitchAdSolutions_reloadPlayerAfterAd', 'false'],
];

const $ = (id) => document.getElementById(id);

// Both run inside the Twitch page, so they can only use what they are passed.
function readPage(keys) {
  return {
    engine: window.twitchAdSolutionsVersion ?? null,
    values: keys.map((key) => localStorage.getItem(key)),
  };
}

function writePage(key, value) {
  if (value === null) {
    localStorage.removeItem(key);
  } else {
    localStorage.setItem(key, value);
  }
}

async function inTab(tabId, func, args) {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func,
    args,
  });
  return injection.result;
}

function setStatus(state, text) {
  $('status').dataset.state = state;
  $('status-text').textContent = text;
}

function offerReload(tab) {
  const button = $('reload');
  button.hidden = false;
  button.onclick = () => {
    chrome.tabs.reload(tab.id);
    window.close();
  };
}

async function showEngineVersion() {
  try {
    const source = await (await fetch(chrome.runtime.getURL('vaft.js'))).text();
    const version = source.match(/vaft v(\S+)/);
    $('engine').textContent = version ? 'vaft ' + version[1] : 'vaft';
  } catch {
    // The footer keeps its plain "vaft".
  }
}

async function main() {
  showEngineVersion();

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  // tab.url is only visible for sites the extension has access to, so any
  // other site leaves it undefined.
  if (!tab || !tab.url || !/^https?:\/\/([^/]+\.)?twitch\.tv\//.test(tab.url)) {
    setStatus('idle', 'Open a Twitch stream to use this.');
    return;
  }

  let page;
  try {
    page = await inTab(tab.id, readPage, [SETTINGS.map(([, key]) => key)]);
  } catch {
    setStatus('off', 'Can’t reach this tab. Reload it and try again.');
    offerReload(tab);
    return;
  }

  if (page.engine) {
    setStatus('on', 'Active on this tab.');
  } else {
    // Tabs opened before the extension was installed or reloaded.
    setStatus('off', 'Not running on this tab yet. Reload it to start.');
    offerReload(tab);
  }

  SETTINGS.forEach(([id, key, offValue], i) => {
    const box = $(id);
    box.checked = page.values[i] !== offValue;
    box.onchange = async () => {
      await inTab(tab.id, writePage, [key, box.checked ? null : offValue]);
      if (id === 'use-proxy') {
        // The browser-wide proxy rule lives with background.js.
        await chrome.storage.local.set({ proxyEnabled: box.checked });
      }
      $('apply-hint').hidden = false;
      offerReload(tab);
    };
  });
  $('settings').hidden = false;
  showProxy();
}

async function showProxy() {
  const status = await chrome.runtime.sendMessage({ type: 'proxy-status' }).catch(() => null);
  if (!status) {
    return;
  }
  const field = $('proxy-server');
  const isDefault = (servers) => servers.length === 1 && servers[0] === status.defaultServer;
  field.placeholder = status.defaultServer;
  field.value = isDefault(status.servers) ? '' : status.servers.join(', ');
  const note = () => {
    if (status.blocked) {
      return 'Another extension controls the browser’s proxy settings, so this one can’t use a proxy.';
    }
    return field.value.trim()
      ? 'Your proxy. Clear the box to go back to the default.'
      : 'Default: the TTV LOL PRO project’s free public proxy (Netherlands, forwarding to Russia), provided as-is.';
  };
  $('proxy-note').textContent = note();
  field.onchange = async () => {
    const text = field.value.trim();
    const valid = !text || text.split(/[\s,]+/).every((s) => /^[a-z0-9.-]+:\d{1,5}$/i.test(s));
    if (!valid) {
      $('proxy-note').textContent = 'Use host:port, for example proxy.example.com:8080.';
      return;
    }
    await chrome.storage.local.set({ proxyServer: text });
    $('proxy-note').textContent = note();
  };
  $('proxy-field').hidden = false;
}

main();
