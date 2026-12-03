// Regenerates the Chrome Web Store screenshots (1280x800) and promo tile (440x280)
// using the offline demo providers.  node scripts/store-screenshots.js
const { chromium } = require('playwright');
const http = require('node:http'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const OUT = path.resolve(__dirname, '../docs/store');
const EXT = path.resolve(__dirname, '../src');
const ARTICLE = `<!doctype html><html lang="it"><meta charset="utf-8"><title>La Gazzetta del Quartiere</title>
<body style="margin:0;background:#efe9da;font-family:system-ui,sans-serif">
<div data-iht-ignore style="padding:30px 70px 0"><div id="cap" style="font:700 29px/1.2 system-ui;color:#2b2618"></div>
<div id="sub" style="font:16px system-ui;color:#6b6250;margin-top:8px"></div></div>
<div style="margin:22px 70px;background:#fff;border-radius:14px;box-shadow:0 8px 30px rgba(0,0,0,.08);padding:30px 50px 36px;height:calc(100vh - 160px);box-sizing:border-box">
<div data-iht-ignore style="font:600 13px system-ui;letter-spacing:.12em;color:#b0892a">LA GAZZETTA DEL QUARTIERE</div>
<h1 style="font:700 34px/1.2 Georgia,serif;margin:10px 0 18px;color:#1d1d1f">Una domenica tranquilla</h1>
<div style="font:22px/1.75 Georgia,serif;color:#2a2a2a;max-width:900px">
<p id="a">Domenica mattina il cane corre nel parco mentre il gatto dorme sul divano.</p>
<p id="b">Domani ho l'esame di italiano. La mia amica mi ha scritto: «In bocca al lupo!»</p>
<p id="c">Bevo un bicchiere d'acqua fresca e leggo il giornale.</p>
</div></div></body></html>`;

(async () => {
  const pdfBytes = fs.readFileSync(path.resolve(__dirname, '../test/fixtures/sample-it.pdf'));
  const server = http.createServer((q, r) => {
    if (q.url.startsWith('/doc.pdf')) { r.setHeader('content-type', 'application/pdf'); return r.end(pdfBytes); }
    r.setHeader('content-type', 'text/html; charset=utf-8'); r.end(ARTICLE);
  }).listen(0);
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'shots-')), {
    // 1024x640 at 1.25x = exactly 1280x800, with text and cards 25% larger.
    headless: true, viewport: { width: 1024, height: 640 }, deviceScaleFactor: 1.25,
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  const id = new URL(sw.url()).host;
  await new Promise((r) => setTimeout(r, 800));
  await sw.evaluate(() => chrome.storage.sync.set({ settings: {
    onboarded: true, nativeLang: 'en', learning: ['it'], hoverDelay: 50, fastProvider: 'mock', aiMode: 'mock',
  } }));
  for (const p of ctx.pages()) if (p.url().includes('welcome')) await p.close();

  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const caption = (c, s) => page.evaluate(([c, s]) => { cap.textContent = c; sub.textContent = s; }, [c, s]);
  const hover = async (id, word) => {
    await page.mouse.move(5, 5);
    const pt = await page.evaluate(([id, w]) => {
      const n = document.getElementById(id).firstChild; const i = n.nodeValue.indexOf(w);
      const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + w.length); const b = r.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    }, [id, word]);
    await page.mouse.move(pt.x, pt.y, { steps: 3 });
    await page.waitForTimeout(900);
  };

  await caption('Hover a word. See what it means in this sentence.', 'The matching words are highlighted in the translation, with the dictionary form and a grammar note.');
  await hover('a', 'corre');
  await page.screenshot({ path: `${OUT}/screenshot-1-hover.png` });

  await caption('Idioms come as one unit, not word by word.', '"In bocca al lupo" means "good luck", not "in the mouth of the wolf".');
  await hover('b', 'lupo');
  await page.screenshot({ path: `${OUT}/screenshot-2-idiom.png` });

  await caption('Stuck on a sentence? Swap it into your language.', 'Click "Whole sentence" on the card, or hold Alt (⌥ Option on Mac). Click anywhere to get the original back.');
  await hover('c', 'giornale');
  await page.keyboard.down('Alt');
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/screenshot-3-swap.png` });
  await page.keyboard.up('Alt');

  // Save a few words for the vocabulary screenshot.
  for (const [p, w] of [['a', 'corre'], ['a', 'divano'], ['b', 'lupo'], ['c', 'leggo']]) {
    await hover(p, w);
    await page.keyboard.press('s');
    await page.waitForTimeout(200);
  }

  const w = await ctx.newPage();
  await w.goto(`chrome-extension://${id}/welcome.html`);
  await w.waitForTimeout(500);
  await w.screenshot({ path: `${OUT}/screenshot-4-welcome.png` });

  await sw.evaluate(async () => {
    const { settings } = await chrome.storage.sync.get('settings');
    await chrome.storage.sync.set({ settings: { ...settings, aiMode: 'off', fastProvider: 'auto' } }); // hide test-only options
  });
  const o = await ctx.newPage();
  await o.goto(`chrome-extension://${id}/options.html`);
  await o.waitForTimeout(400);
  await o.$eval('#vcount', (e) => e.closest('h2').scrollIntoView());
  await o.evaluate(() => window.scrollBy(0, -16));
  await o.screenshot({ path: `${OUT}/screenshot-5-vocab.png` });

  await sw.evaluate(async () => {
    const { settings } = await chrome.storage.sync.get('settings');
    await chrome.storage.sync.set({ settings: { ...settings, aiMode: 'mock', fastProvider: 'mock' } });
  });
  const pv = await ctx.newPage();
  await pv.goto(`chrome-extension://${id}/pdf/viewer.html?file=${encodeURIComponent(`http://127.0.0.1:${server.address().port}/doc.pdf`)}`);
  await pv.waitForSelector('.textLayer span');
  await pv.evaluate(() => { document.getElementById('title').textContent = 'Una domenica tranquilla.pdf'; });
  await pv.waitForTimeout(400);
  const ppt = await pv.evaluate(() => {
    const w = document.createTreeWalker(document.querySelector('.textLayer'), NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const i = n.nodeValue.indexOf('scritto'); if (i < 0) continue;
      const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 7); const b = r.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    }
  });
  await pv.mouse.move(ppt.x, ppt.y, { steps: 3 });
  await pv.waitForTimeout(900);
  await pv.screenshot({ path: `${OUT}/screenshot-6-pdf.png` });

  const icon = fs.readFileSync(path.join(EXT, 'icons/128.png')).toString('base64');
  const t = await ctx.newPage();
  await t.setViewportSize({ width: 352, height: 224 }); // x1.25 = 440x280
  await t.setContent(`<body style="margin:0;width:352px;height:224px;background:linear-gradient(135deg,#fffdf6,#f1e6c6);font-family:system-ui;display:flex;align-items:center;gap:18px;padding:0 26px;box-sizing:border-box">
    <img src="data:image/png;base64,${icon}" width="80" height="80">
    <div><div style="font:800 25px/1.1 system-ui;color:#1d1d1f">Hover Translate</div>
    <div style="font:14px/1.35 system-ui;color:#5d5440;margin-top:7px">Hover a word in any language.<br>See what it means right here.</div>
    <div style="margin-top:10px;font:13px Georgia,serif;color:#7a6a3a"><i>corre</i> → <b style="background:#ffe08a;padding:0 3px;border-radius:3px">runs</b> · <i>猫</i> → <b style="background:#ffe08a;padding:0 3px;border-radius:3px">cat</b></div></div></body>`);
  await t.screenshot({ path: `${OUT}/promo-small.png` });

  await ctx.close();
  server.close();
  console.log('wrote', fs.readdirSync(OUT).filter((f) => f.endsWith('.png')).join(', '));
})();
