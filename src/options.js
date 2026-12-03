const $ = (id) => document.getElementById(id);
const LANGS = {
  it: 'Italian', en: 'English', es: 'Spanish', fr: 'French', de: 'German', pt: 'Portuguese',
  nl: 'Dutch', ja: 'Japanese', zh: 'Chinese', ko: 'Korean', ru: 'Russian', ar: 'Arabic',
};
const DEFAULTS = { enabled: true, sourceLang: 'it', targetLang: 'en', trigger: 'hover', hoverDelay: 250, swapKey: 'Alt', provider: 'google', disabledSites: [] };

for (const id of ['sourceLang', 'targetLang']) {
  for (const [code, name] of Object.entries(LANGS)) $(id).add(new Option(`${name} (${code})`, code));
}

function flash(msg) { $('status').textContent = msg; setTimeout(() => ($('status').textContent = ''), 1800); }

async function loadSettings() {
  const s = { ...DEFAULTS, ...((await chrome.storage.sync.get('settings')).settings || {}) };
  for (const k of ['sourceLang', 'targetLang', 'trigger', 'hoverDelay', 'swapKey', 'provider']) $(k).value = s[k];
  $('disabledSites').value = (s.disabledSites || []).join('\n');
}

$('saveBtn').onclick = async () => {
  const cur = (await chrome.storage.sync.get('settings')).settings || {};
  const next = {
    ...DEFAULTS, ...cur,
    sourceLang: $('sourceLang').value,
    targetLang: $('targetLang').value,
    trigger: $('trigger').value,
    hoverDelay: Math.max(0, Number($('hoverDelay').value) || 0),
    swapKey: $('swapKey').value,
    provider: $('provider').value,
    disabledSites: $('disabledSites').value.split(/\s+/).filter(Boolean),
  };
  await chrome.storage.sync.set({ settings: next });
  flash('Saved.');
};

$('clearCache').onclick = async () => {
  await chrome.runtime.sendMessage({ type: 'clearCache' });
  flash('Cache cleared.');
};

async function loadVocab() {
  const { vocab = [] } = await chrome.storage.local.get('vocab');
  $('vcount').textContent = `(${vocab.length})`;
  const tbody = $('vocab');
  tbody.replaceChildren();
  vocab.slice().reverse().forEach((v) => {
    const tr = document.createElement('tr');
    const cells = [v.word, v.gloss, `${v.sentence}\n→ ${v.translation}`];
    cells.forEach((text, i) => {
      const td = document.createElement('td');
      td.textContent = text;
      if (i === 2) { td.className = 'ctx'; td.style.whiteSpace = 'pre-line'; }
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
      loadVocab();
    };
    td.appendChild(del);
    tr.appendChild(td);
    tbody.appendChild(tr);
  });
}

$('exportCsv').onclick = async () => {
  const { vocab = [] } = await chrome.storage.local.get('vocab');
  const blob = new Blob([IHT.vocabToCsv(vocab)], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `vocabulary-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

$('clearVocab').onclick = async () => {
  if (!confirm('Delete all saved words?')) return;
  await chrome.storage.local.set({ vocab: [] });
  loadVocab();
};

chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.vocab) loadVocab(); });
loadSettings();
loadVocab();
