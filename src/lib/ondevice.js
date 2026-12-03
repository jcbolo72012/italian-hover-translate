/*
 * Chrome's built-in, on-device Translator and LanguageDetector APIs (Chrome 138+,
 * desktop). These only exist in window contexts, so the extension runs them in
 * an offscreen document; the welcome/settings pages use them directly to download
 * language packs, which needs a user click.
 */
(function (root) {
  'use strict';
  const translators = new Map();
  let detector = null;

  function supported() { return typeof root.Translator !== 'undefined'; }
  function detectorSupported() { return typeof root.LanguageDetector !== 'undefined'; }

  /** 'available' | 'downloadable' | 'downloading' | 'unavailable' | 'unsupported' */
  async function availability(sl, tl) {
    if (!supported()) return 'unsupported';
    try { return await root.Translator.availability({ sourceLanguage: sl, targetLanguage: tl }); } catch (_) { return 'unavailable'; }
  }

  async function translator(sl, tl, opts = {}) {
    const key = sl + '>' + tl;
    if (translators.has(key)) return translators.get(key);
    const state = await availability(sl, tl);
    if (state !== 'available' && !opts.allowDownload) {
      const err = new Error(`on-device ${sl}→${tl} not ready (${state})`);
      err.code = state;
      throw err;
    }
    const p = root.Translator.create({
      sourceLanguage: sl,
      targetLanguage: tl,
      monitor(m) {
        if (opts.onProgress) m.addEventListener('downloadprogress', (e) => opts.onProgress(e.loaded));
      },
    });
    translators.set(key, p);
    p.catch(() => translators.delete(key));
    return p;
  }

  async function translate(text, sl, tl) {
    const t = await translator(sl, tl);
    return t.translate(text);
  }

  /** Must be called from a user gesture (click) when the pack isn't downloaded yet. */
  function download(sl, tl, onProgress) {
    return translator(sl, tl, { allowDownload: true, onProgress });
  }

  async function detect(text) {
    if (!detectorSupported()) return null;
    try {
      if (!detector) {
        const a = await root.LanguageDetector.availability();
        if (a !== 'available') return null;
        detector = root.LanguageDetector.create();
      }
      const results = await (await detector).detect(text);
      const top = results && results[0];
      return top && top.detectedLanguage !== 'und' ? { lang: top.detectedLanguage, confidence: top.confidence } : null;
    } catch (_) {
      detector = null;
      return null;
    }
  }

  async function downloadDetector() {
    if (!detectorSupported()) return false;
    try { detector = root.LanguageDetector.create(); await detector; return true; } catch (_) { detector = null; return false; }
  }

  root.IHTOD = { supported, detectorSupported, availability, translate, download, detect, downloadDetector };
})(globalThis);
