"""Pull the newest vaft engine from the maintained TwitchAdSolutions fork.

Twitch changes how it delivers ads every few months. The vaft userscript this
extension grew from stopped keeping up when pixeltris archived the original
repo in March 2026; ryanbr's fork carried on, and vaft.js is copied from it:

    python update_engine.py          # the fork's newest commit
    python update_engine.py <sha>    # a particular commit

The userscript header is swapped for a note of the version and commit it came
from, which the popup reads back, and one-line hooks are added for race.js
(see PATCHES and REPLACEMENTS). If the fork has changed the code they hang off, this
stops and leaves vaft.js alone. Reload the extension afterwards (the reload
arrow on edge://extensions or chrome://extensions).
"""

from __future__ import annotations

import json
import re
import sys
import urllib.request
from pathlib import Path

REPO = "ryanbr/TwitchAdSolutions"
HERE = Path(__file__).resolve().parent
ENGINE = HERE / "vaft.js"

MARK = "// [twitch-ad-bypass]"
# (line in vaft.user.js, line inserted before it). Each anchor must appear
# exactly once.
PATCHES = [
    # race.js's worker functions go into the worker vaft builds.
    (
        "                    ${createStreamInfo.toString()}\n",
        "                    ${typeof window.twitchAdBypassWorker === 'string' ? window.twitchAdBypassWorker : ''}\n",
    ),
    # Every playlist poll: keeps the full-quality standby warm.
    (
        "        const haveAdTags = hasAdTags(textStr) || SimulatedAdsDepth > 0;\n",
        "        if (typeof twitchAdBypassRaceWatch === 'function') { try { twitchAdBypassRaceWatch(streamInfo, url, realFetch); } catch {} }" + MARK + "\n",
    ),
    # Before the search for an ad-free copy: try 360p first, refresh the standby.
    (
        "            for (let playerTypeIndex = startIndex; !backupM3u8 && playerTypeIndex < playerTypesToTry.length; playerTypeIndex++) {\n",
        "            if (typeof twitchAdBypassRaceOrder === 'function') { try { twitchAdBypassRaceOrder(playerTypesToTry, startIndex, streamInfo, realFetch); } catch {} }" + MARK + "\n",
    ),
    # After it: the full-quality standby, once it is clean and caught up.
    (
        "            if (backupM3u8 && streamInfo.IsShowingAd) {\n",
        "            if (typeof twitchAdBypassRacePick === 'function') { try { const raced = await twitchAdBypassRacePick(streamInfo, currentResolution, backupM3u8); if (raced) { backupPlayerType = raced.type; backupM3u8 = raced.m3u8; } } catch {} }" + MARK + "\n",
    ),
    # End of a break that needed no stripping: no player reload when it ended
    # on the full-quality standby.
    (
        "                    if (streamInfo.LastCommittedBackupPlayerType) {\n",
        "                    if (typeof twitchAdBypassRaceEnd === 'function') { try { twitchAdBypassRaceEnd(streamInfo); } catch {} }" + MARK + "\n",
    ),
]
# (line in vaft.user.js, line that replaces it). Each must appear exactly once.
REPLACEMENTS = [
    # Every playlist on its way to the player: renumbered as the stream
    # numbers its segments, whichever copy it came from.
    (
        "                                resolve(new Response(await processM3U8(url, await response.text(), realFetch)));\n",
        "                                resolve(new Response((typeof twitchAdBypassRenumber === 'function' ? twitchAdBypassRenumber : (t) => t)(await processM3U8(url, await response.text(), realFetch))));" + MARK + "\n",
    ),
]


def patch(source: str) -> str:
    for anchor, new in PATCHES + REPLACEMENTS:
        count = source.count(anchor)
        if count != 1:
            sys.exit(f"vaft.js not updated: expected one '{anchor.strip()[:70]}', found {count}. "
                     "The fork has changed there; the hooks in update_engine.py need moving.")
    for anchor, insert in PATCHES:
        source = source.replace(anchor, insert + anchor)
    for old, new in REPLACEMENTS:
        source = source.replace(old, new)
    return source


def fetch(url: str) -> str:
    request = urllib.request.Request(url, headers={"User-Agent": "twitch-ad-bypass"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return response.read().decode("utf-8")


def main() -> None:
    ref = sys.argv[1] if len(sys.argv) > 1 else "master"
    sha = json.loads(fetch(f"https://api.github.com/repos/{REPO}/commits/{ref}"))["sha"]
    source = fetch(f"https://raw.githubusercontent.com/{REPO}/{sha}/vaft/vaft.user.js")

    header = re.match(r"\s*// ==UserScript==.*?// ==/UserScript==\r?\n", source, re.S)
    if not header:
        sys.exit("vaft.user.js no longer starts with a userscript header; check the fork by hand.")
    version = re.search(r"@version\s+(\S+)", header.group(0)).group(1)

    banner = (
        f"// TwitchAdSolutions vaft v{version}\n"
        f"// https://github.com/{REPO}/blob/{sha}/vaft/vaft.user.js\n"
        "// MIT licensed, see LICENSE-vaft. Written by update_engine.py, which adds the lines\n"
        f"// marked {MARK} (and the twitchAdBypassWorker line); edits here are overwritten.\n"
    )
    ENGINE.write_text(banner + patch(source[header.end():]), encoding="utf-8", newline="\n")
    print(f"vaft.js is now v{version} ({sha[:7]})")


if __name__ == "__main__":
    main()
