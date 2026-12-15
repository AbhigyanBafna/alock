// Site rules. Plain data: selectors, regex source strings and numbers. content.js
// holds the logic and reads the rule whose `hosts` includes the current hostname.
//
// To support another site, add a rule here and add the site to `matches` and
// `host_permissions` in manifest.json.
//
// Fields:
//   id, name        identifier and display name
//   hosts           hostnames this rule applies to
//   playerRoot      CSS selector for the player container (overlay scan + badge)
//   maxAdSeconds    never speed up a <video> longer than this
//   adText          regex: short visible text that appears on ad overlays
//   strongAdText    regex: text that alone proves an ad is showing
//   podCounter      regex with 2 groups: "<i> of <n>" creative counter
//   adHits          how many adText hits (without a strong hit) mean "ad"
//   requireParked   true = once the ad text has confirmed an ad, keep treating it
//                   as one while a long video is paused or hidden and the short
//                   one plays, even if the text auto-hides (JioHotstar keeps the
//                   show in one <video> and plays ads in another)
// eslint-disable-next-line no-unused-vars
const ALOCK_SITES = [
  {
    id: 'hotstar',
    name: 'JioHotstar',
    hosts: ['www.hotstar.com'],
    playerRoot: '[data-testid="player-space-container"]',
    maxAdSeconds: 180,
    adText: '^(ad|go ads free|know more|buy now)$',
    strongAdText: '^go ads free$',
    podCounter: '^(\\d+)\\s+of\\s+(\\d+)\\b',
    adHits: 2,
    requireParked: true,
  },
];
