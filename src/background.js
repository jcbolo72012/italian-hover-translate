/* Background worker: translation providers, language detection, AI analysis, caches. */
if (typeof importScripts === 'function' && typeof IHT === 'undefined') importScripts('lib/core.js', 'lib/ai.js');

/* ---------------- settings & secrets ---------------- */

async function getSettings() {
  const r = await chrome.storage.sync.get('settings');
  return IHT.normalizeSettings(r.settings);
}

async function getSecrets() {
  return (await chrome.storage.local.get('secrets')).secrets || {};
}

/* ---------------- caches ---------------- */

const tcache = new IHT.LRU(3000); // fast translations
const acache = new IHT.LRU(2000); // AI sentence analyses
const dcache = new IHT.LRU(500); // language detection
let loaded = null;
let saveTimer = null;
const inflight = new Map();

function loadCaches() {
  if (!loaded) {
    loaded = chrome.storage.local.get(['tcache', 'acache']).then((r) => { tcache.load(r.tcache); acache.load(r.acache); });
  }
  return loaded;
}

function persistSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => chrome.storage.local.set({ tcache: tcache.toJSON(), acache: acache.toJSON() }), 2000);
}

function once(key, fn) {
  if (inflight.has(key)) return inflight.get(key);
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/* ---------------- on-device (offscreen document) ---------------- */

let offscreenReady = null;

async function ensureOffscreen() {
  if (!chrome.offscreen) throw Object.assign(new Error('on-device translation not supported in this browser'), { code: 'unsupported' });
  if (!offscreenReady) {
    offscreenReady = (async () => {
      const url = chrome.runtime.getURL('offscreen.html');
      const existing = chrome.runtime.getContexts ? await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] }) : [];
      if (!existing.length) {
        await chrome.offscreen.createDocument({
          url: 'offscreen.html',
          reasons: ['DOM_PARSER'],
          justification: "Runs Chrome's on-device Translator and LanguageDetector APIs, which are only available in documents.",
        });
      }
    })().catch((e) => { offscreenReady = null; throw e; });
  }
  return offscreenReady;
}

async function offscreen(msg) {
  await ensureOffscreen();
  const r = await chrome.runtime.sendMessage({ ...msg, target: 'offscreen' });
  if (!r || !r.ok) throw Object.assign(new Error((r && r.error) || 'offscreen failed'), { code: r && r.code });
  return r;
}

/* ---------------- fast translation providers ---------------- */

const MOCK_DICT = {
  il: 'the', la: 'the', gatto: 'cat', cane: 'dog', dorme: 'sleeps', corre: 'runs', nel: 'in the',
  parco: 'park', casa: 'house', bella: 'beautiful', è: 'is', acqua: 'water', fresca: 'fresh', bevo: 'I drink',
  un: 'a', bicchiere: 'glass', "dell'acqua": 'of water', domani: 'tomorrow', ho: 'I have', esame: 'exam', "l'esame": 'the exam',
};
Object.assign(MOCK_DICT, {
  domenica: 'Sunday', mattina: 'morning', mentre: 'while', sul: 'on the', divano: 'sofa', mia: 'my',
  amica: 'friend', scritto: 'wrote', leggo: 'read', giornale: 'newspaper', italiano: 'Italian',
});
// Whole-sentence translations for the demo article used in store screenshots.
const MOCK_SENTENCES = {
  'Domenica mattina il cane corre nel parco mentre il gatto dorme sul divano.': 'On Sunday morning the dog runs in the park while the cat sleeps on the sofa.',
  "Domani ho l'esame di italiano.": 'Tomorrow I have my Italian exam.',
  'La mia amica mi ha scritto: «In bocca al lupo!»': 'My friend wrote to me: "Good luck!"',
  "Bevo un bicchiere d'acqua fresca e leggo il giornale.": 'I drink a glass of fresh water and read the newspaper.',
  "Domani ho l'esame di italiano e la mia amica mi ha scritto: «In bocca al lupo!»": 'Tomorrow I have my Italian exam and my friend wrote to me: "Good luck!"',
};
const MOCK_ALTS = { corre: ['run', 'race'], casa: ['house', 'home'], gatto: ['cat'] };

const fast = {
  async google(text, sl, tl) {
    const url = new URL('https://translate.googleapis.com/translate_a/single');
    url.search = new URLSearchParams({ client: 'gtx', sl, tl, dj: '1', q: text }).toString();
    url.searchParams.append('dt', 't');
    url.searchParams.append('dt', 'bd');
    const res = await fetch(url);
    if (!res.ok) throw new Error('Online translation HTTP ' + res.status);
    return { ...IHT.parseGoogle(await res.json()), via: 'google' };
  },

  async ondevice(text, sl, tl) {
    let r;
    try {
      r = await offscreen({ type: 'od-translate', text, sl, tl });
    } catch (e) {
      const names = new Intl.DisplayNames(['en'], { type: 'language' });
      if (e.code === 'downloadable' || e.code === 'downloading') {
        throw new Error(`${names.of(sl)} isn't downloaded for on-device translation yet. Open Settings to download it.`);
      }
      if (e.code === 'unavailable' || e.code === 'unsupported') {
        throw new Error(`On-device translation can't do ${names.of(sl)} → ${names.of(tl)}. Choose online translation in Settings.`);
      }
      throw e;
    }
    return { translation: r.translation, alternatives: [], byPos: [], detected: sl, via: 'ondevice' };
  },

  // Deterministic offline provider used by the end-to-end tests.
  async mock(text) {
    const w = text.trim().toLowerCase();
    if (!/\s/.test(w) && (MOCK_DICT[w] || MOCK_ALTS[w])) {
      return { translation: MOCK_DICT[w] || w, alternatives: MOCK_ALTS[w] || [], byPos: [], detected: 'it', via: 'mock' };
    }
    const translation = MOCK_SENTENCES[text.trim()] || text.replace(/[\p{L}']+/gu, (m) => {
      const t = MOCK_DICT[m.toLowerCase()];
      if (!t) return m;
      return m[0] === m[0].toUpperCase() ? t[0].toUpperCase() + t.slice(1) : t;
    });
    return { translation, alternatives: [], byPos: [], detected: 'it', via: 'mock' };
  },
};

async function translate(text, sl, tl) {
  await loadCaches();
  const s = await getSettings();
  const key = `${s.fastProvider}|${sl}|${tl}|${text}`;
  const hit = tcache.get(key);
  if (hit) return hit;
  return once('t|' + key, async () => {
    let result;
    if (s.fastProvider === 'mock') result = await fast.mock(text);
    else if (s.fastProvider === 'google') result = await fast.google(text, sl, tl);
    else if (s.fastProvider === 'ondevice') result = await fast.ondevice(text, sl, tl);
    else {
      try { result = await fast.ondevice(text, sl, tl); } catch (_) { result = await fast.google(text, sl, tl); }
    }
    tcache.set(key, result);
    persistSoon();
    return result;
  });
}

/* ---------------- language detection ---------------- */

async function detect(text) {
  const s = await getSettings();
  const sample = text.slice(0, 400);
  const key = s.fastProvider + '|' + sample;
  const hit = dcache.get(key);
  if (hit !== undefined) return hit;
  let lang = null;
  if (s.fastProvider === 'mock') {
    lang = /\b(the|and|is|you|this)\b/i.test(sample) ? 'en' : s.learning[0];
  } else {
    if (s.fastProvider !== 'google') {
      try {
        const r = (await offscreen({ type: 'od-detect', text: sample })).result;
        if (r && r.confidence >= 0.5) lang = r.lang;
      } catch (_) { /* fall through */ }
    }
    if (!lang && s.fastProvider !== 'ondevice') {
      try { lang = (await fast.google(sample, 'auto', s.nativeLang)).detected; } catch (_) { /* unknown */ }
    }
  }
  lang = lang ? IHT.baseLang(lang) === 'zh' ? lang : IHT.baseLang(lang) : null;
  dcache.set(key, lang);
  return lang;
}

/* ---------------- AI analysis ---------------- */

const MOCK_LEMMA = {
  corre: ['correre', 'verb', '3rd person singular, present'], dorme: ['dormire', 'verb', '3rd person singular, present'],
  nel: ['in', 'prep', 'nel = in + il'], gatto: ['gatto', 'noun', 'masculine'], cane: ['cane', 'noun', 'masculine'],
  casa: ['casa', 'noun', 'feminine'], bella: ['bello', 'adj', 'feminine singular'],
  sul: ['su', 'prep', 'sul = su + il'], leggo: ['leggere', 'verb', '1st person singular, present'],
  bevo: ['bere', 'verb', '1st person singular, present'], scritto: ['scrivere', 'verb', 'ha scritto = passato prossimo'],
  amica: ['amico', 'noun', 'feminine'], fresca: ['fresco', 'adj', 'feminine singular'], ho: ['avere', 'verb', '1st person singular, present'],
};

function mockAnalysis(sentences, sl) {
  return {
    sentences: sentences.map((text, id) => {
      const toks = IHT.words(text, sl).map((w) => w.word);
      const lower = toks.map((t) => t.toLowerCase());
      const links = [];
      let translation = MOCK_SENTENCES[text] || text;
      const fixed = !!MOCK_SENTENCES[text];
      const idiom = lower.join(' ').indexOf('in bocca al lupo');
      if (idiom >= 0) {
        const i0 = lower.indexOf('in');
        links.push({ src: [i0, i0 + 1, i0 + 2, i0 + 3], tgt: 'good luck', lemma: 'in bocca al lupo', pos: 'idiom', note: 'said before an exam or challenge' });
        if (!fixed) translation = translation.replace(/in bocca al lupo/i, 'good luck');
      }
      if (!fixed) translation = translation.replace(/[\p{L}']+/gu, (m) => {
        const t = MOCK_DICT[m.toLowerCase()];
        if (!t) return m;
        return m[0] === m[0].toUpperCase() ? t[0].toUpperCase() + t.slice(1) : t;
      });
      lower.forEach((w, i) => {
        if (links.some((l) => l.src.includes(i)) || !MOCK_DICT[w]) return;
        const [lemma, pos, note] = MOCK_LEMMA[w] || [w, '', ''];
        links.push({ src: [i], tgt: MOCK_DICT[w], lemma, pos, note });
      });
      return { id, translation, links };
    }),
  };
}

async function runAI(s, secrets, sl, tl, sentences) {
  IHTAI.validateInput(sl, tl, sentences);
  if (s.aiMode === 'mock') return mockAnalysis(sentences, sl);
  if (s.aiMode === 'byok') {
    if (!secrets.apiKey && s.aiProvider === 'anthropic') throw new Error('Add your API key in Settings → AI');
    const args = { apiKey: secrets.apiKey, model: s.aiModel, endpoint: s.aiEndpoint, sl, tl, sentences, browser: true };
    return (s.aiProvider === 'openai' ? await IHTAI.callOpenAI(args) : await IHTAI.callAnthropic(args)).raw;
  }
  if (s.aiMode === 'cloud') {
    if (!s.cloudUrl) throw new Error('Set the AI server URL in Settings → AI');
    const res = await fetch(s.cloudUrl.replace(/\/+$/, '') + '/v1/analyze', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (secrets.cloudToken || '') },
      body: JSON.stringify({ sl, tl, sentences }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'AI server HTTP ' + res.status);
    if (body.usage) chrome.storage.local.set({ cloudUsage: { ...body.usage, at: Date.now() } });
    return body;
  }
  throw new Error('AI is off');
}

/** Analyse sentences, reusing cached ones. Returns an array aligned with `sentences` (null where unavailable). */
async function analyze(sl, tl, sentences, { bypassCache = false } = {}) {
  await loadCaches();
  const s = await getSettings();
  if (s.aiMode === 'off') return sentences.map(() => null);
  const secrets = await getSecrets();
  const prefix = `${s.aiMode}|${s.aiProvider}|${s.aiModel}|${sl}|${tl}|`;
  const out = sentences.map((t) => (bypassCache ? undefined : acache.get(prefix + t)));
  const missing = [...new Set(sentences.filter((t, i) => out[i] === undefined && t.length <= IHTAI.MAX_CHARS))].slice(0, IHTAI.MAX_SENTENCES);
  if (missing.length) {
    const batch = await once('a|' + prefix + missing.join('\u0000'), async () => {
      const raw = await runAI(s, secrets, sl, tl, missing);
      const norm = IHTAI.normalize(raw, missing, sl);
      missing.forEach((t, i) => { if (norm[i]) acache.set(prefix + t, norm[i]); });
      persistSoon();
      return norm;
    });
    sentences.forEach((t, i) => {
      if (out[i] === undefined) { const j = missing.indexOf(t); out[i] = j >= 0 ? batch[j] : null; }
    });
  }
  return out.map((x) => x || null);
}

/* ---------------- messaging ---------------- */

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen') return false; // handled by offscreen.js
  (async () => {
    const s = await getSettings();
    switch (msg.type) {
      case 'translate':
        return { ok: true, result: await translate(msg.text, msg.sl || s.learning[0], msg.tl || s.nativeLang) };
      case 'detect':
        return { ok: true, lang: await detect(msg.text) };
      case 'analyze':
        return { ok: true, analyses: await analyze(msg.sl, msg.tl || s.nativeLang, msg.sentences, { bypassCache: !!msg.bypassCache }) };
      case 'openPdf': {
        const url = chrome.runtime.getURL('pdf/viewer.html') + '?file=' + encodeURIComponent(msg.url);
        if (_sender.tab) await chrome.tabs.update(_sender.tab.id, { url });
        else await chrome.tabs.create({ url });
        return { ok: true };
      }
      case 'clearCache':
        tcache.clear(); acache.clear(); dcache.clear();
        await chrome.storage.local.remove(['tcache', 'acache']);
        return { ok: true };
      default:
        return { ok: false, error: 'unknown message' };
    }
  })()
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
  return true; // async response
});

chrome.runtime.onInstalled.addListener(async (details) => {
  const r = await chrome.storage.sync.get('settings');
  // Merge so upgrades pick up new defaults (and migrate v0.1 settings) without clobbering choices.
  let settings = IHT.normalizeSettings(r.settings);
  if (details.reason === 'install' && !r.settings) settings = IHT.normalizeSettings({ ...settings, nativeLang: guessNative() });
  await chrome.storage.sync.set({ settings });
  if (details.reason === 'install' && !settings.onboarded) chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
});

function guessNative() {
  const ui = IHT.baseLang((chrome.i18n && chrome.i18n.getUILanguage()) || 'en');
  return IHT.LANGUAGES.includes(ui) ? ui : 'en';
}

if (chrome.commands) {
  chrome.commands.onCommand.addListener(async (cmd) => {
    if (cmd !== 'toggle-enabled') return;
    const s = await getSettings();
    await chrome.storage.sync.set({ settings: { ...s, enabled: !s.enabled } });
  });
}
