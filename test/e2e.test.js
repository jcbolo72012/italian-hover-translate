/*
 * End-to-end test: loads the unpacked extension into Chromium, uses the
 * offline "mock" translation provider, and drives real mouse/keyboard input.
 * Set CHROMIUM_PATH to use a specific Chromium build (branded Chrome can't load
 * unpacked extensions from the command line).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { chromium } = require('playwright');

const EXT = path.resolve(__dirname, '../src');
const PAGE = `<!doctype html><html lang="it"><meta charset="utf-8"><body style="font:20px serif;padding:40px">
<p id="p1">Il gatto dorme. Il cane corre nel parco!</p>
<p id="p2">La <b>casa</b> è bella.</p>
<p id="p3">Bevo un bicchiere dell'acqua fresca.</p>
<p id="p4">In bocca al lupo per domani!</p>
<p id="en">The cat is sleeping and the dog is running.</p>
</body></html>`;

let server, ctx, sw, page, base, extId;

const SETTINGS = { enabled: true, onboarded: true, nativeLang: 'en', learning: ['it'], trigger: 'hover', hoverDelay: 50, swapKey: 'Alt', fastProvider: 'mock', aiMode: 'off', disabledSites: [] };
async function setSettings(patch) {
  await sw.evaluate((p) => chrome.storage.sync.set({ settings: p }), { ...SETTINGS, ...patch });
  await page.waitForTimeout(100);
}

async function wordPoint(id, word) {
  return page.evaluate(([id, word]) => {
    const el = document.getElementById(id);
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.nodeValue.indexOf(word);
      if (i >= 0) {
        const r = document.createRange();
        r.setStart(n, i); r.setEnd(n, i + word.length);
        const b = r.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      }
    }
    throw new Error('word not found ' + word);
  }, [id, word]);
}

async function hover(id, word) {
  await page.mouse.move(5, 5);
  const p = await wordPoint(id, word);
  await page.mouse.move(p.x, p.y, { steps: 3 });
}

async function cardText() {
  return page.evaluate(() => {
    const host = document.getElementById('iht-host');
    const box = host && host.shadowRoot.querySelector('.box');
    return box && box.style.display !== 'none' ? box.innerText : '';
  });
}

async function waitCard(re) {
  for (let i = 0; i < 50; i++) {
    const t = await cardText();
    if (re.test(t)) return t;
    await page.waitForTimeout(50);
  }
  throw new Error('card never matched ' + re + '; last: ' + (await cardText()));
}

test.before(async () => {
  const pdfBytes = fs.readFileSync(path.join(__dirname, 'fixtures/sample-it.pdf'));
  server = http.createServer((req, res) => {
    if (req.url.startsWith('/doc.pdf')) { res.setHeader('content-type', 'application/pdf'); return res.end(pdfBytes); }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(PAGE);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iht-'));
  ctx = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    // Playwright's default headless shell can't load extensions; the full Chromium build can.
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  extId = new URL(sw.url()).host;
  await new Promise((r) => setTimeout(r, 800)); // let onInstalled write defaults and open the welcome tab
  page = await ctx.newPage();
  await setSettings({});
  await page.goto(base);
  await page.waitForTimeout(300);
});

test.after(async () => { await ctx?.close(); server?.close(); });

test('hover shows contextual gloss with the aligned word marked', async () => {
  await hover('p1', 'corre');
  const t = await waitCard(/corre\s*→\s*≈?\s*runs/);
  assert.match(t, /The dog runs in the park!/);
  const marked = await page.evaluate(() => document.getElementById('iht-host').shadowRoot.querySelector('mark')?.textContent);
  assert.equal(marked, 'runs');
});

test('the card never blocks hovering the next line beneath it', async () => {
  await hover('p2', 'casa');
  await waitCard(/casa/);
  const pt = await wordPoint('p3', 'acqua'); // p3 sits right under the card
  await page.mouse.move(pt.x, pt.y, { steps: 3 });
  await waitCard(/acqua/);
});

test('word split across inline tags and elisions still resolve', async () => {
  await hover('p2', 'casa');
  await waitCard(/casa\s*→\s*≈?\s*house/);
  await hover('p3', 'acqua');
  await waitCard(/dell'acqua\s*→\s*≈?\s*water/);
});

test('holding Alt swaps the sentence inline and releasing restores it exactly', async () => {
  const before = await page.$eval('#p1', (e) => e.innerHTML);
  await hover('p1', 'cane');
  await waitCard(/cane\s*→\s*≈?\s*dog/);
  await page.keyboard.down('Alt');
  await page.waitForFunction(() => document.getElementById('p1').textContent.includes('The dog runs in the park!'));
  assert.match(await page.$eval('#p1', (e) => e.textContent), /^Il gatto dorme\. The dog runs in the park!$/);
  await page.waitForTimeout(400); // held, not tapped
  await page.keyboard.up('Alt');
  await page.waitForFunction((b) => document.getElementById('p1').innerHTML === b, before);
});

test('tapping Alt keeps the sentence swapped; tapping again restores', async () => {
  const before = await page.$eval('#p1', (e) => e.innerHTML);
  await hover('p1', 'cane');
  await waitCard(/cane\s*→\s*≈?\s*dog/);
  await page.keyboard.press('Alt');
  await page.waitForTimeout(300);
  assert.match(await page.$eval('#p1', (e) => e.textContent), /The dog runs in the park!/);
  await page.mouse.move(5, 5); // a tapped swap survives the pointer leaving
  await page.waitForTimeout(200);
  assert.match(await page.$eval('#p1', (e) => e.textContent), /The dog runs in the park!/);
  await page.keyboard.press('Alt');
  await page.waitForFunction((b) => document.getElementById('p1').innerHTML === b, before);
});

test('card buttons work with the mouse alone: Whole sentence, Save; the card stays while you move onto it', async () => {
  const before = await page.$eval('#p1', (e) => e.innerHTML);
  await hover('p1', 'corre');
  await waitCard(/corre/);
  const box = await page.evaluate(() => { const r = document.getElementById('iht-host').shadowRoot.querySelector('button[data-act=save]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.move(box.x, box.y, { steps: 4 }); // travel from the word onto the card's buttons
  await page.waitForTimeout(400);
  assert.match(await cardText(), /corre/, 'card must stay open while the pointer is on it');
  await page.mouse.click(box.x, box.y);
  await waitCard(/Saved/);
  const vocab = await sw.evaluate(async () => (await chrome.storage.local.get('vocab')).vocab);
  assert.ok(vocab.some((v) => v.word === 'corre'));
  await page.click('#iht-host >> button[data-act=swap]');
  await page.waitForFunction(() => document.getElementById('p1').textContent.includes('The dog runs in the park!'));
  await page.mouse.click(600, 400); // click anywhere restores
  await page.waitForFunction((b) => document.getElementById('p1').innerHTML === b, before);
});

test('pressing S saves the word with its context', async () => {
  await hover('p1', 'gatto');
  await waitCard(/gatto\s*→\s*≈?\s*cat/);
  await page.keyboard.press('s');
  await waitCard(/[Ss]aved/);
  const vocab = await sw.evaluate(async () => (await chrome.storage.local.get('vocab')).vocab);
  const g = vocab.find((v) => v.word === 'gatto');
  assert.equal(g.gloss, 'cat');
  assert.equal(g.sentence, 'Il gatto dorme.');
});

test('first install opens the welcome page', async () => {
  assert.ok(ctx.pages().some((p) => p.url().endsWith('/welcome.html')));
});

test('text already in your language gets no card', async () => {
  await hover('en', 'sleeping');
  await page.waitForTimeout(400);
  assert.equal(await cardText(), '');
});

test('AI analysis upgrades the card with lemma, grammar note and exact match', async () => {
  await setSettings({ aiMode: 'mock' });
  await hover('p1', 'corre');
  const t = await waitCard(/✦ AI/);
  assert.match(t, /corre\s*→\s*runs/);
  assert.doesNotMatch(t, /≈/);
  assert.match(t, /correre/);
  assert.match(t, /verb/);
  assert.match(t, /3rd person singular, present/);
  await hover('p1', 'nel');
  await waitCard(/nel = in \+ il/);
});

test('AI groups idioms and highlights the whole expression', async () => {
  await hover('p4', 'lupo');
  const t = await waitCard(/idiom/);
  assert.match(t, /In bocca al lupo\s*→\s*good luck/);
  const hl = await page.evaluate(() => [...CSS.highlights.get('iht-word')][0].toString());
  assert.equal(hl, 'In bocca al lupo');
  await page.keyboard.press('s');
  await waitCard(/[Ss]aved/);
  const vocab = await sw.evaluate(async () => (await chrome.storage.local.get('vocab')).vocab);
  const e = vocab.find((v) => v.word === 'In bocca al lupo');
  assert.equal(e.gloss, 'good luck');
  assert.equal(e.sl, 'it');
  await setSettings({ aiMode: 'off' });
});

test('welcome page: choose languages and try the sample paragraph', async () => {
  await setSettings({ onboarded: false });
  const w = await ctx.newPage();
  await w.goto(`chrome-extension://${extId}/welcome.html`);
  await w.selectOption('#addLang', 'es');
  await w.waitForFunction(() => document.querySelectorAll('#learning .chip').length === 2);
  let s = await sw.evaluate(async () => (await chrome.storage.sync.get('settings')).settings);
  assert.deepEqual(s.learning, ['it', 'es']);
  assert.match(await w.textContent('#sample'), /In bocca al lupo/);
  // the real hover script runs on the sample
  await w.$eval('#sample', (e) => e.scrollIntoView({ block: 'center' }));
  await w.waitForTimeout(100);
  const p = await w.evaluate(() => {
    const n = document.getElementById('sample').firstChild; const i = n.nodeValue.indexOf('esame');
    const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 5); const b = r.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  });
  await w.mouse.move(p.x, p.y, { steps: 3 });
  await w.waitForFunction(() => /exam/.test(document.getElementById('iht-host')?.shadowRoot.querySelector('.box')?.innerText || ''));
  await w.click('#finish');
  await w.waitForFunction(() => /All set/.test(document.getElementById('doneMsg').textContent));
  s = await sw.evaluate(async () => (await chrome.storage.sync.get('settings')).settings);
  assert.equal(s.onboarded, true);
  await w.close();
  await setSettings({});
});

async function textLayerPoint(p, word) {
  return p.evaluate((word) => {
    const w = document.createTreeWalker(document.querySelector('.textLayer'), NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const i = n.nodeValue.indexOf(word);
      if (i < 0) continue;
      const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + word.length);
      const b = r.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    }
    throw new Error('not in text layer: ' + word);
  }, word);
}

async function pdfCard(p) {
  return p.evaluate(() => { const b = document.getElementById('iht-host')?.shadowRoot.querySelector('.box'); return b && b.style.display !== 'none' ? b.innerText : ''; });
}

test('PDF reader: hover words in a PDF, sentences span lines, Alt shows the sentence', async () => {
  await setSettings({ aiMode: 'mock' });
  const p = await ctx.newPage();
  await p.goto(`chrome-extension://${extId}/pdf/viewer.html?file=${encodeURIComponent(base + 'doc.pdf')}`);
  await p.waitForSelector('.textLayer span');
  await p.waitForTimeout(300);
  let pt = await textLayerPoint(p, 'corre');
  await p.mouse.move(pt.x, pt.y, { steps: 3 });
  await p.waitForFunction(() => /✦ AI/.test(document.getElementById('iht-host')?.shadowRoot.querySelector('.box')?.innerText || ''));
  const t = await pdfCard(p);
  assert.match(t, /corre\s*→\s*runs/);
  assert.match(t, /^On Sunday morning/m, 'heading must not be glued to the first sentence');
  // A sentence that wraps onto the next line is still one sentence.
  pt = await textLayerPoint(p, 'lupo');
  await p.mouse.move(pt.x, pt.y, { steps: 3 });
  await p.waitForFunction(() => /idiom/.test(document.getElementById('iht-host')?.shadowRoot.querySelector('.box')?.innerText || ''));
  assert.match(await pdfCard(p), /bocca al lupo\s*→\s*good luck/i);
  await p.keyboard.down('Alt');
  await p.waitForFunction(() => /good luck/i.test(document.getElementById('iht-host')?.shadowRoot.querySelector('.sent.big')?.textContent || ''));
  await p.waitForTimeout(400);
  await p.keyboard.up('Alt');
  await p.waitForFunction(() => !document.getElementById('iht-host')?.shadowRoot.querySelector('.sent.big') || document.getElementById('iht-host').shadowRoot.querySelector('.box').style.display === 'none');

  // Tap = toggle: the sentence stays after release, and the "Show original" button closes it.
  pt = await textLayerPoint(p, 'corre');
  await p.mouse.move(pt.x, pt.y, { steps: 3 });
  await p.waitForFunction(() => /corre/.test(document.getElementById('iht-host')?.shadowRoot.querySelector('.box')?.innerText || ''));
  await p.keyboard.press('Alt');
  await p.waitForTimeout(500);
  assert.match(await pdfCard(p), /On Sunday morning the dog runs/);
  await p.click('#iht-host >> button[data-act=swap]');
  await p.waitForTimeout(200);
  assert.doesNotMatch(await pdfCard(p), /On Sunday morning the dog runs in the park while/);

  // The button alone, with no keyboard (e.g. Windows, where Chrome keeps Alt for its menu).
  await p.mouse.move(5, 5);
  await p.waitForTimeout(400);
  await p.mouse.move(pt.x, pt.y, { steps: 3 });
  await p.waitForFunction(() => !!document.getElementById('iht-host')?.shadowRoot.querySelector('button[data-act=swap]') &&
    document.getElementById('iht-host').shadowRoot.querySelector('.box').style.display !== 'none' && /corre/.test(document.getElementById('iht-host').shadowRoot.querySelector('.box').innerText));
  await p.click('#iht-host >> button[data-act=swap]');
  await p.waitForFunction(() => /On Sunday morning/.test(document.getElementById('iht-host')?.shadowRoot.querySelector('.sent.big')?.textContent || ''));
  await p.mouse.click(5, 300); // click elsewhere closes it
  await p.waitForTimeout(200);
  assert.equal(await p.evaluate(() => !!document.getElementById('iht-host').shadowRoot.querySelector('.sent.big') && document.getElementById('iht-host').shadowRoot.querySelector('.box').style.display !== 'none'), false);
  await p.close();
  await setSettings({});
});

test('PDF reader opens a local file chosen from the computer', async () => {
  const p = await ctx.newPage();
  await p.goto(`chrome-extension://${extId}/pdf/viewer.html`);
  await p.setInputFiles('#panel input[type=file]', path.join(__dirname, 'fixtures/sample-it.pdf'));
  await p.waitForSelector('.textLayer span');
  assert.equal(await p.textContent('#title'), 'sample-it.pdf');
  await p.close();
});

test('PDF pages offer the reader; "always" mode opens it directly', async () => {
  const p = await ctx.newPage();
  await p.goto(base + 'doc.pdf');
  await p.waitForSelector('#iht-pdf-offer');
  await Promise.all([p.waitForURL(/pdf\/viewer\.html\?file=/), p.click('#iht-pdf-offer button')]);
  await p.waitForSelector('.textLayer span');
  await setSettings({ pdfMode: 'auto' });
  await p.goto(base + 'doc.pdf?again');
  await p.waitForURL(/pdf\/viewer\.html\?file=/);
  await setSettings({ pdfMode: 'off' });
  await p.goto(base + 'doc.pdf?off');
  await p.waitForTimeout(800);
  assert.equal(await p.$('#iht-pdf-offer'), null);
  await p.close();
  await setSettings({});
});

test('disabling the site stops the card', async () => {
  await setSettings({ disabledSites: ['127.0.0.1'] });
  await hover('p1', 'dorme');
  await page.waitForTimeout(400);
  assert.equal(await cardText(), '');
});
