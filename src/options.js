const $ = (id) => document.getElementById(id);
const { langName, fillLangSelect, loadSettings, saveSettings } = IHTUI;
let s;
let learning = [];

function flash(el, msg, cls = '') {
  el.className = 'hint ' + cls;
  el.textContent = msg;
}

/* ---------------- languages ---------------- */

function renderLanguages() {
  fillLangSelect($('nativeLang'), s.nativeLang);
  fillLangSelect($('addLang'), '', { exclude: [$('nativeLang').value, ...learning], placeholder: '+ Add a language' });
  const box = $('learning');
  box.replaceChildren();
  learning.forEach((l) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = langName(l);
    const x = document.createElement('button');
    x.textContent = '✕';
    x.disabled = learning.length === 1;
    x.onclick = () => { learning = learning.filter((y) => y !== l); renderLanguages(); renderPacks(); };
    chip.appendChild(x);
    box.appendChild(chip);
  });
}

$('addLang').onchange = (e) => {
  if (e.target.value && !learning.includes(e.target.value)) learning.push(e.target.value);
  renderLanguages(); renderPacks();
};
$('nativeLang').onchange = () => { learning = learning.filter((l) => l !== $('nativeLang').value); renderLanguages(); renderPacks(); };

async function renderPacks() {
  const box = $('packs');
  box.replaceChildren();
  if (!IHTOD.supported() || $('fastProvider').value === 'google' || $('fastProvider').value === 'mock') return;
  const native = $('nativeLang').value;
  for (const l of learning) {
    const row = document.createElement('div');
    row.className = 'row';
    const label = document.createElement('span');
    label.textContent = `${langName(l)} → ${langName(native)} on this computer`;
    const right = document.createElement('span');
    row.append(label, right);
    box.appendChild(row);
    const state = await IHTOD.availability(l, native);
    if (state === 'available') right.innerHTML = '<span class="ok">✓ ready</span>';
    else if (state === 'downloadable' || state === 'downloading') {
      const b = document.createElement('button');
      b.textContent = 'Download';
      b.onclick = async () => {
        const bar = document.createElement('progress');
        bar.max = 1;
        right.replaceChildren(bar);
        try { await IHTOD.download(l, native, (v) => { bar.value = v; }); await IHTOD.downloadDetector(); right.innerHTML = '<span class="ok">✓ ready</span>'; } catch (e) { right.textContent = e.message; }
      };
      right.appendChild(b);
    } else right.innerHTML = '<span class="hint">not available offline</span>';
  }
}
$('fastProvider').onchange = renderPacks;

/* ---------------- AI ---------------- */

function aiMode() { return document.querySelector('input[name=aiMode]:checked').value; }

function renderAi() {
  const m = aiMode();
  $('sub-cloud').classList.toggle('on', m === 'cloud');
  $('sub-byok').classList.toggle('on', m === 'byok');
  const openai = $('aiProvider').value === 'openai';
  $('endpointRow').style.display = openai ? '' : 'none';
  $('aiModel').placeholder = openai ? 'e.g. gpt-4.1-mini or llama3.1' : 'claude-haiku-5-5 (default)';
}
document.querySelectorAll('input[name=aiMode]').forEach((r) => (r.onchange = renderAi));
$('aiProvider').onchange = renderAi;

function originOf(url) {
  try { const u = new URL(url); return u.protocol.startsWith('http') ? u.origin + '/*' : null; } catch (_) { return null; }
}

/** Host permission the chosen AI service needs (requested only when it's turned on). */
function neededOrigin() {
  const m = aiMode();
  if (m === 'cloud') return originOf($('cloudUrl').value);
  if (m === 'byok') return $('aiProvider').value === 'anthropic' ? 'https://api.anthropic.com/*' : originOf($('aiEndpoint').value || 'https://api.openai.com/v1');
  return null;
}

$('testAi').onclick = async () => {
  await save(); // also requests permission inside this click
  const t0 = performance.now();
  flash($('aiStatus'), 'Testing…');
  try {
    const r = await chrome.runtime.sendMessage({
      type: 'analyze', sl: 'it', tl: s.nativeLang, sentences: ['Il gatto dorme e il cane corre nel parco.'], bypassCache: true,
    });
    if (!r || !r.ok) throw new Error((r && r.error) || 'no response');
    const a = r.analyses[0];
    if (!a) throw new Error('AI is off or returned nothing');
    const corre = a.links.find((l) => l.lemma && /corr/i.test(l.lemma));
    flash($('aiStatus'), `✓ Works (${Math.round(performance.now() - t0)} ms): "${a.translation}"${corre ? ` · corre → ${corre.text} (${corre.lemma})` : ''}`, 'ok');
    showUsage();
  } catch (e) {
    flash($('aiStatus'), '✕ ' + e.message, 'bad');
  }
};

async function showUsage() {
  const { cloudUsage } = await chrome.storage.local.get('cloudUsage');
  $('cloudUsage').textContent = cloudUsage ? `Used today: ${cloudUsage.used} of ${cloudUsage.limit} sentences.` : '';
}

/* ---------------- load / save ---------------- */

async function load() {
  s = await loadSettings();
  const { secrets = {} } = await chrome.storage.local.get('secrets');
  learning = [...s.learning];
  $('setupNote').style.display = s.onboarded ? 'none' : '';
  renderLanguages();
  for (const k of ['fastProvider', 'pdfMode', 'trigger', 'hoverDelay', 'swapKey', 'aiProvider', 'aiModel', 'aiEndpoint', 'cloudUrl']) $(k).value = s[k];
  $('disabledSites').value = (s.disabledSites || []).join('\n');
  $('apiKey').value = secrets.apiKey || '';
  $('cloudToken').value = secrets.cloudToken || '';
  if (s.aiMode === 'mock') $('mockRadio').hidden = false;
  if (s.fastProvider !== 'mock') $('fastProvider').querySelector('option[value=mock]').remove(); // test-only
  document.querySelector(`input[name=aiMode][value=${s.aiMode}]`).checked = true;
  renderAi();
  renderPacks();
  showUsage();
}

async function save() {
  // Ask for access to the AI service first: the request must happen during the click.
  const origin = neededOrigin();
  if (origin && chrome.permissions) {
    const granted = await chrome.permissions.request({ origins: [origin] }).catch(() => false);
    if (!granted) { flash($('status'), `Access to ${origin.replace('/*', '')} is needed for AI.`, 'bad'); }
  }
  s = await saveSettings({
    nativeLang: $('nativeLang').value,
    learning,
    fastProvider: $('fastProvider').value,
    trigger: $('trigger').value,
    pdfMode: $('pdfMode').value,
    hoverDelay: Math.max(0, Number($('hoverDelay').value) || 0),
    swapKey: $('swapKey').value,
    disabledSites: $('disabledSites').value.split(/\s+/).filter(Boolean),
    aiMode: aiMode(),
    aiProvider: $('aiProvider').value,
    aiModel: $('aiModel').value.trim(),
    aiEndpoint: $('aiEndpoint').value.trim(),
    cloudUrl: $('cloudUrl').value.trim(),
  });
  await chrome.storage.local.set({ secrets: { apiKey: $('apiKey').value.trim(), cloudToken: $('cloudToken').value.trim() } });
}

$('saveBtn').onclick = async () => { await save(); flash($('status'), 'Saved.', 'ok'); setTimeout(() => flash($('status'), ''), 1800); };
$('clearCache').onclick = async () => { await chrome.runtime.sendMessage({ type: 'clearCache' }); flash($('status'), 'Cache cleared.'); };

/* ---------------- vocabulary ---------------- */

async function loadVocab() {
  const { vocab = [] } = await chrome.storage.local.get('vocab');
  const langs = [...new Set(vocab.map((v) => v.sl || 'it'))];
  const f = $('vfilter');
  const keep = f.value;
  f.replaceChildren(new Option(`All languages (${vocab.length})`, ''));
  langs.forEach((l) => f.add(new Option(`${langName(l)} (${vocab.filter((v) => (v.sl || 'it') === l).length})`, l)));
  f.value = langs.includes(keep) ? keep : '';
  const shown = vocab.filter((v) => !f.value || (v.sl || 'it') === f.value);
  $('vcount').textContent = `(${vocab.length})`;
  const tbody = $('vocab');
  tbody.replaceChildren();
  shown.slice().reverse().forEach((v) => {
    const tr = document.createElement('tr');
    const cells = [v.word + (v.lemma && v.lemma.toLowerCase() !== v.word.toLowerCase() ? `\n(${v.lemma})` : ''), v.gloss, `${v.sentence}\n→ ${v.translation}`];
    cells.forEach((text, i) => {
      const td = document.createElement('td');
      td.textContent = text;
      td.style.whiteSpace = 'pre-line';
      if (i === 2) td.className = 'ctx';
      if (i === 0) td.style.fontWeight = '600';
      tr.appendChild(td);
    });
    const td = document.createElement('td');
    const del = document.createElement('button');
    del.textContent = '✕';
    del.title = 'Delete';
    del.onclick = async () => {
      const cur = (await chrome.storage.local.get('vocab')).vocab || [];
      await chrome.storage.local.set({ vocab: cur.filter((x) => !(x.word === v.word && x.sentence === v.sentence)) });
    };
    td.appendChild(del);
    tr.appendChild(td);
    tbody.appendChild(tr);
  });
}
$('vfilter').onchange = loadVocab;

$('exportCsv').onclick = async () => {
  const { vocab = [] } = await chrome.storage.local.get('vocab');
  const f = $('vfilter').value;
  const rows = vocab.filter((v) => !f || (v.sl || 'it') === f);
  const blob = new Blob([IHT.vocabToCsv(rows)], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `vocabulary${f ? '-' + f : ''}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

$('clearVocab').onclick = async () => {
  if (!confirm('Delete all saved words?')) return;
  await chrome.storage.local.set({ vocab: [] });
};

chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.vocab) loadVocab(); });
load();
loadVocab();
