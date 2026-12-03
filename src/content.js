/*
 * Content script: hover a word -> meaning in context; hold Alt -> swap the sentence;
 * select text -> translate the phrase; S -> save to vocabulary.
 *
 * Two layers: a fast translation (on-device or online) draws the card at once with a
 * heuristic word match; if AI is enabled, one call per paragraph returns an exact
 * word-by-word alignment (plus lemma, part of speech, notes, idioms) and the card upgrades.
 */
(() => {
  'use strict';
  if (window.__ihtLoaded) return;
  window.__ihtLoaded = true;

  const C = globalThis.IHT;

  // Chrome's built-in PDF viewer has no text we can reach: offer our reader instead.
  if (document.contentType === 'application/pdf') {
    if (window === window.top) chrome.storage.sync.get('settings').then((r) => offerPdfReader(C.normalizeSettings(r.settings)));
    return;
  }

  const HL = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight === 'function';

  let settings = C.normalizeSettings({});
  let pointer = { x: -1, y: -1 };
  let rafPending = false;
  let current = null; // hovered hit
  let showTimer = null;
  let swapped = null; // { saved: [...], range }
  let card = null; // { host, root, box }
  let cardData = null; // what the visible card shows (for saving)
  let selectionMode = false;
  let shiftHeld = false;
  const tCache = new Map(); // fast translations: sl|text -> Promise
  const aCache = new Map(); // AI analyses: sl|sentence -> Promise<analysis|null>
  const langCache = new Map(); // block text -> Promise<lang|null>
  const blockLang = new WeakMap(); // block element -> detected lang

  function offerPdfReader(s) {
    if (!s.enabled || s.pdfMode === 'off' || (s.disabledSites || []).includes(location.hostname)) return;
    const open = () => chrome.runtime.sendMessage({ type: 'openPdf', url: location.href.replace(/#iht-native$/, '') });
    if (s.pdfMode === 'auto' && !location.hash.includes('iht-native')) { open(); return; }
    const host = document.createElement('div');
    host.id = 'iht-pdf-offer';
    host.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483647';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      button{font:600 14px system-ui,-apple-system,Segoe UI,sans-serif;display:flex;gap:8px;align-items:center;padding:9px 14px 9px 10px;
        border-radius:22px;border:1px solid #e6dcc0;background:#fffdf6;color:#1d1d1f;box-shadow:0 6px 24px rgba(0,0,0,.25);cursor:pointer}
      button:hover{background:#fff6dc} img{width:20px;height:20px} .x{margin-left:4px;color:#999;font-weight:400;padding:0 2px}
    </style><button title="Open this PDF in Hover Translate's reader so you can hover words"><img src="${chrome.runtime.getURL('icons/32.png')}" alt="">Read with Hover Translate<span class="x" title="Hide">✕</span></button>`;
    root.querySelector('button').onclick = (e) => { if (e.target.classList.contains('x')) host.remove(); else open(); };
    (document.body || document.documentElement).appendChild(host);
  }

  /* ---------------- settings ---------------- */

  function isActive() {
    return settings.enabled && !(settings.disabledSites || []).includes(location.hostname);
  }

  chrome.storage.sync.get('settings').then((r) => { settings = C.normalizeSettings(r.settings); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.settings) {
      settings = C.normalizeSettings(changes.settings.newValue);
      tCache.clear(); aCache.clear(); langCache.clear();
      if (!isActive()) reset();
    }
  });

  /* ---------------- background calls ---------------- */

  async function ask(msg) {
    const r = await chrome.runtime.sendMessage(msg);
    if (!r || !r.ok) throw new Error((r && r.error) || 'no response');
    return r;
  }

  function translate(text, sl) {
    const key = sl + '|' + settings.nativeLang + '|' + text;
    if (!tCache.has(key)) {
      const p = ask({ type: 'translate', text, sl, tl: settings.nativeLang }).then((r) => r.result);
      p.catch(() => tCache.delete(key));
      tCache.set(key, p);
    }
    return tCache.get(key);
  }

  function detectLang(index) {
    const sample = index.text.slice(0, 400);
    if (!langCache.has(sample)) {
      langCache.set(sample, ask({ type: 'detect', text: sample }).then((r) => r.lang).catch(() => null));
    }
    return langCache.get(sample);
  }

  /** AI analysis of one sentence; batches the paragraph's uncached sentences into one request. */
  function analysisFor(index, sentence, sl) {
    if (settings.aiMode === 'off') return Promise.resolve(null);
    const k = (t) => sl + '|' + t;
    if (!aCache.has(k(sentence.text))) {
      const i = index.sentences.indexOf(sentence);
      const batch = index.sentences.slice(Math.max(0, i - 2)).map((s) => s.text)
        .filter((t) => !aCache.has(k(t)) && t.length <= 600).slice(0, 12);
      if (!batch.includes(sentence.text)) batch.unshift(sentence.text);
      const req = ask({ type: 'analyze', sl, tl: settings.nativeLang, sentences: batch }).then((r) => r.analyses);
      batch.forEach((t, j) => {
        const p = req.then((a) => a[j]);
        p.catch(() => aCache.delete(k(t)));
        aCache.set(k(t), p);
      });
    }
    return aCache.get(k(sentence.text));
  }

  /* ---------------- DOM text indexing ---------------- */

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'CODE', 'PRE', 'SVG', 'MATH']);

  function isInline(el) {
    const d = getComputedStyle(el).display;
    return d.startsWith('inline') || d === 'contents' || d === 'ruby';
  }

  function blockOf(node) {
    let el = node.nodeType === 1 ? node : node.parentElement;
    // In the PDF reader every line is its own positioned span: the page's text layer is the block.
    const layer = el && el.closest && el.closest('.textLayer');
    if (layer) return layer;
    while (el && el !== document.body && isInline(el)) el = el.parentElement;
    return el || document.body;
  }

  function skippable(el) {
    for (let e = el; e; e = e.parentElement) {
      if (SKIP_TAGS.has(e.tagName) || e.isContentEditable || e.id === 'iht-host' || e.hasAttribute('data-iht-ignore')) return true;
    }
    return false;
  }

  function guessLang(block) {
    if (blockLang.has(block)) return blockLang.get(block);
    const tagged = block.closest('[lang]');
    const l = tagged && C.baseLang(tagged.getAttribute('lang'));
    return l && l !== settings.nativeLang ? l : settings.learning[0];
  }

  const indexCache = new WeakMap();

  /** Index of a block, reused while its text and language are unchanged (hit-testing runs on every mouse move). */
  function indexOf(block) {
    const lang = guessLang(block);
    const sig = block.textContent.length;
    const hit = indexCache.get(block);
    if (hit && hit.sig === sig && hit.index.lang === lang && hit.index.segs.every((s) => s.node.isConnected)) return hit.index;
    const index = isPdfLayer(block) ? buildPdfIndex(block, lang) : buildIndex(block);
    indexCache.set(block, { sig, index });
    return index;
  }

  /**
   * A PDF page's text layer: spans positioned line by line, with <br> at line ends.
   * Lines join with a space; a vertical gap bigger than a line starts a new paragraph.
   */
  function buildPdfIndex(layer, lang) {
    const segs = [];
    let text = '';
    let eol = false;
    let prevRect = null;
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeType === 1) { if (n.tagName === 'BR') eol = true; continue; }
      if (!n.nodeValue) continue;
      const rect = n.parentElement.getBoundingClientRect();
      if (prevRect) {
        const lineH = Math.max(4, Math.min(prevRect.height, rect.height));
        const sizeJump = Math.abs(prevRect.height - rect.height) > 0.3 * Math.max(prevRect.height, rect.height); // heading ↔ body
        if (sizeJump || rect.top - prevRect.bottom > lineH * 0.8 || rect.top < prevRect.top - lineH * 2) text += '\n'; // paragraph or column break
        else if (eol && !/\s$/.test(text) && !/^\s/.test(n.nodeValue)) text += ' ';
      }
      eol = false;
      prevRect = rect;
      segs.push({ node: n, start: text.length, end: text.length + n.nodeValue.length });
      text += n.nodeValue;
      if (text.length > 40000) break;
    }
    return { block: layer, text, segs, lang, pdf: true, sentences: C.splitSentences(text, lang) };
  }

  /** Concatenate the text under a block, remembering which node each offset came from. */
  function buildIndex(block) {
    const segs = [];
    let text = '';
    let prevBlock = null;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (skippable(n.parentElement) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const b = blockOf(n);
      if (prevBlock && b !== prevBlock) text += '\n'; // paragraph break between nested blocks
      prevBlock = b;
      segs.push({ node: n, start: text.length, end: text.length + n.nodeValue.length });
      text += n.nodeValue;
      if (text.length > 20000) break;
    }
    const lang = guessLang(block);
    return { block, text, segs, lang, sentences: C.splitSentences(text, lang) };
  }

  function rangeFor(index, start, end) {
    let sNode, sOff, eNode, eOff;
    for (const s of index.segs) {
      if (!sNode && start >= s.start && start <= s.end) { sNode = s.node; sOff = start - s.start; }
      if (end >= s.start && end <= s.end) { eNode = s.node; eOff = end - s.start; if (sNode) break; }
    }
    if (!sNode || !eNode) return null;
    const r = document.createRange();
    r.setStart(sNode, sOff);
    r.setEnd(eNode, eOff);
    return r;
  }

  function caretAt(x, y) {
    if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      return p && { node: p.offsetNode, offset: p.offset };
    }
    if (document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(x, y);
      return r && { node: r.startContainer, offset: r.startOffset };
    }
    return null;
  }

  function rectsContain(range, x, y, pad = 2) {
    for (const r of range.getClientRects()) {
      if (x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad) return true;
    }
    return false;
  }

  /** What word/sentence is under the pointer? */
  function hitTest(x, y) {
    const c = caretAt(x, y);
    if (!c || !c.node || c.node.nodeType !== Node.TEXT_NODE) return null;
    if (skippable(c.node.parentElement)) return null;
    const block = blockOf(c.node);
    if (blockLang.get(block) === settings.nativeLang) return null; // already in your language
    const index = indexOf(block);
    const seg = index.segs.find((s) => s.node === c.node);
    if (!seg) return null;
    const offset = seg.start + c.offset;
    // caret may sit just after the last char of the word
    const word = C.findWordAt(index.text, offset, index.lang) || C.findWordAt(index.text, offset - 1, index.lang);
    if (!word) return null;
    const wordRange = rangeFor(index, word.start, word.end);
    if (!wordRange || !rectsContain(wordRange, x, y)) return null;
    const sentence = C.sentenceAt(index.sentences, word.start);
    if (!sentence) return null;
    const sentWords = C.words(sentence.text, index.lang);
    const wi = sentWords.findIndex((w) => w.start + sentence.start === word.start);
    return {
      index, word, sentence, wordRange, sentWords, wi,
      sentenceRange: rangeFor(index, sentence.start, sentence.end),
      relPos: sentWords.length > 1 ? Math.max(0, wi) / (sentWords.length - 1) : 0,
    };
  }

  /* ---------------- highlights ---------------- */

  function ensureStyle() {
    if (document.getElementById('iht-style')) return;
    const st = document.createElement('style');
    st.id = 'iht-style';
    st.textContent = `
      ::highlight(iht-word){background-color:rgba(255,200,0,.45);}
      ::highlight(iht-sentence){text-decoration:underline dotted rgba(0,120,255,.6);}
      ::highlight(iht-swap){background-color:rgba(80,200,120,.28);}`;
    (document.head || document.documentElement).appendChild(st);
  }

  function setHL(name, range) {
    if (!HL) return;
    if (range) { ensureStyle(); CSS.highlights.set(name, new Highlight(range)); }
    else CSS.highlights.delete(name);
  }

  /* ---------------- card UI ---------------- */

  function ensureCard() {
    if (card && card.host.isConnected) return card;
    const host = document.createElement('div');
    host.id = 'iht-host';
    host.style.cssText = 'position:fixed;top:0;left:0;z-index:2147483647;pointer-events:none;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      .box{position:fixed;max-width:380px;min-width:150px;font:14px/1.4 system-ui,-apple-system,Segoe UI,sans-serif;
        background:#fffdf6;color:#1d1d1f;border:1px solid #e6dcc0;border-radius:10px;padding:8px 11px;
        box-shadow:0 6px 24px rgba(0,0,0,.18);display:none;text-align:start}
      .hd{display:flex;gap:6px;align-items:baseline;flex-wrap:wrap}
      .src{font-style:italic;color:#7a6a3a}
      .arrow{color:#aaa}
      .gloss{font-weight:650;font-size:15px}
      .approx{color:#b3a77f;font-weight:400;margin-right:1px}
      .meta{color:#666;font-size:12px;margin-top:2px}
      .meta b{font-weight:500;color:#999}
      .lemma{font-weight:600;color:#7a6a3a}
      .note{color:#555;font-size:12.5px;margin-top:3px}
      .tag{display:inline-block;font-size:10.5px;padding:0 5px;border-radius:6px;background:#efe6c9;color:#6b5a26;margin-left:4px;vertical-align:1px}
      .sent{margin-top:6px;padding-top:6px;border-top:1px solid #eee5cc;color:#333}
      .sent.big{margin:0;padding:2px 0;border:0;font-size:16px;color:#1d1d1f}
      mark{background:rgba(255,200,0,.5);color:inherit;border-radius:3px;padding:0 1px}
      .ft{margin-top:5px;font-size:11px;color:#a59c84;display:flex;justify-content:space-between;gap:8px}
      .saved{color:#2a8a4a;font-weight:600}
      .err{color:#b00}
      .loading{color:#999}
      @media (prefers-color-scheme: dark){
        .box{background:#25231e;color:#eee;border-color:#4a4434}
        .src,.lemma{color:#d9c48a}.sent{color:#ddd;border-color:#3d382b}.meta,.note{color:#aaa}
        .tag{background:#3d382b;color:#d9c48a}
      }</style><div class="box" role="tooltip"></div>`;
    document.documentElement.appendChild(host);
    card = { host, root, box: root.querySelector('.box') };
    return card;
  }

  function placeCard(rect) {
    const { box } = ensureCard();
    box.style.display = 'block';
    box.style.left = '0px'; box.style.top = '0px';
    const w = box.offsetWidth, h = box.offsetHeight;
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - w - 8);
    let top = rect.bottom + 8;
    if (top + h > window.innerHeight - 8) top = Math.max(8, rect.top - h - 8);
    box.style.left = left + 'px';
    box.style.top = top + 'px';
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function dir(lang) { return C.isRtl(lang) ? 'rtl' : 'ltr'; }

  function renderCard(html, rect) {
    ensureCard().box.innerHTML = html;
    placeCard(rect);
  }

  function hideCard() {
    if (card) card.box.style.display = 'none';
    cardData = null;
  }

  function footer(status) {
    const k = settings.swapKey === 'Alt' ? (navigator.platform.startsWith('Mac') ? '⌥' : 'Alt') : settings.swapKey;
    return `<div class="ft"><span>hold ${esc(k)}: swap sentence · S: save</span><span class="status">${status || ''}</span></div>`;
  }

  /* ---------------- hover flow ---------------- */

  function sameHit(a, b) {
    return a && b && a.index.block === b.index.block && a.word.start === b.word.start && a.word.word === b.word.word;
  }

  function clearHover() {
    clearTimeout(showTimer);
    current = null;
    setHL('iht-word', null);
    setHL('iht-sentence', null);
    hideCard();
  }

  function reset() {
    restoreSwap();
    selectionMode = false;
    clearHover();
  }

  function process() {
    rafPending = false;
    if (swapped) {
      if (!rectsContain(swapped.range, pointer.x, pointer.y, 6)) restoreSwap();
      return;
    }
    if (!isActive() || selectionMode) return;
    const hit = hitTest(pointer.x, pointer.y);
    if (!hit) { if (current) clearHover(); return; }
    if (sameHit(hit, current)) return;
    clearHover();
    current = hit;
    if (settings.trigger === 'modifier' && !shiftHeld) return;
    showTimer = setTimeout(() => showFor(hit), settings.hoverDelay);
  }

  async function showFor(hit) {
    if (!sameHit(hit, current)) return;

    // Which language is this paragraph in? (cached per paragraph)
    const detected = await detectLang(hit.index);
    if (!sameHit(hit, current)) return;
    if (detected) {
      blockLang.set(hit.index.block, detected);
      if (detected === settings.nativeLang) { clearHover(); return; }
      if (detected !== hit.index.lang) { current = null; schedule(); return; } // re-segment in the right language
    }
    const sl = hit.index.lang;

    setHL('iht-word', hit.wordRange);
    setHL('iht-sentence', hit.sentenceRange);
    const raw = hit.word.word;
    renderCard(`<div class="hd"><span class="src" dir="${dir(sl)}">${esc(raw)}</span><span class="loading">…</span></div>`,
      hit.wordRange.getBoundingClientRect());

    // Prefetch the rest of the paragraph so neighbouring words are instant.
    hit.index.sentences.slice(0, 12).forEach((s) => translate(s.text, sl).catch(() => {}));
    const aiP = analysisFor(hit.index, hit.sentence, sl);
    aiP.catch(() => {});

    const isSentenceStart = hit.word.start === hit.sentence.start;
    const query = C.contentPart(raw, sl);
    let wordRes, sentRes;
    try {
      [wordRes, sentRes] = await Promise.all([
        translate(isSentenceStart ? query.toLowerCase() : query, sl),
        translate(hit.sentence.text, sl),
      ]);
    } catch (e) {
      // Fast layer failed; AI may still answer.
      if (!sameHit(hit, current)) return;
      wordRes = sentRes = null;
      if (settings.aiMode === 'off') {
        renderCard(`<div class="err">Translation failed: ${esc(e.message)}</div>`, hit.wordRange.getBoundingClientRect());
        return;
      }
    }
    if (!sameHit(hit, current)) return;

    if (sentRes) {
      const unchanged = C.norm(sentRes.translation).trim() === C.norm(hit.sentence.text).trim()
        && C.norm(wordRes.translation) === C.norm(query);
      if (unchanged) { hideCard(); return; }
      renderHeuristic(hit, sl, wordRes, sentRes, settings.aiMode !== 'off' ? 'refining…' : '');
    }

    if (settings.aiMode === 'off') return;
    let analysis = null, aiErr = null;
    try { analysis = await aiP; } catch (e) { aiErr = e; }
    if (!sameHit(hit, current)) return;
    const link = analysis && analysis.links.find((l) => l.src.includes(hit.wi));
    if (analysis && link) renderAI(hit, sl, analysis, link);
    else if (sentRes) setStatus(aiErr ? `<span title="${esc(aiErr.message)}">AI unavailable</span>` : '');
    else renderCard(`<div class="err">Translation failed${aiErr ? ': ' + esc(aiErr.message) : ''}</div>`, hit.wordRange.getBoundingClientRect());
  }

  function setStatus(html) {
    const el = card && card.root.querySelector('.status');
    if (el) el.innerHTML = html;
  }

  function markSentence(translation, start, end) {
    if (start < 0) return esc(translation);
    return esc(translation.slice(0, start)) + '<mark>' + esc(translation.slice(start, end)) + '</mark>' + esc(translation.slice(end));
  }

  function renderHeuristic(hit, sl, wordRes, sentRes, status) {
    const tl = settings.nativeLang;
    const raw = hit.word.word;
    const candidates = [wordRes.translation, ...wordRes.alternatives];
    const aligned = C.alignWord(candidates, sentRes.translation, hit.relPos, tl);
    const gloss = aligned ? aligned.text : wordRes.translation;

    const meta = [];
    if (wordRes.byPos && wordRes.byPos.length) {
      for (const g of wordRes.byPos.slice(0, 2)) meta.push(`<b>${esc(g.pos)}</b> ${esc(g.terms.slice(0, 4).join(', '))}`);
    } else if (aligned && C.norm(wordRes.translation) !== C.norm(aligned.text)) {
      meta.push(`<b>also</b> ${esc(wordRes.translation)}`);
    }

    cardData = { word: raw, gloss, lemma: '', sentence: hit.sentence.text, translation: sentRes.translation, sl, tl };
    renderCard(
      `<div class="hd"><span class="src" dir="${dir(sl)}">${esc(raw)}</span><span class="arrow">→</span>` +
      `<span class="gloss" dir="${dir(tl)}"><span class="approx" title="best guess">≈</span>${esc(gloss)}</span></div>` +
      (meta.length ? `<div class="meta">${meta.join(' · ')}</div>` : '') +
      `<div class="sent" dir="${dir(tl)}">${aligned ? markSentence(sentRes.translation, aligned.start, aligned.end) : esc(sentRes.translation)}</div>` +
      footer(status),
      hit.wordRange.getBoundingClientRect(),
    );
  }

  function renderAI(hit, sl, analysis, link) {
    const tl = settings.nativeLang;
    const isGroup = link.src.length > 1;
    const srcText = isGroup
      ? hit.sentence.text.slice(hit.sentWords[link.src[0]].start, hit.sentWords[link.src[link.src.length - 1]].end)
      : hit.word.word;
    if (isGroup) {
      const s = hit.sentence.start;
      setHL('iht-word', rangeFor(hit.index, s + hit.sentWords[link.src[0]].start, s + hit.sentWords[link.src[link.src.length - 1]].end));
    }
    const gloss = link.text || '—';
    const meta = [];
    if (link.lemma && C.norm(link.lemma) !== C.norm(srcText)) meta.push(`<span class="lemma" dir="${dir(sl)}">${esc(link.lemma)}</span>`);
    if (link.pos && !(isGroup && link.pos === 'idiom')) meta.push(esc(link.pos));

    cardData = { word: srcText, gloss, lemma: link.lemma, sentence: hit.sentence.text, translation: analysis.translation, sl, tl };
    renderCard(
      `<div class="hd"><span class="src" dir="${dir(sl)}">${esc(srcText)}</span><span class="arrow">→</span>` +
      `<span class="gloss" dir="${dir(tl)}">${esc(gloss)}</span>${isGroup && link.pos === 'idiom' ? '<span class="tag">idiom</span>' : ''}</div>` +
      (meta.length ? `<div class="meta">${meta.join(' · ')}</div>` : '') +
      (link.note ? `<div class="note" dir="${dir(tl)}">${esc(link.note)}</div>` : '') +
      `<div class="sent" dir="${dir(tl)}">${markSentence(analysis.translation, link.start, link.end)}</div>` +
      footer('<span title="AI analysis">✦ AI</span>'),
      hit.wordRange.getBoundingClientRect(),
    );
  }

  /* ---------------- inline sentence swap ---------------- */

  async function swapSentence(hit) {
    const sl = hit.index.lang;
    let translation;
    try {
      const a = settings.aiMode !== 'off' ? await analysisFor(hit.index, hit.sentence, sl).catch(() => null) : null;
      translation = a ? a.translation : (await translate(hit.sentence.text, sl)).translation;
    } catch (_) { return; }
    if (!sameHit(hit, current) || swapped) return;
    const { index, sentence } = hit;
    if (index.pdf) {
      // PDF text is drawn on a canvas; the text layer is invisible, so show the sentence in a card instead.
      swapped = { saved: [], range: hit.sentenceRange, card: true };
      setHL('iht-word', null);
      setHL('iht-swap', hit.sentenceRange);
      renderCard(`<div class="sent big" dir="${dir(settings.nativeLang)}">${esc(translation)}</div>`, hit.sentenceRange.getBoundingClientRect());
      return;
    }
    const saved = [];
    let first = null;
    for (const s of index.segs) {
      if (s.end <= sentence.start || s.start >= sentence.end) continue;
      const val = s.node.nodeValue;
      const a = Math.max(sentence.start, s.start) - s.start;
      const b = Math.min(sentence.end, s.end) - s.start;
      const next = first ? val.slice(0, a) + val.slice(b) : val.slice(0, a) + translation + val.slice(b);
      if (!first) first = { node: s.node, start: a };
      saved.push({ node: s.node, original: val, replaced: next });
      s.node.nodeValue = next;
    }
    if (!first) return;
    const range = document.createRange();
    range.setStart(first.node, first.start);
    range.setEnd(first.node, first.start + translation.length);
    swapped = { saved, range };
    hideCard();
    setHL('iht-word', null);
    setHL('iht-sentence', null);
    setHL('iht-swap', range);
  }

  function restoreSwap() {
    if (!swapped) return;
    for (const s of swapped.saved) {
      // Only restore if the page hasn't rewritten the node itself meanwhile.
      if (s.node.nodeValue === s.replaced) s.node.nodeValue = s.original;
    }
    if (swapped.card) hideCard();
    swapped = null;
    setHL('iht-swap', null);
    current = null;
    schedule();
  }

  /* ---------------- selection translation ---------------- */

  async function translateSelection() {
    const sel = window.getSelection();
    const text = sel && sel.toString().trim();
    if (!text || text.length > 500 || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    const anc = range.commonAncestorContainer;
    if (skippable(anc.nodeType === 1 ? anc : anc.parentElement)) return;
    selectionMode = true;
    clearHover();
    const rect = range.getBoundingClientRect();
    renderCard(`<div class="loading">…</div>`, rect);
    try {
      const block = blockOf(anc);
      const sl = blockLang.get(block) || (await ask({ type: 'detect', text }).then((r) => r.lang).catch(() => null)) || guessLang(block);
      if (sl === settings.nativeLang) { selectionMode = false; hideCard(); return; }
      const r = await translate(text, sl);
      if (!selectionMode) return;
      cardData = { word: text, gloss: r.translation, lemma: '', sentence: text, translation: r.translation, sl, tl: settings.nativeLang };
      renderCard(`<div class="hd"><span class="src" dir="${dir(sl)}">${esc(text)}</span></div>` +
        `<div class="sent" dir="${dir(settings.nativeLang)}">${esc(r.translation)}</div>` +
        `<div class="ft"><span>S: save · Esc: close</span></div>`, rect);
    } catch (e) {
      renderCard(`<div class="err">Translation failed: ${esc(e.message)}</div>`, rect);
    }
  }

  /* ---------------- vocabulary ---------------- */

  async function saveCurrent() {
    if (!cardData) return;
    const entry = { ...cardData, url: location.href, savedAt: new Date().toISOString() };
    const { vocab = [] } = await chrome.storage.local.get('vocab');
    if (!vocab.some((v) => v.word === entry.word && v.sentence === entry.sentence)) vocab.push(entry);
    await chrome.storage.local.set({ vocab });
    const ft = card && card.root.querySelector('.ft');
    if (ft) ft.innerHTML = '<span class="saved">★ saved to vocabulary</span>';
  }

  /* ---------------- PDFs ---------------- */

  function isPdfLayer(el) { return !!(el && el.classList && el.classList.contains('textLayer')); }

  /* ---------------- events ---------------- */

  function schedule() {
    if (!rafPending) { rafPending = true; requestAnimationFrame(process); }
  }

  function typingTarget(t) {
    return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  }

  document.addEventListener('mousemove', (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    shiftHeld = e.shiftKey;
    schedule();
  }, { passive: true, capture: true });

  document.addEventListener('mousedown', () => { if (selectionMode) { selectionMode = false; hideCard(); } }, true);
  document.addEventListener('mouseup', (e) => {
    if (!isActive() || e.button !== 0) return;
    setTimeout(translateSelection, 0);
  }, true);

  window.addEventListener('keydown', (e) => {
    if (!isActive()) return;
    if (e.key === settings.swapKey) {
      if (settings.swapKey === 'Alt') e.preventDefault();
      if (!e.repeat && current && !swapped) swapSentence(current);
      return;
    }
    if (e.key === 'Shift' && settings.trigger === 'modifier') { shiftHeld = true; current = null; schedule(); return; }
    if (e.key === 'Escape') { reset(); return; }
    if ((e.key === 's' || e.key === 'S') && cardData && !typingTarget(e.target) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      saveCurrent();
    }
  }, true);

  window.addEventListener('keyup', (e) => {
    if (e.key === settings.swapKey) {
      if (settings.swapKey === 'Alt') e.preventDefault(); // stop Firefox/Windows menu bar
      restoreSwap();
    }
    if (e.key === 'Shift') shiftHeld = false;
  }, true);

  window.addEventListener('blur', reset);
  window.addEventListener('scroll', () => { if (card && card.box.style.display !== 'none' && !selectionMode) clearHover(); }, { passive: true, capture: true });
})();
