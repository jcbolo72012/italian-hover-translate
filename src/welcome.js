const $ = (id) => document.getElementById(id);
const { langName, fillLangSelect, loadSettings, saveSettings, SAMPLES, SAMPLE_EN } = IHTUI;
let s;

async function init() {
  s = await loadSettings();
  render();
  $('native').onchange = async (e) => { s = await saveSettings({ nativeLang: e.target.value }); render(); };
  $('addLang').onchange = async (e) => {
    const l = e.target.value;
    if (l && !s.learning.includes(l)) s = await saveSettings({ learning: [...s.learning, l] });
    render();
  };
  $('finish').onclick = async () => {
    s = await saveSettings({ onboarded: true });
    $('doneMsg').textContent = "All set. Open any page in a language you're learning, or close this tab.";
  };
}

function render() {
  fillLangSelect($('native'), s.nativeLang);
  fillLangSelect($('addLang'), '', { exclude: [s.nativeLang, ...s.learning], placeholder: '+ Add a language' });

  const chips = $('learning');
  chips.replaceChildren();
  s.learning.forEach((l) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = langName(l);
    const x = document.createElement('button');
    x.textContent = '✕';
    x.title = 'Remove';
    x.disabled = s.learning.length === 1;
    x.onclick = async () => { s = await saveSettings({ learning: s.learning.filter((y) => y !== l) }); render(); };
    chip.appendChild(x);
    chips.appendChild(chip);
  });

  renderPacks();
  renderSample();
}

async function renderPacks() {
  const box = $('packs');
  box.replaceChildren();
  if (!IHTOD.supported()) {
    $('packHint').textContent = "This browser can't translate on your computer, so text is sent to an online translation service instead.";
    return;
  }
  $('packHint').textContent = 'Chrome can translate on your computer: fast, free and private. Each language is a one-time download.';
  for (const l of s.learning) {
    const row = document.createElement('div');
    row.className = 'pack';
    const label = document.createElement('span');
    label.textContent = `${langName(l)} → ${langName(s.nativeLang)}`;
    const right = document.createElement('span');
    row.append(label, right);
    box.appendChild(row);
    const state = await IHTOD.availability(l, s.nativeLang);
    if (state === 'available') right.innerHTML = '<span class="ok">✓ Ready</span>';
    else if (state === 'downloadable' || state === 'downloading') {
      const b = document.createElement('button');
      b.textContent = 'Download';
      b.onclick = async () => {
        const bar = document.createElement('progress');
        bar.max = 1; bar.value = 0;
        right.replaceChildren(bar);
        try {
          await IHTOD.download(l, s.nativeLang, (v) => { bar.value = v; });
          await IHTOD.downloadDetector();
          right.innerHTML = '<span class="ok">✓ Ready</span>';
        } catch (e) {
          right.textContent = 'Download failed: ' + e.message;
        }
      };
      right.appendChild(b);
    } else {
      right.innerHTML = '<span class="hint">Not available offline: online translation will be used</span>';
    }
  }
}

async function renderSample() {
  const l = s.learning[0];
  const el = $('sample');
  el.lang = l;
  el.dir = IHT.isRtl(l) ? 'rtl' : 'ltr';
  if (SAMPLES[l]) { el.textContent = SAMPLES[l]; return; }
  el.textContent = '…';
  try {
    const r = await chrome.runtime.sendMessage({ type: 'translate', text: SAMPLE_EN, sl: 'en', tl: l });
    el.textContent = r && r.ok ? r.result.translation : SAMPLE_EN;
  } catch (_) {
    el.textContent = SAMPLE_EN;
  }
}

init();
