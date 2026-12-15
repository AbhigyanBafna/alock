# Chrome Web Store listing: alock

Upload: `dist/alock-<version>.zip` (build with `./scripts/build-store.sh`)

## Store listing tab

**Name** (from manifest): alock: Ad Fast-Forward

**Summary** (max 132 chars, from manifest):
Fast-forwards video ads on JioHotstar instead of blocking them. Your show stays at normal speed.

**Description:**

```
alock fast-forwards video ads on JioHotstar. When an ad break starts, the ad plays at up to 16x. When your show comes back, so does normal speed.

It doesn't block anything. The ad still loads and plays.

HOW IT WORKS
• Install alock and watch like you always do
• When an ad break starts, alock speeds up only the ad
• When the break ends, your show continues at normal speed

SETTINGS
• Pick the top speed, from 2x to 16x
• Two styles: Natural (ramps up and eases off) or Max (straight to full speed)
• A small on-screen badge while an ad is being fast-forwarded (you can turn it off)
• A count of the time you've saved

LIMITS
• Works on JioHotstar (hotstar.com) only
• Desktop Chrome only. No phones, no TV apps
• Ads still play, for less time
• If you use an ad blocker, turn it off for hotstar.com. alock needs the ad to actually play
• JioHotstar changes its player now and then. When that happens alock can stop working

FREE AND OPEN SOURCE
alock is free. The code is at https://github.com/AbhigyanBafna/alock

PRIVACY
alock collects nothing. The time-saved count stays in your browser. So do your settings, unless Chrome sync is on, in which case Chrome copies them to your other browsers. The extension makes no network requests of its own. Full policy: https://alock.abhigyan.tech/privacy.html

alock is an independent project and is not affiliated with, endorsed by, or connected to JioHotstar, JioStar or any streaming service.
```

**Category:** Tools (alternative: Productivity)
**Language:** English

**Graphics:**
- Store icon 128×128: `extension/icons/icon128.png`
- Small promo tile 440×280: `store/promo-small-440x280.png`
- Marquee 1400×560 (optional): `store/promo-marquee-1400x560.png`
- Screenshots, 1280×800 or 640×400, 1 to 5:
  1. `store/screenshot-1-1280x800.png`: JioHotstar mid-ad with the "Fast-forwarding ad" badge
  2. `store/screenshot-2-1280x800.png`: the alock popup (speed slider, style, time saved). The numbers in it are sample values.

**Additional fields:**
- Official URL / Homepage: https://alock.abhigyan.tech
- Support URL: https://alock.abhigyan.tech/#request

## Privacy tab

**Single purpose:**
```
alock speeds up video advertisements on JioHotstar so users get back to their content sooner. It does not block or modify any network requests.
```

**Permission justifications:**
- `storage`: Saves the user's settings (speed, style, badge) and the time-saved count. Settings use Chrome's own sync storage; nothing is sent anywhere by alock.
- Host permission `https://www.hotstar.com/*`: Detects when an ad is playing in the video player and speeds up that ad video.

**Remote code:** No, I am not using remote code.

**Data usage:** tick nothing. alock collects no user data.

**Certify all three:** not sold to third parties, not used for unrelated purposes, not used for creditworthiness.

**Privacy policy URL:** https://alock.abhigyan.tech/privacy.html

## Distribution tab

- Payments: Free of charge, no in-app purchases
- Visibility: Public
- Regions: All regions (or India only, if you prefer)
