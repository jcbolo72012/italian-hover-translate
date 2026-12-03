/*
 * Pure text helpers shared by the content script, background worker, extension
 * pages, the AI server and Node unit tests. No DOM or extension APIs in here.
 */
(function (root) {
  'use strict';

  /* ---------------- languages & settings ---------------- */

  // Languages offered in the UI (BCP 47). Display names come from Intl.DisplayNames.
  const LANGUAGES = [
    'ar', 'bg', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'en', 'es', 'et', 'fa', 'fi', 'fr', 'he', 'hi', 'hr',
    'hu', 'id', 'it', 'ja', 'ko', 'lt', 'lv', 'mr', 'nl', 'no', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sr',
    'sv', 'sw', 'ta', 'te', 'th', 'tr', 'uk', 'ur', 'vi', 'zh', 'zh-Hant',
  ];
  const RTL = new Set(['ar', 'fa', 'he', 'ur']);
  // Languages that glue articles/prepositions on with an apostrophe (dell'acqua, l'eau).
  const ELISION = new Set(['it', 'fr', 'ca']);
  // Function words to ignore when a dictionary candidate starts with them ("to run", "the house").
  const STOP = {
    en: ['the', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'is', 'it', 'and', 'or', 'for', 'by', 'with'],
    es: ['el', 'la', 'los', 'las', 'un', 'una', 'de', 'a', 'en', 'y', 'o', 'que'],
    fr: ['le', 'la', 'les', 'un', 'une', 'de', 'du', 'des', 'à', 'en', 'et', 'ou'],
    de: ['der', 'die', 'das', 'den', 'dem', 'ein', 'eine', 'zu', 'von', 'in', 'und', 'oder'],
    it: ['il', 'lo', 'la', 'i', 'gli', 'le', 'un', 'una', 'di', 'a', 'in', 'e', 'o'],
    pt: ['o', 'a', 'os', 'as', 'um', 'uma', 'de', 'em', 'e', 'ou'],
    nl: ['de', 'het', 'een', 'van', 'te', 'in', 'en', 'of'],
  };
  const stopSets = {};
  function stopFor(lang) {
    const base = baseLang(lang);
    return stopSets[base] || (stopSets[base] = new Set(STOP[base] || []));
  }

  function baseLang(lang) { return String(lang || '').split('-')[0].toLowerCase(); }
  function isRtl(lang) { return RTL.has(baseLang(lang)); }

  const DEFAULT_SETTINGS = {
    enabled: true,
    onboarded: false,
    nativeLang: 'en',
    learning: ['it'],
    fastProvider: 'auto', // 'auto' (on-device, else online) | 'ondevice' | 'google' | 'mock'
    aiMode: 'off', // 'off' | 'byok' | 'cloud' | 'mock'
    aiProvider: 'anthropic', // byok: 'anthropic' | 'openai'
    aiModel: '',
    aiEndpoint: '', // byok openai-compatible base URL
    cloudUrl: '', // hosted server base URL
    trigger: 'hover', // 'hover' | 'modifier'
    hoverDelay: 250,
    swapKey: 'Alt',
    disabledSites: [],
    pdfMode: 'button', // 'button' (offer the reader on PDF pages) | 'auto' (always open it) | 'off'
  };

  /** Fill defaults and migrate the v0.1 {sourceLang, targetLang, provider} shape. */
  function normalizeSettings(raw) {
    const s = { ...DEFAULT_SETTINGS, ...(raw || {}) };
    if (raw && raw.sourceLang && !raw.learning) s.learning = [raw.sourceLang];
    if (raw && raw.targetLang && !raw.nativeLang) s.nativeLang = raw.targetLang;
    if (raw && raw.provider && !raw.fastProvider) s.fastProvider = raw.provider === 'google' ? 'auto' : raw.provider;
    if (raw && raw.sourceLang && raw.onboarded === undefined) s.onboarded = true; // existing users
    delete s.sourceLang; delete s.targetLang; delete s.provider;
    s.learning = (Array.isArray(s.learning) ? s.learning : [s.learning]).filter((l) => l && l !== s.nativeLang);
    if (!s.learning.length) s.learning = [s.nativeLang === 'it' ? 'en' : 'it'];
    return s;
  }

  /* ---------------- segmentation ---------------- */

  const segCache = {};
  function segmenter(lang, granularity) {
    const k = lang + '|' + granularity;
    if (!(k in segCache)) {
      try { segCache[k] = new Intl.Segmenter(lang || undefined, { granularity }); } catch (_) { segCache[k] = null; }
    }
    return segCache[k];
  }

  /** Split text into sentences: [{start, end, text}] (whitespace trimmed). */
  function splitSentences(text, lang) {
    const out = [];
    const seg = segmenter(lang, 'sentence');
    const pieces = seg
      ? Array.from(seg.segment(text), (s) => ({ start: s.index, text: s.segment }))
      : fallbackSentences(text);
    for (const p of pieces) {
      const lead = p.text.length - p.text.trimStart().length;
      const trimmed = p.text.trim();
      if (!trimmed) continue;
      const start = p.start + lead;
      out.push({ start, end: start + trimmed.length, text: trimmed });
    }
    return out;
  }

  function fallbackSentences(text) {
    const out = [];
    const re = /[^.!?…。！？]+(?:[.!?…。！？]+["'»”)]*\s*|$)/g;
    let m;
    while ((m = re.exec(text)) && m[0]) out.push({ start: m.index, text: m[0] });
    return out;
  }

  const WORD_RE = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;

  /** Words of a string: [{start, end, word}]. Uses the language's word rules (CJK, Thai...). */
  function words(text, lang) {
    const out = [];
    const seg = segmenter(lang, 'word');
    if (seg) {
      for (const s of seg.segment(text)) {
        if (s.isWordLike) out.push({ start: s.index, end: s.index + s.segment.length, word: s.segment });
      }
      return out;
    }
    for (const m of text.matchAll(WORD_RE)) out.push({ start: m.index, end: m.index + m[0].length, word: m[0] });
    return out;
  }

  /** Word containing offset, or null. */
  function findWordAt(text, offset, lang) {
    // Only segment a window around the offset: paragraphs can be long.
    const from = Math.max(0, offset - 200);
    const slice = text.slice(from, offset + 200);
    for (const w of words(slice, lang)) {
      const s = w.start + from, e = w.end + from;
      if (offset >= s && offset < e) return { start: s, end: e, word: w.word };
      if (s > offset) break;
    }
    return null;
  }

  function sentenceAt(sentences, offset) {
    for (const s of sentences) if (offset >= s.start && offset < s.end) return s;
    return null;
  }

  /** Lowercase, strip accents, unify apostrophes for loose matching. */
  function norm(s) {
    return String(s).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[’']/g, "'");
  }

  /** "dell'acqua" -> "acqua" in elision languages; the word itself otherwise. */
  function contentPart(word, lang) {
    if (lang && !ELISION.has(baseLang(lang))) return word;
    const parts = word.split(/['’]/);
    return parts[parts.length - 1] || word;
  }

  function stem(w) {
    if (w.length <= 4) return w;
    return w.slice(0, Math.max(4, w.length - 3));
  }

  /* ---------------- heuristic alignment ---------------- */

  /**
   * Find the span of `translation` that best corresponds to a source word.
   * candidates: possible translations of the word (primary first).
   * relPos: position of the source word within its sentence, 0..1.
   * Returns {start, end, text, score} or null.
   */
  function alignWord(candidates, translation, relPos, tl) {
    const toks = words(translation, tl);
    if (!toks.length) return null;
    const ntoks = toks.map((t) => norm(t.word));
    const stop = stopFor(tl || 'en');
    let best = null;

    candidates.forEach((cand, ci) => {
      if (!cand) return;
      let ctoks = words(cand, tl).map((t) => norm(t.word));
      while (ctoks.length > 1 && stop.has(ctoks[0])) ctoks = ctoks.slice(1);
      if (!ctoks.length) return;
      const stopOnly = ctoks.every((t) => stop.has(t));

      for (let i = 0; i + ctoks.length <= ntoks.length; i++) {
        let quality = 0;
        for (let j = 0; j < ctoks.length; j++) {
          const a = ntoks[i + j];
          const b = ctoks[j];
          if (a === b) quality += 2;
          else if (stem(a) === stem(b) || (b.length >= 3 && a.startsWith(b)) || (a.length >= 3 && b.startsWith(a))) quality += 1;
          else { quality = -1; break; }
        }
        if (quality <= 0) continue;
        const tokPos = toks.length > 1 ? i / (toks.length - 1) : 0;
        const dist = Math.abs(tokPos - relPos);
        // exactness dominates, then phrase length, candidate rank, then expected position
        const score = quality / ctoks.length * 10 + (ctoks.length - 1) * 1.5 - ci * 0.5 - dist * 4 - (stopOnly ? 3 : 0);
        if (!best || score > best.score) {
          const start = toks[i].start;
          const end = toks[i + ctoks.length - 1].end;
          best = { start, end, text: translation.slice(start, end), score };
        }
      }
    });

    // Scripts without spaces may segment differently in isolation: fall back to substring search.
    if (!best) {
      candidates.forEach((cand, ci) => {
        if (best || !cand) return;
        const span = nearestOccurrence(translation, cand, relPos);
        if (span) best = { ...span, score: 5 - ci };
      });
    }
    return best;
  }

  /** Occurrence of needle in hay (case-insensitive) closest to relative position relPos. */
  function nearestOccurrence(hay, needle, relPos) {
    if (!needle) return null;
    const h = hay.toLowerCase(), n = needle.toLowerCase();
    let best = null;
    for (let i = h.indexOf(n); i >= 0; i = h.indexOf(n, i + 1)) {
      const d = Math.abs(i / Math.max(1, hay.length - n.length) - relPos);
      if (!best || d < best.d) best = { start: i, end: i + n.length, d };
    }
    return best && { start: best.start, end: best.end, text: hay.slice(best.start, best.end) };
  }

  /* ---------------- providers' shared parsing ---------------- */

  /** Parse translate.googleapis.com `dj=1` JSON. */
  function parseGoogle(json) {
    const translation = (json.sentences || []).map((s) => s.trans || '').join('');
    const alternatives = [];
    const seen = new Set();
    for (const d of json.dict || []) {
      for (const t of d.terms || []) {
        const k = t.toLowerCase();
        if (!seen.has(k)) { seen.add(k); alternatives.push(t); }
      }
    }
    const byPos = (json.dict || []).map((d) => ({ pos: d.pos, terms: (d.terms || []).slice(0, 5) }));
    return { translation, alternatives, byPos, detected: json.src || null };
  }

  /* ---------------- vocabulary ---------------- */

  function csvCell(v) {
    const s = String(v == null ? '' : v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /** Anki-friendly CSV. */
  function vocabToCsv(entries) {
    const cols = ['word', 'gloss', 'lemma', 'sentence', 'translation', 'sl', 'tl', 'url', 'savedAt'];
    const header = ['word', 'meaning', 'lemma', 'sentence', 'sentence_translation', 'language', 'translated_to', 'url', 'saved_at'];
    const rows = entries.map((e) => cols.map((c) => csvCell(e[c])).join(','));
    return [header.join(','), ...rows].join('\n');
  }

  /* ---------------- LRU ---------------- */

  class LRU {
    constructor(max) { this.max = max; this.map = new Map(); }
    get(k) {
      if (!this.map.has(k)) return undefined;
      const v = this.map.get(k);
      this.map.delete(k); this.map.set(k, v);
      return v;
    }
    set(k, v) {
      this.map.delete(k); this.map.set(k, v);
      while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    }
    clear() { this.map.clear(); }
    toJSON() { return Array.from(this.map.entries()); }
    load(entries) { for (const [k, v] of entries || []) this.set(k, v); }
    get size() { return this.map.size; }
  }

  const api = {
    LANGUAGES, DEFAULT_SETTINGS, normalizeSettings, baseLang, isRtl,
    splitSentences, words, findWordAt, sentenceAt, norm, contentPart,
    alignWord, nearestOccurrence, parseGoogle, vocabToCsv, LRU,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.IHT = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
