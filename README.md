# alock: Ad Fast-Forward for JioHotstar

A Chrome extension that fast-forwards JioHotstar video ads instead of blocking them.
The ad still loads, plays and fires its tracking. It's just over sooner, and your show
stays at normal speed.

Free and open source (MIT). It makes no network requests of its own.

## Install

From the Chrome Web Store:
https://chromewebstore.google.com/detail/ibdejgoficgojmkkppnngkodndankolb

Or from source:

1. `chrome://extensions` → turn on **Developer mode**
2. **Load unpacked** → pick the `extension/` folder
3. If you use an ad blocker, turn it off for hotstar.com. alock needs the ad to actually play.

## Limits

- JioHotstar (hotstar.com) only.
- Desktop Chrome only. No phones, no TV apps.
- Ads still play, for less time.
- JioHotstar changes its player now and then. When that happens alock can stop working.
- No promises about how JioHotstar treats it. The notes below are what I measured, not a
  guarantee.

## How it works

1. Never block, delay or rewrite any request.
2. Find the ad: a short, visible `<video>` while the ad overlay text is showing inside the
   player. Nothing longer than 180s is ever sped up, and without the ad text nothing
   starts.
3. Speed up only that `<video>`. "Natural" style ramps from 1x over about a second, wobbles
   a few percent at the top and eases off at the end of the break. "Max" goes straight to
   the top speed.
4. Don't mute. Chrome silences audio above 4x on its own.
5. Hand everything back at 1x. This is the part with the most code, see below.

### Getting back to 1x

A video that keeps playing fast after the ad is the worst thing alock can do, so the
rule is enforced from several independent directions:

- **Signed rates.** Every rate alock sets ends in a digit no speed menu offers (never a
  multiple of 0.05). A rate found anywhere on the page can then be recognised as
  alock's, however it got there and however much later.
- **Guard.** Every video on the page that is not the current ad is checked on a timer and
  on its own media events (`playing`, `ratechange`, `timeupdate`, ...). If one is running
  at a signed rate, or above 4x, it's put back to the speed it had. This covers a player
  that copies the ad's speed onto the show, or puts it back minutes later.
- **Lease.** The ad has to be re-confirmed every few hundred milliseconds. If the ad UI
  is gone, the element is released. After an extension update the old script stops
  speeding things up but keeps guarding the tab.
- **Not an ad anymore.** If the element's duration becomes long or live, or its source is
  torn down, it's released immediately.
- **New media.** A new duration or a jump in the playhead means something else is in the
  element now. It goes back to 1x and has to stay confirmed as an ad through a short hold
  before it's sped up again.
- **Events as a clock.** Timers are throttled in background tabs. Media events are not,
  so they drive the checks too.
- A speed you picked for the show is left alone, as long as it's a normal menu value
  (a multiple of 0.05, up to 4x).

`tests/content_test.ts` runs the real content script against a fake player and clock and
covers each of these.

## What the JioHotstar client reports about ads

Measured on web player 4.419, November 2026. This is why alock fast-forwards instead of
blocking.

| Channel | What it carries | Speed visible? |
|---|---|---|
| `bifrost-api …/track/shifu_{inventory,impression,quartile,quartile_q100}` | ad/break IDs, `ad_duration`, `event_type`, `client_timestamp` | Yes, through timestamp spacing |
| `bifrost-api /v2/heartbeat` (protobuf `client.heartbeat.HeartbeatProperties`) | QoS `ADS_START`/`ADS_END` with wall-clock ts, PLAY/PAUSE/SEEK, played duration | Yes, through break wall time. No rate field |
| Content segment URLs (`hses*-vod-cf`) | CMCD incl. `pr` (playback rate, only when ≠ 1) | Only if you touch the content video |
| Ad segment URLs (`hesads.akamaized.net`) | no CMCD | No |
| Client ad-block check | bait divs `#AdHeader,#AdContainer,…` hidden? | Not triggered (alock hides nothing) |
| Tracker event set | start, quartiles, complete, pause, resume, skip, progress | No mute or rate events |

`NM-1001_<status>` is the client printing the HTTP status of the playback API, so
`NM-1001_429` is a server-side refusal. A blocker that strips the ad config means the
player never requests ads, and the server sees scheduled breaks with zero ad events.

| | 20s ad: `ADS_START→END` | Q25→Q100 spacing |
|---|---|---|
| Normal 1x | ~10.5s per 10s ad | ~2.4s even |
| Flat 16x | ~1.6s | 265ms, perfectly even |
| alock "Natural" | ~1.85s | +1118 / +266 / +265 / +197ms, uneven |

The playback rate itself is never reported. What's left is timing: how long a break took
in wall time compared with `ad_duration`. alock doesn't falsify timestamps, so that stays
visible. Lower speeds make it smaller.

## Files

- `extension/manifest.json`: MV3. Permissions: `storage` and the hotstar.com host. That's all.
- `extension/sites.js`: site rules as plain data (selectors, regexes, numbers)
- `extension/content.js`: ad detection, speed profile, and the return to 1x
- `extension/popup.html|js`: on/off, top speed (2x to 16x), Natural/Max, badge, time saved
- `web/`: the website, one static page plus a privacy page
- `store/`: Chrome Web Store listing text and images
- `scripts/build-store.sh`: builds the store zip into `dist/`

## Tests

```sh
deno test --allow-read tests/
```

## Other sites

alock works on JioHotstar only. If you want it somewhere else, use the request form at
https://alock.abhigyan.tech/#request. Requests are read. Whether one gets built is up to
me, and there's no timeline.

Pull requests are welcome too. A site whose ads behave like JioHotstar's (a short `<video>`
plus overlay text) may only need a new rule in `extension/sites.js` and its host in
`manifest.json`.

## Not affiliated

alock is an independent project and is not affiliated with, endorsed by, or connected to
JioHotstar, JioStar or any streaming service.
