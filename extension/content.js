// alock content script: fast-forwards video ad breaks. Site-specific detection
// comes from the rules in sites.js (loaded just before this file).
//
// JioHotstar findings that shaped the design:
//
// What the client reports to Hotstar about ads (reverse-engineered Nov 2026, web
// player HSPlayerV4 4.419 / ad SDK chunk 1809):
//  - shifu trackers (bifrost-api /v1/events/track/shifu_*): inventory, impression,
//    Q_25/50/75/100, fired by the ad SDK from player progress. Each carries
//    client_timestamp (wall clock). URLs are templated by the server.
//  - Player heartbeat (bifrost-api /v2/heartbeat, protobuf HeartbeatProperties):
//    QoS events ADS_START / ADS_END with wall-clock timestamps, plus PLAY/PAUSE/SEEK.
//    There is NO playback-rate field in the heartbeat.
//  - CMCD on content segment URLs includes `pr` (playback rate) when != 1. Ad
//    segments (hesads.akamaized.net) carry no CMCD.
//  - Client "ad blocker" check is only a bait-element test (#AdHeader etc. hidden?).
//  - NM-1001_429 is the playback API returning HTTP 429: the server decides, from
//    the telemetry above. uBO's Hotstar rule prunes the ad config so no ad
//    telemetry is sent at all, which is the obvious thing for a server to flag.
//
// So alock's rules:
//  1. Never block or alter any request. Every tracker fires as normal.
//  2. Only speed up the ad <video>. Never touch the content video (CMCD `pr`).
//  3. Don't mute. Muting isn't needed (Chrome silences audio above 4x on its own,
//     without firing volumechange) and the ad SDK can observe volume.
//  4. Speed is the one thing that remains visible (tracker/heartbeat timing),
//     so the profile mimics a person holding a speed-up key: ramp from 1x,
//     wobble around the target, ease off at the end of the break. No perfectly
//     constant ratio.
(() => {
  'use strict';
  if (window.__alock) return;
  window.__alock = true;

  const site = ALOCK_SITES.find((s) => s.hosts.includes(location.hostname));
  if (!site) return;

  const DEFAULTS = { enabled: true, speed: 16, mode: 'natural', showBadge: true };
  const DETECT_MS = 150;
  const CHROME_MAX_RATE = 16;
  const USER_MAX_RATE = 4;     // nobody watches a show above this (Chrome mutes it)
  const BREAK_GAP_MS = 4000;   // ad absent this long = the break is over
  const RELEASE_MS = 300;      // ad not confirmed for this long = hand the video back at 1x
  const YOUNG_MS = 600;        // and for this long after the hold, one missed confirmation releases it
  const HOLD_MS = 400;         // new media sits at 1x this long before any speed-up

  const re = (src) => { try { return src ? new RegExp(src, 'i') : null; } catch (_) { return null; } };
  const MAX_AD_SECONDS = Number(site.maxAdSeconds) || 180; // never touch anything longer
  const AD_LEAF = re(site.adText);
  const STRONG = re(site.strongAdText);
  const POD_COUNTER = re(site.podCounter);

  // When the extension is reloaded or auto-updated, this script keeps running in
  // open tabs but every chrome.* call throws "Extension context invalidated".
  // alive() detects that so the orphan can hand the video back and stop.
  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch (_) { return false; } };

  let cfg = { ...DEFAULTS };
  chrome.storage.sync.get(DEFAULTS, (c) => { cfg = { ...DEFAULTS, ...c }; });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const [k, { newValue }] of Object.entries(changes)) cfg[k] = newValue;
    if (!cfg.enabled) { endBreak(); brk = null; }
  });

  // ---------- detection ----------

  // Where the badge goes. (Detection is stricter about this, see findAd.)
  const playerRoot = () =>
    (site.playerRoot && document.querySelector(site.playerRoot)) || document.body;

  const isVisible = (v) => v.offsetWidth > 0 && v.offsetHeight > 0;
  const isShort = (v) => Number.isFinite(v.duration) && v.duration > 0 &&
    v.duration <= MAX_AD_SECONDS;
  const isLong = (v) => v.duration > MAX_AD_SECONDS; // includes live (Infinity)

  // Scan the overlay once per tick: is an ad UI present, and which pod slot is this?
  function readOverlay(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let hits = 0, strong = false, pod = null;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n.nodeValue.trim();
      if (!t || t.length > 32) continue;
      const el = n.parentElement;
      if (!el || el.offsetWidth === 0) continue;
      if (STRONG && STRONG.test(t)) strong = true;
      if (AD_LEAF && AD_LEAF.test(t)) hits++;
      const m = POD_COUNTER && t.match(POD_COUNTER);
      if (m) { pod = { i: +m[1], n: +m[2] }; hits++; }
    }
    return { isAd: strong || hits >= (site.adHits || 2), pod };
  }

  // Returns { video, pod } for the ad currently playing, or null.
  //
  // An ad can only START on the ad UI's say-so. The "long video parked while a
  // short one plays" signal is weaker (a paused show next to a trailer looks the
  // same), so it may only keep an ad going that the ad UI already confirmed, for
  // when the controls and their text auto-hide mid-ad.
  function findAd() {
    // No player container: we don't know where we are. Do nothing rather than
    // read ad-like words off the whole page.
    const root = site.playerRoot ? document.querySelector(site.playerRoot) : document.body;
    if (!root) return null;
    const videos = [...document.querySelectorAll('video')];
    const candidates = videos.filter((v) => isVisible(v) && isShort(v) && !v.paused);
    if (!candidates.length) return null;
    const overlay = readOverlay(root);
    if (overlay.isAd) {
      const video = candidates.sort((a, b) =>
        b.offsetWidth * b.offsetHeight - a.offsetWidth * a.offsetHeight)[0];
      return { video, pod: overlay.pod, ui: true };
    }
    const longParked = site.requireParked !== false &&
      videos.some((v) => isLong(v) && (v.paused || !isVisible(v)));
    // ...and only for the media the ad UI confirmed, not something loaded since.
    if (longParked && active && active.uiAt >= active.mediaAt + HOLD_MS && candidates.includes(active.video)) {
      return { video: active.video, pod: active.pod };
    }
    return null;
  }

  // ---------- speed profile ----------
  //
  // Per creative: ramp 1x -> target over ~rampMs (jittered), then hold with a small
  // random walk. On the last creative of the pod, ease down over the final stretch.

  const rand = (a, b) => a + Math.random() * (b - a);
  const clampRate = (r) => Math.max(1, Math.min(CHROME_MAX_RATE, r));

  function newProfile() {
    const target = clampRate(cfg.speed);
    const natural = cfg.mode !== 'max';
    return {
      target,
      natural,
      rampMs: natural ? rand(700, 1300) : rand(150, 300),
      // Every new piece of media starts with a short hold at 1x. The ad has to
      // stay confirmed through it before any speed is applied.
      started: performance.now() + HOLD_MS,
      wobble: 0,
    };
  }

  function rateFor(p, v, isLastInPod) {
    const elapsed = performance.now() - p.started;
    if (elapsed < 0) return 1;
    let r;
    if (elapsed < p.rampMs) {
      // ease-in: slow start like a key-repeat accelerating
      const x = elapsed / p.rampMs;
      r = 1 + (p.target - 1) * (x * x * (3 - 2 * x));
    } else {
      r = p.target;
    }
    if (p.natural) {
      // bounded random walk, a few percent of target
      p.wobble = Math.max(-0.06, Math.min(0.03, p.wobble + rand(-0.015, 0.015)));
      r *= 1 + p.wobble;
      // ease off at the end of the break (last ~12% of the final creative)
      if (isLastInPod) {
        const left = (v.duration - v.currentTime) / v.duration;
        if (left < 0.12) r = 1 + (r - 1) * Math.max(0.15, left / 0.12);
      }
    }
    return clampRate(r);
  }

  // ---------- state ----------

  let active = null;      // the ad being sped up: { video, profile, duration, lastT, lastWall, confirmedAt, pod }
  let brk = null;         // the current ad break: { lastSeen }
  let pendingSaved = 0;   // seconds saved, not yet flushed
  let badge = null;
  let timer = null;
  let lastTick = 0;
  let stopped = false;

  // ---------- getting back to 1x ----------
  //
  // The one thing alock must never do is leave the show playing fast. The player
  // doesn't make that easy: it can reuse the ad's <video> for the show, keep the
  // show in a second <video>, remember a speed it saw during the ad and put it
  // back later, and it does all of this in background tabs where timers barely
  // run. So the rule is enforced from several directions that don't depend on
  // each other:
  //
  //  1. Signed rates. Every rate alock sets ends in a digit no speed menu offers
  //     (never a multiple of 0.05). A rate found anywhere on the page can then be
  //     recognised as alock's, however it got there and however much later. A
  //     speed picked from a menu never matches.
  //  2. Guard. Any <video> that is not the current ad and runs at a signed rate, or
  //     above 4x, is put back to where it was. This runs on every tick and on the
  //     video's own media events, for as long as the page lives. It does not care
  //     which element it is or whether alock ever set a rate on it.
  //  3. Lease. Speeding continues only while the ad keeps being confirmed. Not
  //     confirmed for RELEASE_MS: released at 1x.
  //  4. Not an ad anymore. Long or live duration, torn-down source, removed
  //     element: released at once.
  //  5. New media. A new duration or a jump in the playhead means something else
  //     is in the element now. It goes back to 1x and has to stay confirmed as an
  //     ad through a short hold before it's sped up again.
  //  6. Events as a clock. Timers are throttled in hidden tabs (1s, later 1min).
  //     Media events are not, so they drive the checks as well.

    const calm = new WeakMap();        // video -> last rate seen on it that wasn't ours

  // Nudge a rate so it can't be mistaken for one a person picked.
  function sign(r) {
    let c = Math.round(clampRate(r) * 100);
    if (c <= 100) return 1;
    if (c % 5 === 0) c += c >= CHROME_MAX_RATE * 100 ? -1 : 1;
    return c / 100;
  }

  // Above 1x and either over 4x or off the 0.05 grid: that's one of ours. This
  // needs no memory, so it also holds after a reload or in another tab.
  function isOurs(rate) {
    if (!(rate > 1)) return false;
    return rate > USER_MAX_RATE || Math.round(rate * 100) % 5 !== 0;
  }

  function setRate(v, r) {
    r = sign(r);
    if (Math.abs(v.playbackRate - r) < 0.005) return;
    // "Hold at 1x" means take our speed off, not overwrite a speed that isn't ours.
    if (r === 1) { if (!isOurs(v.playbackRate)) return; r = calm.get(v) || 1; }
    v.playbackRate = r;
  }

  function putBack(v, to, why) {
    try { v.playbackRate = to; } catch (_) { return; /* torn down */ }
    console.debug('[alock] back to', to, '(' + why + ')');
  }

  // Note the speed a video runs at when it isn't ours, so that's what it goes back to.
  function remember(v) {
    const r = v.playbackRate;
    if (r > 0 && r <= USER_MAX_RATE && !isOurs(r)) calm.set(v, r);
  }

  // Layer 2. Returns true if it had to fix something.
  function guard(v, why) {
    if (active && v === active.video) return false;
    if (!isOurs(v.playbackRate)) { remember(v); return false; }
    putBack(v, calm.get(v) || 1, why);
    return true;
  }

  function guardAll(why) {
    for (const v of document.querySelectorAll('video')) guard(v, why);
  }

  function attach(video) {
    if (active && active.video === video) return;
    detach('switch');
    remember(video);
    const now = performance.now();
    active = {
      video, profile: newProfile(), duration: video.duration,
      lastT: video.currentTime, lastWall: now, confirmedAt: now, pod: null,
      mediaAt: now,   // when the media now in the element was first seen
      uiAt: 0,        // when the ad UI last confirmed it
    };
  }

  function detach(why = 'detach') {
    if (!active) return;
    const { video } = active;
    active = null;
    if (isOurs(video.playbackRate)) putBack(video, calm.get(video) || 1, why);
  }

  function step() {
    if (!active) return;
    const v = active.video;
    // Layer 4.
    if (!v.isConnected || !isShort(v)) { detach('not an ad anymore'); return; }

    // Layer 3. If the detection timer is running late, confirm right here.
    let now = performance.now();
    if (now - lastTick > DETECT_MS * 1.5) tick();
    if (!active || active.video !== v) return;
    now = performance.now();
    if (now - active.confirmedAt > RELEASE_MS) { detach('ad not confirmed'); return; }

    // Layer 5. New creative, seek, or a different source in the same element.
    const dt = v.currentTime - active.lastT;
    const wall = (now - active.lastWall) / 1000;
    const jumped = dt < -0.5 || dt > wall * CHROME_MAX_RATE * 1.25 + 1;
    // (MSE appends can nudge the duration by a few hundredths; that's the same media.)
    if (Math.abs(v.duration - active.duration) > 0.5 || jumped) {
      active.duration = v.duration;
      active.profile = newProfile();
      active.mediaAt = now;
    } else {
      active.duration = v.duration;
      if (dt > 0) pendingSaved += dt * (1 - 1 / Math.max(1, v.playbackRate));
    }
    active.lastT = v.currentTime;
    active.lastWall = now;

    const pod = active.pod;
    const isLast = !pod || pod.i >= pod.n;
    setRate(v, rateFor(active.profile, v, isLast));
  }

  // Jittered step loop while an ad is active (a person's key-repeat isn't a metronome).
  function scheduleSteps() {
    if (timer) return;
    const loop = () => {
      if (!active || stopped) { timer = null; return; }
      // If a step ever throws, don't leave the video fast with nothing watching it.
      try { step(); } catch (e) { detach('step failed'); console.debug('[alock]', e); }
      timer = active ? setTimeout(loop, rand(45, 110)) : null;
    };
    timer = setTimeout(loop, 0);
  }

  function endBreak() {
    detach('break over');
    hideBadge();
    flushStats(true);
  }

  function flushStats(breakEnded) {
    if (pendingSaved < 0.5) return;
    const add = pendingSaved;
    pendingSaved = 0;
    if (!alive()) return;
    try {
      chrome.storage.local.get({ secondsSaved: 0, breaks: 0 }, (s) => {
        if (chrome.runtime.lastError || !s) return;
        chrome.storage.local.set({
          secondsSaved: s.secondsSaved + add,
          breaks: s.breaks + (breakEnded ? 1 : 0),
        });
      });
    } catch (_) { /* extension reloaded mid-call */ }
  }

  // ---------- badge ----------

  function showBadge() {
    if (!cfg.showBadge) return hideBadge();
    const host = document.fullscreenElement || playerRoot();
    if (!badge) {
      badge = document.createElement('div');
      badge.setAttribute('data-alock', '');
      Object.assign(badge.style, {
        position: host === document.body ? 'fixed' : 'absolute',
        top: '16px', right: '16px', zIndex: 2147483647,
        padding: '6px 12px', borderRadius: '999px',
        background: 'rgba(15,16,20,.82)', color: '#fff',
        font: '600 13px/1.2 system-ui, -apple-system, sans-serif',
        letterSpacing: '.01em', pointerEvents: 'none',
      });
    }
    const r = active ? active.video.playbackRate : cfg.speed;
    badge.textContent = `⏩ Fast-forwarding ad · ${r.toFixed(1)}×`;
    if (badge.parentElement !== host) host.appendChild(badge);
  }

  function hideBadge() {
    if (badge) { badge.remove(); badge = null; }
  }

  // ---------- main loop ----------
  //
  // A break starts at the first detected ad and ends once no ad has been seen for
  // BREAK_GAP_MS (creatives in a pod are separated by short gaps).

  function tick() {
    lastTick = performance.now();
    if (!stopped && !alive()) shutdown();
    guardAll('guard');
    if (stopped) return;
    if (!cfg.enabled) return;
    const now = lastTick;
    const ad = findAd();
    if (ad) {
      if (!brk) brk = { lastSeen: now };
      brk.lastSeen = now;
      attach(ad.video);
      active.pod = ad.pod;
      active.confirmedAt = now;
      if (ad.ui) active.uiAt = now;
      scheduleSteps();
      showBadge();
    } else if (brk && now - brk.lastSeen > BREAK_GAP_MS) {
      endBreak();
      brk = null;
    } else if (brk) {
      // Gap between creatives, or the break just ended. Don't keep speeding
      // whatever is in the element: release it to 1x right away. The next
      // creative (if any) re-attaches and ramps up from 1x again.
      // Media that only just arrived gets no grace at all: its "ad" evidence may
      // be left over from whatever played before it.
      if (active && (now - brk.lastSeen > RELEASE_MS ||
          now - active.profile.started < YOUNG_MS)) detach('ad UI gone');
      hideBadge();
    }
  }

  // Layer 6. Media events don't bubble, but they can be captured at the document.
  const MEDIA_EVENTS = ['ratechange', 'playing', 'loadedmetadata', 'durationchange',
    'emptied', 'loadstart', 'seeked', 'ended', 'timeupdate'];

  function onMedia(e) {
    const v = e.target;
    if (!v || v.nodeName !== 'VIDEO') return;
    if (!stopped && !alive()) shutdown();
    if (stopped) { guard(v, e.type); return; }
    if (active && v === active.video) {
      if (e.type === 'ratechange') remember(v);
      if (e.type === 'ended') detach('ended');          // next creative re-attaches & ramps
      else if (e.type !== 'ratechange') step();         // releases if it's no longer the ad
      // The player reset the rate (new creative): pick it up now, but never more
      // often than the step loop would, so a player that insists can't start a fight.
      else if (v.playbackRate === 1 && performance.now() - active.lastWall > 40) step();
    } else {
      guard(v, e.type);
    }
    if (performance.now() - lastTick > DETECT_MS * 1.5) tick();
  }

  // Orphaned by an extension reload/update: restore 1x everywhere and stop
  // speeding anything. The guard stays on (it needs no chrome.* calls), because
  // Chrome doesn't inject the new version into tabs that are already open.
  function shutdown() {
    if (stopped) return;
    stopped = true;
    detach('extension reloaded');
    guardAll('extension reloaded');
    hideBadge();
    brk = null;
  }

  for (const t of MEDIA_EVENTS) document.addEventListener(t, onMedia, true);
  setInterval(tick, DETECT_MS);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && !stopped) flushStats(false);
    tick();
  });
})();
