/* Background worker: translation providers + persistent cache. */
if (typeof importScripts === 'function' && typeof IHT === 'undefined') importScripts('lib/core.js');

const DEFAULTS = {
  enabled: true,
  sourceLang: 'it',
  targetLang: 'en',
  trigger: 'hover', // 'hover' | 'modifier'
  hoverDelay: 250,
  swapKey: 'Alt',
  provider: 'google', // 'google' | 'mock'
  disabledSites: [],
};

const CACHE_MAX = 3000;
const cache = new IHT.LRU(CACHE_MAX);
let cacheLoaded = null;
let saveTimer = null;
const inflight = new Map();

function loadCache() {
  if (!cacheLoaded) {
    cacheLoaded = chrome.storage.local.get('tcache').then((r) => cache.load(r.tcache));
  }
  return cacheLoaded;
}

function persistSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => chrome.storage.local.set({ tcache: cache.toJSON() }), 2000);
}

async function getSettings() {
  const r = await chrome.storage.sync.get('settings');
  return { ...DEFAULTS, ...(r.settings || {}) };
}

/* ---------------- providers ---------------- */

const providers = {
  async google(text, sl, tl) {
    const url = new URL('https://translate.googleapis.com/translate_a/single');
    url.search = new URLSearchParams({ client: 'gtx', sl, tl, dj: '1', q: text }).toString();
    url.searchParams.append('dt', 't');
    url.searchParams.append('dt', 'bd');
    const res = await fetch(url);
    if (!res.ok) throw new Error('Translate HTTP ' + res.status);
    return IHT.parseGoogle(await res.json());
  },

  // Deterministic offline provider used by the end-to-end tests.
  async mock(text) {
    const dict = {
      il: 'the', la: 'the', gatto: 'cat', cane: 'dog', dorme: 'sleeps', corre: 'runs',
      nel: 'in the', parco: 'park', casa: 'house', bella: 'beautiful', è: 'is',
      acqua: 'water', fresca: 'fresh', bevo: 'I drink', un: 'a', bicchiere: 'glass', "dell'acqua": 'of water',
    };
    const alts = { corre: ['run', 'race'], casa: ['house', 'home'], gatto: ['cat'] };
    const w = text.trim().toLowerCase();
    if (!/\s/.test(w) && (dict[w] || alts[w])) {
      return { translation: dict[w] || w, alternatives: alts[w] || [], byPos: [], detected: 'it' };
    }
    const translation = text.replace(/[\p{L}']+/gu, (m) => {
      const t = dict[m.toLowerCase()];
      if (!t) return m;
      return m[0] === m[0].toUpperCase() ? t[0].toUpperCase() + t.slice(1) : t;
    });
    return { translation, alternatives: [], byPos: [], detected: 'it' };
  },
};

async function translate(text, sl, tl, providerName) {
  await loadCache();
  const key = `${providerName}|${sl}|${tl}|${text}`;
  const hit = cache.get(key);
  if (hit) return hit;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const provider = providers[providerName] || providers.google;
    const result = await provider(text, sl, tl);
    cache.set(key, result);
    persistSoon();
    return result;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/* ---------------- messaging ---------------- */

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg.type === 'translate') {
      const s = await getSettings();
      return { ok: true, result: await translate(msg.text, msg.sl || s.sourceLang, msg.tl || s.targetLang, s.provider) };
    }
    if (msg.type === 'clearCache') {
      cache.map.clear();
      await chrome.storage.local.remove('tcache');
      return { ok: true };
    }
    return { ok: false, error: 'unknown message' };
  })()
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: String(e && e.message || e) }));
  return true; // async response
});

chrome.runtime.onInstalled.addListener(async () => {
  const r = await chrome.storage.sync.get('settings');
  // Merge so upgrades pick up new defaults without clobbering user choices.
  await chrome.storage.sync.set({ settings: { ...DEFAULTS, ...(r.settings || {}) } });
});

// Keyboard command: toggle on/off.
if (chrome.commands) {
  chrome.commands.onCommand.addListener(async (cmd) => {
    if (cmd !== 'toggle-enabled') return;
    const s = await getSettings();
    await chrome.storage.sync.set({ settings: { ...s, enabled: !s.enabled } });
  });
}
