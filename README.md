# Twitch Ad Bypass

A browser extension that keeps Twitch streams playing through ad breaks.
Edge, Chrome (111+) and Firefox (128+).

It grew out of the TwitchAdSolutions **vaft** userscript. That script stopped
working because its repo was archived on 2026-03-05 while Twitch kept
changing how it delivers ads. This extension runs the maintained fork of vaft
(ryanbr/TwitchAdSolutions, v68.5.7) and adds what the userscript lacks.

## What handles what

| Ad | Where Twitch puts it | Handled by |
|---|---|---|
| Live prerolls and midrolls | Stitched into the stream playlist | `vaft.js` swaps to an ad-free copy of the stream for the break; `race.js` makes that copy full quality (see below) |
| VOD prerolls, some live ads | A separate ad player over the paused stream, ordered from `edge.ads.twitch.tv` or Twitch's `FetchAds` GraphQL query | `csai.js` answers both with no ads |
| Video ads beside the stream (which Twitch squeezes aside for them) and above chat | Separate `<video>` elements, ordered through the `FetchAds` query | `csai.js` answers the query with no ads, so they never load. Any that still appear: `side-ads.js` mutes and hides them with their panel and gives the stream its full size back, with `page.css` and `vaft.js` as backup |
| Display ads the stream is squeezed for | Page elements, ordered through the `FetchAds` query | `csai.js`, then `page.css` |
| Banners, "allow ads" screen | Page elements and Amazon's ad script | `page.css`, and `rules.json` blocks the script |

## Full quality during a break

Twitch stitches ads into every full-quality copy of a live stream, so the
only ad-free copy it hands out directly is its 360p one. Twitch decides by
the country of whoever fetches the stream's playlist, so a full-quality copy
fetched through a proxy in a country without Twitch ads comes back clean.

The full-quality copy is prepared ahead of time:

1. While you watch, a **standby** full-quality copy is kept ready: its
   playlist is fetched through the proxy every 20 seconds, which keeps the
   proxy connection open (about three small requests a minute).
2. When a break starts, the standby is refreshed at once, and the player
   waits up to 2.5 seconds for it (it has a few seconds of video buffered,
   so this doesn't show). If it comes back clean, the stream goes
   **straight to full quality**.
3. Otherwise the ad-free **360p copy** Twitch serves directly plays, and the
   stream switches up once that has played for 10 seconds and the standby
   has caught up with it. Switching again any sooner is what stalls Twitch's
   player for 10 seconds or more.

   On some channels and breaks Twitch puts ads on the 360p copy too, and on
   every other copy vaft tries. Left to itself, vaft then strips the ads out
   and replays the last few seconds of stream over and over, which looks
   like the video looping or frozen. In that case the stream goes to full
   quality as soon as the standby is ready, with no 10-second wait.
4. On full quality, the standby is refreshed continuously and the player
   gets each new piece of the stream as soon as it arrives. If it stops
   arriving for 10 seconds, or Twitch serves ads through the proxy too (it
   does now and then to a busy public proxy), the stream drops to 360p and
   comes back up as in step 3. When 360p has ads too, a copy that has
   stopped arriving is kept rather than dropped. While full quality keeps
   up, vaft's own search for an ad-free copy is skipped, so each piece of
   the stream reaches the player without waiting on it.
5. When a break ends on the full-quality copy, the player just carries on:
   it is the same stream, so there is no reload and nothing is skipped. A
   break that ends on 360p still reloads the player at full quality, which
   skips the few seconds it had fallen behind.

**Why switching copies is seamless.** Every copy of a stream is cut into the
same segments, byte for byte, but a copy that has had ads stitched in numbers
them differently (after a preroll it counts from where the ads began, and
each midroll shifts it again). Twitch's player keeps its place by those
numbers, so a switch to a clean copy used to leave it waiting for segments
it thought it already had, then skipping ahead: a stall that grew with every
break, to well over a minute in a background tab. Each playlist also carries
the stream's own number for its segments, so the extension renumbers every
playlist by that before the player sees it. This also applies with the proxy
off.

During a break the banner reads **"Blocking ads (autoplay)"** while on 360p
and **"Blocking ads (proxy)"** while on full quality.

**What goes through the proxy:** only the standby's playlist (a small text
file), every 20 seconds while you watch and every second or two during a
break. The video itself, your login, the stream you are watching and the
rest of your browsing all stay direct. This works because Twitch serves each
playlist under two hostnames: its player uses `*.playlist.ttvnw.net`, and the
proxy rule covers only `*.playlist.live-video.net`, which the extension uses
for the standby alone.

**The default proxy** is the TTV LOL PRO project's free public proxy (in the
Netherlands, forwarding to Russia). It is provided as-is, it can be slow or
down, and Twitch can tell it is a proxy. It sees which Twitch playlist
server you connect to, not what you watch (the connection is encrypted). You
can put your own `host:port` in the popup instead.

In Edge and Chrome only one extension can control the proxy settings at a
time. If a VPN or proxy extension holds them, the popup says so, and breaks
stay on 360p.

## Install

Remove the vaft userscript (and any other Twitch ad blocker) first. Two
ad blockers both hooking the Twitch player fight each other.

Download the code: `git clone https://github.com/blossqt/twitch-ad-bypass`,
or **Code → Download ZIP** on GitHub and extract it.

**Edge / Chrome**
1. Open `edge://extensions` (or `chrome://extensions`).
2. Turn on **Developer mode**.
3. **Load unpacked** → choose this `twitch-ad-bypass` folder.
4. Reload any open Twitch tabs.

Edge runs the extension from this folder, so keep it where it is while the
extension is installed.

**Firefox**
- To try it: `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on**
  → pick `manifest.json`. It stays until Firefox restarts.
- To keep it: release Firefox only installs signed add-ons. Either sign it for
  yourself as an unlisted add-on on addons.mozilla.org (free, no review queue),
  or use Firefox Developer Edition with `xpinstall.signatures.required` set to
  `false` and install a zip of this folder.

## The popup

Click the toolbar icon on a Twitch tab. It says whether the blocker is
running in that tab, and has these switches:

- Skip ads Twitch plays outside the stream: over a paused stream, above chat, or beside it (`csai.js`)
- Play 360p during a break when there is no ad-free stream, instead of a black screen
- Full quality during a break, through a proxy (with the proxy server box)
- Show "Blocking ads" on the player during a break
- Reload the player after each break

The switches take effect when the tab reloads; the proxy server applies at once.

## When Twitch changes something

Run this to pull the newest engine from the maintained fork, then press the
reload arrow on the extension in `edge://extensions`:

```bash
python update_engine.py
```

It adds six one-line hooks for `race.js` to the engine. If the fork has
changed the code they attach to, it stops with a message and leaves
`vaft.js` as it was.

To see what the blocker is doing, open the browser console on a Twitch tab
and filter for `[AD DEBUG]` (vaft) or `[Twitch Ad Bypass]` (this extension).

## Files

| File | |
|---|---|
| `manifest.json` | Loads `race.js`, `csai.js` and `vaft.js` into the page before Twitch's own code, in all Twitch frames |
| `vaft.js` | The vaft engine plus six hook lines marked `[twitch-ad-bypass]`. Written by `update_engine.py`; don't edit it by hand |
| `race.js` | The full-quality standby and the switch to it, and the renumbering of every playlist, run inside Twitch's video worker |
| `side-ads.js` | Hides any video ads beside the stream or above chat that still get through, and undoes the squeeze |
| `player-errors.js` | Presses "Click Here to Reload Player" when Twitch's player stops with an error it can retry, such as Error #1000 (at most once every 30 seconds, three times in ten minutes) |
| `background.js` | Sends `*.playlist.live-video.net` through the proxy, nothing else |
| `csai.js` | Answers Twitch's requests for ads played outside the stream (`edge.ads.twitch.tv`, and the `FetchAdsService_FetchAds` GraphQL query) with "no ads" |
| `page.css` | Hides ad elements outside the stream |
| `rules.json` | Blocks Amazon's display-ad script on Twitch |
| `popup.html`, `popup.js` | The toolbar popup |
| `make_icons.py` | Draws `icons/` in the app suite's style |
| `LICENSE` | This extension's MIT license |
| `LICENSE-vaft` | vaft's MIT license |

vaft is © TwitchAdSolutions contributors, MIT licensed. The empty-answer
approach in `csai.js` follows TwitchAdSolutions PR #252 by zurarah; the proxy
default and playlist hostnames come from TTV LOL PRO; the hiding rules in
`page.css` come from uBlock Origin's filter lists. `side-ads.js` adapts the
separate video-ad guard from TTV-AB by GosuDRM,
https://github.com/GosuDRM/TTV-AB (MIT with attribution).
