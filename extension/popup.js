const DEFAULTS = { enabled: true, speed: 16, mode: 'natural', showBadge: true };
const HINTS = {
  natural: 'Ramps up like holding a speed key, wobbles a little, eases off at the end.',
  max: 'Goes to full speed almost at once.',
};
const $ = (id) => document.getElementById(id);

function fmt(sec) {
  sec = Math.round(sec);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60), h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m ${sec % 60}s`;
}

function renderSpeed(v) {
  $('speedVal').textContent = `${v}×`;
  $('warn').style.display = v > 4 ? 'block' : 'none';
}

function renderMode(mode) {
  document.querySelectorAll('.seg button').forEach((b) =>
    b.classList.toggle('on', b.dataset.mode === mode));
  $('modeHint').textContent = HINTS[mode] || '';
}

chrome.storage.sync.get(DEFAULTS, (c) => {
  $('enabled').checked = c.enabled;
  $('showBadge').checked = c.showBadge;
  $('speed').value = c.speed;
  renderSpeed(c.speed);
  renderMode(c.mode);
});

chrome.storage.local.get({ secondsSaved: 0, breaks: 0 }, (s) => {
  $('saved').textContent = fmt(s.secondsSaved);
  $('breaks').textContent = `${s.breaks} ad break${s.breaks === 1 ? '' : 's'} fast-forwarded`;
});

for (const id of ['enabled', 'showBadge']) {
  $(id).addEventListener('change', (e) => chrome.storage.sync.set({ [id]: e.target.checked }));
}
$('speed').addEventListener('input', (e) => renderSpeed(+e.target.value));
$('speed').addEventListener('change', (e) => chrome.storage.sync.set({ speed: +e.target.value }));
document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
  renderMode(b.dataset.mode);
  chrome.storage.sync.set({ mode: b.dataset.mode });
}));

// Keep storage tidy: only the two counters belong in local storage.
chrome.storage.local.get(null, (all) => {
  const stale = Object.keys(all || {}).filter((k) => k !== 'secondsSaved' && k !== 'breaks');
  if (stale.length) chrome.storage.local.remove(stale);
});
try { indexedDB.deleteDatabase('alock'); } catch (_) { /* nothing to delete */ }
