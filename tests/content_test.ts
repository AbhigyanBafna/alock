// Simulation tests for extension/content.js: runs the real script against a fake
// DOM / player / chrome API with a controllable clock.
//   deno test --allow-read tests/
import { assert, assertEquals } from 'jsr:@std/assert@1.0.13';

const SRC = await Deno.readTextFile(new URL('../extension/content.js', import.meta.url));
const SITES_SRC = await Deno.readTextFile(new URL('../extension/sites.js', import.meta.url));

// Rules the simulated player is built around (simpler than the real site's).
const TEST_SITE = {
  id: 'test', name: 'Test', hosts: ['www.hotstar.com'],
  adText: '^Ad$', strongAdText: '^Ad \\d', podCounter: '(\\d+) of (\\d+)',
  adHits: 1, requireParked: false, maxAdSeconds: 180,
};

type Listener = (e: { type: string; target: unknown }) => void;
// document-level capture listeners, shared with FakeVideo.dispatchEvent
let docListeners: Map<string, Set<Listener>> = new Map();

class FakeVideo extends EventTarget {
  nodeName = 'VIDEO';
  rates: number[] = [];   // every rate ever applied to this element
  duration = NaN;
  currentTime = 0;
  paused = false;
  offsetWidth = 1280;
  offsetHeight = 720;
  isConnected = true;
  #rate = 1;
  get playbackRate() { return this.#rate; }
  set playbackRate(r: number) {
    if (r === this.#rate) return;
    this.#rate = r;
    this.rates.push(r);
    this.dispatchEvent(new Event('ratechange'));
  }
  // media events don't bubble, but capture listeners on the document see them
  override dispatchEvent(e: Event): boolean {
    if (this.isConnected) {
      for (const fn of [...(docListeners.get(e.type) ?? [])]) fn({ type: e.type, target: this });
    }
    return super.dispatchEvent(e);
  }
  // silent change (e.g. MSE appending content segments: no media events)
  setDurationSilently(d: number) { this.duration = d; }
  setDuration(d: number) { this.duration = d; this.dispatchEvent(new Event('durationchange')); }
}

function harness(opts: { site?: unknown; root?: boolean } = {}) {
  let hasRoot = opts.root !== false;
  const rootEl = { appendChild() {} };
  let now = 0;
  type T = { at: number; fn: () => void; every?: number; id: number };
  let timers: T[] = [];
  let nextId = 1;
  const videos: FakeVideo[] = [];
  let overlay: string[] = [];
  const listeners: Map<string, Set<Listener>> = new Map();
  docListeners = listeners;
  const stored: Record<string, unknown> = {};
  let onChanged: (changes: Record<string, { newValue: unknown }>, area: string) => void = () => {};

  const add = (fn: () => void, ms: number, every?: number) => {
    const id = nextId++;
    timers.push({ at: now + Math.max(0, ms || 0), fn, every, id });
    return id;
  };
  const env = {
    window: {} as Record<string, unknown>,
    performance: { now: () => now },
    setTimeout: (fn: () => void, ms: number) => add(fn, ms),
    setInterval: (fn: () => void, ms: number) => add(fn, ms, ms),
    clearTimeout: (id: number) => { timers = timers.filter((t) => t.id !== id); },
    clearInterval: (id: number) => { timers = timers.filter((t) => t.id !== id); },
    ALOCK_SITES: [opts.site ?? TEST_SITE],
    NodeFilter: { SHOW_TEXT: 4 },
    location: { href: 'https://www.hotstar.com/in/shows/x', hostname: 'www.hotstar.com' },
    console: { debug: () => {}, log: console.log, warn: console.warn },
    document: {
      hidden: false,
      fullscreenElement: null,
      body: { appendChild() {} },
      querySelector: (sel: string) => (sel.includes('player') && hasRoot ? rootEl : null),
      querySelectorAll: (sel: string) => (sel === 'video' ? videos.filter((v) => v.isConnected) : []),
      addEventListener: (type: string, fn: Listener) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: Listener) => { listeners.get(type)?.delete(fn); },
      createElement: () => ({ style: {}, setAttribute() {}, remove() {}, parentElement: null, textContent: '' }),
      createTreeWalker: () => {
        const nodes = overlay.map((t) => ({ nodeValue: t, parentElement: { offsetWidth: 10 } }));
        let i = 0;
        return { nextNode: () => nodes[i++] ?? null };
      },
    },
    chrome: {
      runtime: {
        id: 'alock' as string | undefined,
        lastError: undefined,
      },
      storage: {
        sync: { get: (d: unknown, cb: (c: unknown) => void) => cb(d) },
        local: {
          get: (d: Record<string, unknown>, cb: (c: unknown) => void) => cb({ ...d, ...stored }),
          set: (o: Record<string, unknown>) => { Object.assign(stored, o); },
        },
        onChanged: { addListener: (fn: typeof onChanged) => { onChanged = fn; } },
      },
    },
  };

  const names = Object.keys(env);
  new Function(...names, SRC)(...names.map((k) => (env as Record<string, unknown>)[k]));

  function advance(ms: number) {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const t = timers[0];
      if (!t || t.at > end) break;
      now = t.at;
      if (t.every) t.at += t.every; else timers.shift();
      // playing videos advance with the clock
      t.fn();
    }
    for (const v of videos) {
      if (!v.paused && Number.isFinite(v.duration)) {
        v.currentTime = Math.min(v.duration, v.currentTime + ((end - now) / 1000) * v.playbackRate);
      }
    }
    now = end;
  }
  // advance in small slices so currentTime progresses roughly with rate
  function run(ms: number, slice = 20) { for (let t = 0; t < ms; t += slice) advance(slice); }

  return {
    videos, run, advance,
    // extension reloaded/updated: chrome.* now throws, runtime.id is gone
    invalidate: () => {
      env.chrome.runtime.id = undefined;
      env.chrome.storage.local.get = () => { throw new Error('Extension context invalidated.'); };
    },
    // time passes but no timer fires (hidden tab: timers throttled to 1/min)
    freeze: (ms: number) => { now += ms; for (const t of timers) t.at += ms; },
    setConfig: (c: Record<string, unknown>) =>
      onChanged(Object.fromEntries(Object.entries(c).map(([k, v]) => [k, { newValue: v }])), 'sync'),
    stored,
    setRoot: (b: boolean) => { hasRoot = b; },
    setOverlay: (o: string[]) => { overlay = o; },
    addVideo: (d: number) => { const v = new FakeVideo(); v.duration = d; videos.push(v); return v; },
  };
}

function startAd(h: ReturnType<typeof harness>, v: FakeVideo) {
  h.setOverlay(['Ad 1 of 1']);
  h.run(3000);
  assert(v.playbackRate > 8, `ad should be fast, got ${v.playbackRate}`);
}

Deno.test('root cause: same element reused for long content -> back to 1x immediately', () => {
  const h = harness();
  const v = h.addVideo(120);
  startAd(h, v);
  // break ends: player keeps the element, loads the episode, ad UI disappears
  h.setOverlay([]);
  v.setDuration(2700);
  assertEquals(v.playbackRate, 1);
  h.run(6000);
  assertEquals(v.playbackRate, 1);
});

Deno.test('content loaded with no media events (silent MSE switch) -> 1x within a step', () => {
  const h = harness();
  const v = h.addVideo(120);
  startAd(h, v);
  h.setOverlay([]);
  v.setDurationSilently(2700);
  h.run(200);
  assertEquals(v.playbackRate, 1);
});

Deno.test('ad UI gone but element still looks short -> released within ~0.5s, not 4s', () => {
  const h = harness();
  const v = h.addVideo(120);
  startAd(h, v);
  h.setOverlay([]);
  h.run(700);
  assertEquals(v.playbackRate, 1);
});

Deno.test('live content (duration Infinity) in the same element -> 1x', () => {
  const h = harness();
  const v = h.addVideo(120);
  startAd(h, v);
  h.setOverlay([]);
  v.setDuration(Infinity);
  assertEquals(v.playbackRate, 1);
});

Deno.test('no time passes at all: the media event alone restores 1x', () => {
  const h = harness();
  const v = h.addVideo(120);
  startAd(h, v);
  v.setDuration(2700); // no clock advance at all
  assertEquals(v.playbackRate, 1);
});

Deno.test('player re-applies our speed to the content -> watchdog resets it', () => {
  const h = harness();
  const v = h.addVideo(120);
  startAd(h, v);
  const leaked = v.playbackRate;
  h.setOverlay([]);
  v.setDuration(2700);
  h.run(1000);
  v.playbackRate = leaked; // player restores its remembered rate
  h.run(300);
  assertEquals(v.playbackRate, 1);
});

Deno.test("user's own content speed is left alone", () => {
  const h = harness();
  const v = h.addVideo(120);
  startAd(h, v);
  h.setOverlay([]);
  v.setDuration(2700);
  h.run(1000);
  v.playbackRate = 1.5;
  h.run(3000);
  assertEquals(v.playbackRate, 1.5);
});

Deno.test('separate ad + content elements: content never touched, ad element reset', () => {
  const h = harness();
  const content = h.addVideo(2700);
  content.paused = true;
  content.offsetWidth = 0; content.offsetHeight = 0; // parked behind the ad
  const ad = h.addVideo(120);
  startAd(h, ad);
  assertEquals(content.playbackRate, 1);
  // break ends: ad element hidden, content shown
  h.setOverlay([]);
  ad.offsetWidth = 0; ad.offsetHeight = 0;
  content.offsetWidth = 1280; content.offsetHeight = 720; content.paused = false;
  h.run(1000);
  assertEquals(content.playbackRate, 1);
  assertEquals(ad.playbackRate, 1);
});

Deno.test('multi-creative pod: speeds back up for the next creative', () => {
  const h = harness();
  const v = h.addVideo(120);
  h.setOverlay(['Ad 1 of 2']);
  h.run(3000);
  assert(v.playbackRate > 8);
  // creative ends; short gap; next creative loads in same element
  v.dispatchEvent(new Event('ended'));
  h.setOverlay([]);
  h.run(800);
  assertEquals(v.playbackRate, 1);
  v.currentTime = 0;
  v.setDuration(100);
  h.setOverlay(['Ad 2 of 2']);
  h.run(3000);
  assert(v.playbackRate > 8, `second creative should be fast, got ${v.playbackRate}`);
});

Deno.test('extension reloaded mid-ad: orphaned script restores 1x and stops, no throw', () => {
  const h = harness();
  const v = h.addVideo(120);
  startAd(h, v);
  h.invalidate();
  h.run(500);
  assertEquals(v.playbackRate, 1);
  // stays quiet afterwards even if ads keep showing
  h.run(3000);
  assertEquals(v.playbackRate, 1);
});

// ---------- the show must never be left fast ----------

// two <video> elements: the show (long, parked during ads) and the ad
function twoElements(h: ReturnType<typeof harness>) {
  const content = h.addVideo(2700);
  content.paused = true;
  content.offsetWidth = 0; content.offsetHeight = 0;
  const ad = h.addVideo(120);
  return { content, ad };
}
function resume(h: ReturnType<typeof harness>, content: FakeVideo, ad: FakeVideo) {
  h.setOverlay([]);
  ad.offsetWidth = 0; ad.offsetHeight = 0; ad.paused = true;
  content.offsetWidth = 1280; content.offsetHeight = 720; content.paused = false;
}

Deno.test('player copies the ad speed onto the show (an element alock never touched) -> 1x', () => {
  const h = harness();
  const { content, ad } = twoElements(h);
  startAd(h, ad);
  const leaked = ad.playbackRate;
  resume(h, content, ad);
  content.playbackRate = leaked;
  content.dispatchEvent(new Event('playing'));
  assertEquals(content.playbackRate, 1, 'fixed on the event itself, no timer needed');
  h.run(1000);
  assertEquals(content.playbackRate, 1);
});

Deno.test('player puts back a speed from earlier in the ad (below 4x) -> 1x', () => {
  const h = harness();
  const { content, ad } = twoElements(h);
  h.setOverlay(['Ad 1 of 1']);
  h.run(3000);
  const early = ad.rates.find((r) => r > 1.3 && r < 4);
  assert(early, 'the ramp passes through low speeds');
  resume(h, content, ad);
  h.run(1000);
  content.playbackRate = early!;
  h.run(300);
  assertEquals(content.playbackRate, 1);
});

Deno.test('leaked speed shows up minutes later (seek, pause/resume) -> still fixed', () => {
  const h = harness();
  const { content, ad } = twoElements(h);
  startAd(h, ad);
  const leaked = ad.rates.at(-1)!;
  const low = ad.rates.find((r) => r > 1.3 && r < 4)!;
  resume(h, content, ad);
  h.run(5 * 60 * 1000, 100);
  content.playbackRate = leaked;
  assertEquals(content.playbackRate, 1);
  h.run(5 * 60 * 1000, 100);
  content.playbackRate = low;
  assertEquals(content.playbackRate, 1);
});

Deno.test('the show goes back to the speed the user had, not blindly to 1x', () => {
  const h = harness();
  const { content, ad } = twoElements(h);
  content.playbackRate = 1.25;
  h.run(500);
  startAd(h, ad);
  resume(h, content, ad);
  content.playbackRate = ad.rates.at(-1)!;
  h.run(300);
  assertEquals(content.playbackRate, 1.25);
});

Deno.test('speeds the user picks are never touched, before or after a break', () => {
  const h = harness();
  const { content, ad } = twoElements(h);
  startAd(h, ad);
  resume(h, content, ad);
  for (const r of [0.5, 1.25, 1.5, 1.75, 2, 2.5, 3, 4]) {
    content.playbackRate = r;
    h.run(400);
    assertEquals(content.playbackRate, r);
  }
});

Deno.test('every speed alock sets is one no speed menu offers', () => {
  for (const mode of ['natural', 'max']) {
    for (const speed of [2, 3, 8, 16]) {
      const h = harness();
      h.setConfig({ speed, mode });
      const v = h.addVideo(60);
      h.setOverlay(['Ad 1 of 1']);
      h.run(4000);
      assert(v.playbackRate > 1, `${mode} ${speed}: sped up`);
      for (const r of v.rates) {
        const c = Math.round(r * 100);
        assert(r === 1 || c % 5 !== 0, `${mode} ${speed}: set ${r}`);
        assert(r <= 16);
      }
    }
  }
});

Deno.test('hidden tab, timers frozen: media events alone release the element', () => {
  const h = harness();
  const v = h.addVideo(120);
  startAd(h, v);
  h.setOverlay([]);          // break is over, element still looks like a short video
  h.freeze(1000);            // a second passes, no timer runs
  v.dispatchEvent(new Event('timeupdate'));
  assertEquals(v.playbackRate, 1);
});

Deno.test('hidden tab, timers frozen: leaked speed on the show fixed by its own events', () => {
  const h = harness();
  const { content, ad } = twoElements(h);
  startAd(h, ad);
  const leaked = ad.playbackRate;
  resume(h, content, ad);
  h.freeze(30000);
  content.playbackRate = leaked;   // ratechange is enough
  assertEquals(content.playbackRate, 1);
});

Deno.test('short clip loads into the ad element while the ad label lingers -> stays at 1x', () => {
  const h = harness();
  const v = h.addVideo(120);
  startAd(h, v);
  // break ends, a 90s clip starts in the same element; the "Ad" label takes 200ms to go
  v.currentTime = 0;
  v.setDuration(90);
  assertEquals(v.playbackRate, 1);
  v.rates.length = 0;
  h.run(200);
  h.setOverlay([]);
  h.run(3000);
  assertEquals(v.rates.filter((r) => r !== 1), [], 'never sped up');
});

Deno.test('playhead jumps with no other sign (new source, same duration) -> back to 1x first', () => {
  const h = harness();
  const v = h.addVideo(120);
  startAd(h, v);
  v.rates.length = 0;
  v.currentTime = 0;
  h.run(200, 10);
  assertEquals(v.playbackRate, 1);
});

Deno.test('ad stops being confirmed -> released and stays released', () => {
  const h = harness();
  const v = h.addVideo(120);
  startAd(h, v);
  h.setOverlay([]);
  h.run(600);
  assertEquals(v.playbackRate, 1);
  h.run(10000);
  assertEquals(v.rates.at(-1), 1);
});

Deno.test('turned off mid-ad -> 1x', () => {
  const h = harness();
  const v = h.addVideo(120);
  startAd(h, v);
  h.setConfig({ enabled: false });
  assertEquals(v.playbackRate, 1);
  h.run(3000);
  assertEquals(v.playbackRate, 1);
});

Deno.test('ad element removed from the page mid-ad, then reused -> 1x', () => {
  const h = harness();
  const v = h.addVideo(120);
  startAd(h, v);
  v.isConnected = false;
  h.setOverlay([]);
  h.run(300);
  v.isConnected = true;
  v.setDuration(2700);
  h.run(300);
  assertEquals(v.playbackRate, 1);
});

Deno.test('time saved is counted', () => {
  const h = harness();
  const v = h.addVideo(60);
  startAd(h, v);
  h.setOverlay([]);
  h.run(6000);
  assert((h.stored.secondsSaved as number) > 5, `saved ${h.stored.secondsSaved}`);
  assertEquals(h.stored.breaks, 1);
});

Deno.test('sites.js: the rule compiles and matches what the overlay shows', () => {
  const sites = new Function(`${SITES_SRC}; return ALOCK_SITES;`)();
  assertEquals(sites.length, 1);
  const s = sites[0];
  assertEquals(s.hosts, ['www.hotstar.com']);
  assert(new RegExp(s.adText, 'i').test('Ad'));
  assert(new RegExp(s.strongAdText, 'i').test('Go Ads free'));
  assertEquals('2 of 3'.match(new RegExp(s.podCounter, 'i'))!.slice(1, 3), ['2', '3']);
  assert(!new RegExp(s.adText, 'i').test('Adventure'));
});

Deno.test('same element reused: the show gets back the speed the user had on it', () => {
  const h = harness();
  const v = h.addVideo(2700);
  v.playbackRate = 1.5;          // user watches the show at 1.5x
  h.run(1000);
  v.currentTime = 0;
  v.setDuration(30);             // ad loads into the same element, player keeps the rate
  startAd(h, v);
  h.setOverlay([]);
  v.setDuration(2700);           // show is back
  assertEquals(v.playbackRate, 1.5);
  h.run(3000);
  assertEquals(v.playbackRate, 1.5);
});

Deno.test('player that resets the ad to 1x on every rate change: no runaway loop', () => {
  const h = harness();
  const v = h.addVideo(120);
  let resets = 0;
  v.addEventListener('ratechange', () => { if (v.playbackRate !== 1 && resets++ < 100000) v.playbackRate = 1; });
  h.setOverlay(['Ad 1 of 1']);
  h.run(3000);
  assert(resets < 200, `resets: ${resets}`);
  h.setOverlay([]);
  h.run(1000);
  assertEquals(v.playbackRate, 1);
});

// ---------- with the real JioHotstar rule ----------

const REAL_SITE = new Function(`${SITES_SRC}; return ALOCK_SITES;`)()[0];
const AD_UI = ['Ad', '1 of 2', 'Go Ads free', 'Know More'];

Deno.test('real rule: a normal break is fast-forwarded and the show is untouched', () => {
  const h = harness({ site: REAL_SITE });
  const { content, ad } = twoElements(h);
  h.setOverlay(AD_UI);
  h.run(3000);
  assert(ad.playbackRate > 8, `ad should be fast, got ${ad.playbackRate}`);
  // controls auto-hide mid-ad: the text goes, the show is still parked -> keep going
  h.setOverlay([]);
  h.run(1000);
  assert(ad.playbackRate > 8, `still fast with the text hidden, got ${ad.playbackRate}`);
  resume(h, content, ad);
  h.run(1000);
  assertEquals(ad.playbackRate, 1);
  assertEquals(content.rates, []);
});

Deno.test('real rule: show paused and a short preview plays, no ad UI -> preview is not sped up', () => {
  const h = harness({ site: REAL_SITE });
  const content = h.addVideo(2700);
  content.paused = true;                 // user paused the episode
  const preview = h.addVideo(45);        // next-up preview / trailer
  h.run(5000);
  assertEquals(preview.rates, []);
});

Deno.test('real rule: player container not found -> nothing on the page is sped up', () => {
  const h = harness({ site: REAL_SITE, root: false });
  const content = h.addVideo(2700);
  content.paused = true;
  const clip = h.addVideo(45);
  h.setOverlay(['Go Ads free', 'Know More', 'Buy now']);  // upsell text somewhere on the page
  h.run(5000);
  assertEquals(clip.rates, []);
});

Deno.test('real rule: one stray "Know more" is not an ad', () => {
  const h = harness({ site: REAL_SITE });
  const v = h.addVideo(45);
  h.setOverlay(['Know More']);
  h.run(3000);
  assertEquals(v.rates, []);
});

Deno.test('real rule: ad text hidden, then a different short clip loads into the ad element -> not sped up', () => {
  const h = harness({ site: REAL_SITE });
  const content = h.addVideo(2700);
  content.paused = true;
  content.offsetWidth = 0; content.offsetHeight = 0;
  const v = h.addVideo(120);
  h.setOverlay(AD_UI);
  h.run(3000);
  assert(v.playbackRate > 8);
  h.setOverlay([]);              // controls auto-hide, ad carries on
  h.run(500);
  assert(v.playbackRate > 8);
  v.currentTime = 0;
  v.setDurationSilently(45);     // a preview replaces the ad, the show is still parked
  h.run(100);
  v.rates.length = 0;
  h.run(5000);
  assertEquals(v.rates.filter((r) => r !== 1), []);
});

Deno.test('after an extension reload the old script still guards the show', () => {
  const h = harness();
  const { content, ad } = twoElements(h);
  startAd(h, ad);
  const leaked = ad.playbackRate;
  h.invalidate();
  h.run(500);
  assertEquals(ad.playbackRate, 1);
  resume(h, content, ad);
  h.run(60000, 100);
  content.playbackRate = leaked;
  h.run(300);
  assertEquals(content.playbackRate, 1);
});

Deno.test('same element, user at 1.5x, ad ends while its label lingers -> show is back at 1.5x', () => {
  const h = harness();
  const v = h.addVideo(2700);
  v.playbackRate = 1.5;
  h.run(1000);
  v.currentTime = 0;
  v.setDuration(30);
  startAd(h, v);
  v.dispatchEvent(new Event('ended'));
  assertEquals(v.playbackRate, 1.5);
  h.run(200);                    // label still up: re-attached, in its hold
  h.setOverlay([]);
  v.setDuration(2700);
  h.run(3000);
  assertEquals(v.playbackRate, 1.5);
});

Deno.test('a leaked speed is recognised even on a fresh page that never sped anything up', () => {
  const h = harness();
  const content = h.addVideo(2700);
  content.playbackRate = 15.99;  // the player restored it from its own saved state
  h.run(300);
  assertEquals(content.playbackRate, 1);
  content.playbackRate = 3.26;
  h.run(300);
  assertEquals(content.playbackRate, 1);
});

Deno.test('real rule: preview replaces the ad while the ad label lingers briefly, show still parked -> not sped up', () => {
  const h = harness({ site: REAL_SITE });
  const content = h.addVideo(2700);
  content.paused = true;
  content.offsetWidth = 0; content.offsetHeight = 0;
  const v = h.addVideo(120);
  h.setOverlay(AD_UI);
  h.run(3000);
  v.currentTime = 0;
  v.setDuration(45);
  v.rates.length = 0;
  h.run(200);
  h.setOverlay([]);
  h.run(5000);
  assertEquals(v.rates.filter((r) => r !== 1), []);
});

Deno.test('duration nudged by a few hundredths mid-ad -> keeps going, no restart', () => {
  const h = harness();
  const v = h.addVideo(120);
  startAd(h, v);
  v.rates.length = 0;
  v.setDurationSilently(120.03);
  h.run(300);
  assert(v.rates.every((r) => r > 8), `rates ${v.rates}`);
});

Deno.test('real rule: live show parked (duration Infinity), ad text hides -> ad stays fast', () => {
  const h = harness({ site: REAL_SITE });
  const live = h.addVideo(Infinity);
  live.paused = true;
  const ad = h.addVideo(120);
  h.setOverlay(AD_UI);
  h.run(3000);
  h.setOverlay([]);
  h.run(1000);
  assert(ad.playbackRate > 8);
  assertEquals(live.rates, []);
});

Deno.test('a paused short video is never picked as the ad', () => {
  const h = harness();
  const clip = h.addVideo(90);
  clip.paused = true;
  const ad = h.addVideo(30);
  h.setOverlay(['Ad 1 of 1']);
  h.run(1500);
  assertEquals(clip.rates, []);
  assert(ad.playbackRate > 1);
});
