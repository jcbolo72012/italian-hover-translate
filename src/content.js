/* Content script: hover a word -> contextual gloss; hold Alt -> swap sentence inline. */
(() => {
  'use strict';
  if (window.__ihtLoaded) return;
  window.__ihtLoaded = true;

  const C = globalThis.IHT;
  const HL = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight === 'function';

  let settings = {
    enabled: true, sourceLang: 'it', targetLang: 'en', trigger: 'hover',
    hoverDelay: 250, swapKey: 'Alt', disabledSites: [],
  };
  let pointer = { x: -1, y: -1 };
  let rafPending = false;
  let current = null; // the hovered hit
  let showTimer = null;
  let swapped = null; // { saved: [...], range }
  let card = null; // { host, root, box }
  let cardData = null; // what the visible card shows (for saving)
  let selectionMode = false;
  let shiftHeld = false;
  const pageCache = new Map();

  /* ---------------- settings ---------------- */

  function isActive() {
    return settings.enabled && !(settings.disabledSites || []).includes(location.hostname);
  }

  chrome.storage.sync.get('settings').then((r) => { settings = { ...settings, ...(r.settings || {}) }; });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.settings) {
      settings = { ...settings, ...(changes.settings.newValue || {}) };
      pageCache.clear();
      if (!isActive()) reset();
    }
  });

  /* ---------------- translation ---------------- */

  function translate(text) {
    const key = settings.sourceLang + '|' + settings.targetLang + '|' + text;
    if (!pageCache.has(key)) {
      const p = chrome.runtime.sendMessage({ type: 'translate', text }).then((r) => {
        if (!r || !r.ok) throw new Error((r && r.error) || 'no response');
        return r.result;
      });
      p.catch(() => pageCache.delete(key));
      pageCache.set(key, p);
    }
    return pageCache.get(key);
  }

  /* ---------------- DOM text indexing ---------------- */

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'CODE', 'PRE', 'SVG', 'MATH']);

  function isInline(el) {
    const d = getComputedStyle(el).display;
    return d.startsWith('inline') || d === 'contents' || d === 'ruby';
  }

  function blockOf(node) {
    let el = node.nodeType === 1 ? node : node.parentElement;
    while (el && el !== document.body && isInline(el)) el = el.parentElement;
    return el || document.body;
  }

  function skippable(el) {
    for (let e = el; e; e = e.parentElement) {
      if (SKIP_TAGS.has(e.tagName) || e.isContentEditable || e.id === 'iht-host') return true;
    }
    return false;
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
    return { block, text, segs, sentences: C.splitSentences(text, settings.sourceLang) };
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
    const index = buildIndex(block);
    const seg = index.segs.find((s) => s.node === c.node);
    if (!seg) return null;
    let offset = seg.start + c.offset;
    // caret may sit just after the last char of the word
    let word = C.findWordAt(index.text, offset) || C.findWordAt(index.text, offset - 1);
    if (!word) return null;
    const wordRange = rangeFor(index, word.start, word.end);
    if (!wordRange || !rectsContain(wordRange, x, y)) return null;
    const sentence = C.sentenceAt(index.sentences, word.start);
    if (!sentence) return null;
    const sentWords = C.words(sentence.text);
    const wi = sentWords.findIndex((w) => w.start + sentence.start === word.start);
    return {
      index, word, sentence, wordRange,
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
      .box{position:fixed;max-width:360px;min-width:140px;font:14px/1.4 system-ui,-apple-system,Segoe UI,sans-serif;
        background:#fffdf6;color:#1d1d1f;border:1px solid #e6dcc0;border-radius:10px;padding:8px 11px;
        box-shadow:0 6px 24px rgba(0,0,0,.18);display:none;}
      .hd{display:flex;gap:6px;align-items:baseline;flex-wrap:wrap}
      .src{font-style:italic;color:#7a6a3a}
      .arrow{color:#aaa}
      .gloss{font-weight:650;font-size:15px}
      .alts{color:#666;font-size:12px;margin-top:2px}
      .alts b{font-weight:500;color:#999}
      .sent{margin-top:6px;padding-top:6px;border-top:1px solid #eee5cc;color:#333}
      mark{background:rgba(255,200,0,.5);color:inherit;border-radius:3px;padding:0 1px}
      .ft{margin-top:5px;font-size:11px;color:#a59c84}
      .saved{color:#2a8a4a;font-weight:600}
      .err{color:#b00}
      .loading{color:#999}
      @media (prefers-color-scheme: dark){
        .box{background:#25231e;color:#eee;border-color:#4a4434}
        .src{color:#d9c48a}.sent{color:#ddd;border-color:#3d382b}.alts{color:#aaa}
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
    let left = Math.min(Math.max(8, rect.left), window.innerWidth - w - 8);
    let top = rect.bottom + 8;
    if (top + h > window.innerHeight - 8) top = Math.max(8, rect.top - h - 8);
    box.style.left = left + 'px';
    box.style.top = top + 'px';
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function renderCard(html, rect) {
    ensureCard().box.innerHTML = html;
    placeCard(rect);
  }

  function hideCard() {
    if (card) card.box.style.display = 'none';
    cardData = null;
  }

  function footer() {
    const k = settings.swapKey === 'Alt' ? (navigator.platform.startsWith('Mac') ? '⌥' : 'Alt') : settings.swapKey;
    return `<div class="ft">hold ${esc(k)}: swap sentence · S: save word</div>`;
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
    setHL('iht-word', hit.wordRange);
    setHL('iht-sentence', hit.sentenceRange);
    const rect = hit.wordRange.getBoundingClientRect();
    const raw = hit.word.word;
    renderCard(`<div class="hd"><span class="src">${esc(raw)}</span><span class="loading">…</span></div>`, rect);

    // Prefetch the rest of the paragraph so neighbouring words are instant (the cache idea).
    hit.index.sentences.slice(0, 12).forEach((s) => translate(s.text).catch(() => {}));

    const isSentenceStart = hit.word.start === hit.sentence.start;
    const query = C.contentPart(raw);
    let wordRes, sentRes;
    try {
      [wordRes, sentRes] = await Promise.all([
        translate(isSentenceStart ? query.toLowerCase() : query),
        translate(hit.sentence.text),
      ]);
    } catch (e) {
      if (sameHit(hit, current)) renderCard(`<div class="err">Translation failed: ${esc(e.message)}</div>`, rect);
      return;
    }
    if (!sameHit(hit, current)) return;

    const unchanged = C.norm(sentRes.translation).trim() === C.norm(hit.sentence.text).trim()
      && C.norm(wordRes.translation) === C.norm(query);
    if (unchanged || (sentRes.detected && sentRes.detected === settings.targetLang)) { hideCard(); return; }

    const candidates = [wordRes.translation, ...wordRes.alternatives];
    const aligned = C.alignWord(candidates, sentRes.translation, hit.relPos);
    const gloss = aligned ? aligned.text : wordRes.translation;

    let sentHtml = esc(sentRes.translation);
    if (aligned) {
      const t = sentRes.translation;
      sentHtml = esc(t.slice(0, aligned.start)) + '<mark>' + esc(aligned.text) + '</mark>' + esc(t.slice(aligned.end));
    }

    const altBits = [];
    if (wordRes.byPos && wordRes.byPos.length) {
      for (const g of wordRes.byPos.slice(0, 2)) altBits.push(`<b>${esc(g.pos)}</b> ${esc(g.terms.slice(0, 4).join(', '))}`);
    } else if (aligned && C.norm(wordRes.translation) !== C.norm(aligned.text)) {
      altBits.push(`<b>also</b> ${esc(wordRes.translation)}`);
    }

    cardData = { word: raw, gloss, sentence: hit.sentence.text, translation: sentRes.translation };
    renderCard(
      `<div class="hd"><span class="src">${esc(raw)}</span><span class="arrow">→</span><span class="gloss">${esc(gloss)}</span></div>` +
      (altBits.length ? `<div class="alts">${altBits.join(' · ')}</div>` : '') +
      `<div class="sent">${sentHtml}</div>` + footer(),
      hit.wordRange.getBoundingClientRect(),
    );
  }

  /* ---------------- inline sentence swap ---------------- */

  async function swapSentence(hit) {
    let res;
    try { res = await translate(hit.sentence.text); } catch (_) { return; }
    if (!sameHit(hit, current) || swapped) return;
    const { index, sentence } = hit;
    const saved = [];
    let first = null;
    for (const s of index.segs) {
      if (s.end <= sentence.start || s.start >= sentence.end) continue;
      const val = s.node.nodeValue;
      const a = Math.max(sentence.start, s.start) - s.start;
      const b = Math.min(sentence.end, s.end) - s.start;
      const next = first ? val.slice(0, a) + val.slice(b) : val.slice(0, a) + res.translation + val.slice(b);
      if (!first) first = { node: s.node, start: a };
      saved.push({ node: s.node, original: val, replaced: next });
      s.node.nodeValue = next;
    }
    if (!first) return;
    const range = document.createRange();
    range.setStart(first.node, first.start);
    range.setEnd(first.node, first.start + res.translation.length);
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
    if (skippable(range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement)) return;
    selectionMode = true;
    clearHover();
    const rect = range.getBoundingClientRect();
    renderCard(`<div class="loading">…</div>`, rect);
    try {
      const r = await translate(text);
      if (!selectionMode) return;
      cardData = { word: text, gloss: r.translation, sentence: text, translation: r.translation };
      renderCard(`<div class="hd"><span class="src">${esc(text)}</span></div><div class="sent">${esc(r.translation)}</div>` +
        `<div class="ft">S: save · Esc: close</div>`, rect);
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

  // Exposed for the end-to-end tests.
  window.addEventListener('iht-test-state', () => {
    document.documentElement.dataset.ihtSwapped = swapped ? '1' : '0';
  });
})();
