/*
 * Pure text helpers shared by the content script, background worker and
 * Node unit tests. No DOM or extension APIs in here.
 */
(function (root) {
  'use strict';

  const WORD_RE = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;

  function segmenter(lang, granularity) {
    try {
      return new Intl.Segmenter(lang, { granularity });
    } catch (_) {
      return null;
    }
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
    const re = /[^.!?…]+(?:[.!?…]+["'»”)]*\s*|$)/g;
    let m;
    while ((m = re.exec(text)) && m[0]) out.push({ start: m.index, text: m[0] });
    return out;
  }

  /** Words of a string: [{start, end, word}] */
  function words(text) {
    const out = [];
    for (const m of text.matchAll(WORD_RE)) {
      out.push({ start: m.index, end: m.index + m[0].length, word: m[0] });
    }
    return out;
  }

  /** Word containing (or touching) offset, or null. */
  function findWordAt(text, offset) {
    for (const w of words(text)) {
      if (offset >= w.start && offset < w.end) return w;
      if (w.start > offset) break;
    }
    return null;
  }

  function sentenceAt(sentences, offset) {
    for (const s of sentences) if (offset >= s.start && offset < s.end) return s;
    return null;
  }

  /** Lowercase, strip accents and apostrophe elisions for loose matching. */
  function norm(s) {
    return s
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[’']/g, "'");
  }

  /** Italian elision: "dell'acqua" -> "acqua" is the content word. */
  function contentPart(word) {
    const parts = word.split(/['’]/);
    return parts[parts.length - 1] || word;
  }

  function stem(w) {
    if (w.length <= 4) return w;
    return w.slice(0, Math.max(4, w.length - 3));
  }

  const EN_STOP = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'is', 'it', 'and', 'or', 'for', 'by', 'with']);

  /**
   * Find the span of `translation` that best corresponds to a source word.
   * candidates: possible translations of the word (primary first).
   * relPos: position of the source word within its sentence, 0..1.
   * Returns {start, end, text, score} or null.
   */
  function alignWord(candidates, translation, relPos) {
    const toks = words(translation);
    if (!toks.length) return null;
    const ntoks = toks.map((t) => norm(t.word));
    let best = null;

    candidates.forEach((cand, ci) => {
      if (!cand) return;
      let ctoks = words(cand).map((t) => norm(t.word));
      // Drop leading articles/infinitive markers ("to run", "the house").
      while (ctoks.length > 1 && EN_STOP.has(ctoks[0])) ctoks = ctoks.slice(1);
      if (!ctoks.length) return;
      const stopOnly = ctoks.every((t) => EN_STOP.has(t));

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
        // exactness dominates, then candidate rank, then distance from expected position
        // longer phrase matches are stronger evidence
        const score = quality / ctoks.length * 10 + (ctoks.length - 1) * 1.5 - ci * 0.5 - dist * 4 - (stopOnly ? 3 : 0);
        if (!best || score > best.score) {
          const start = toks[i].start;
          const end = toks[i + ctoks.length - 1].end;
          best = { start, end, text: translation.slice(start, end), score };
        }
      }
    });
    return best;
  }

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

  function csvCell(v) {
    const s = String(v == null ? '' : v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /** Anki-friendly CSV: front, back, context, context translation, url, date */
  function vocabToCsv(entries) {
    const header = ['word', 'meaning', 'sentence', 'sentence_translation', 'url', 'saved_at'];
    const rows = entries.map((e) => [e.word, e.gloss, e.sentence, e.translation, e.url, e.savedAt].map(csvCell).join(','));
    return [header.join(','), ...rows].join('\n');
  }

  /** Tiny LRU map with JSON round-trip for persistence. */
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
    toJSON() { return Array.from(this.map.entries()); }
    load(entries) { for (const [k, v] of entries || []) this.set(k, v); }
    get size() { return this.map.size; }
  }

  const api = { splitSentences, words, findWordAt, sentenceAt, norm, contentPart, alignWord, parseGoogle, vocabToCsv, LRU };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.IHT = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
