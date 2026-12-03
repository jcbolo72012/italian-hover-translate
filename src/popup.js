const $ = (id) => document.getElementById(id);

(async () => {
  const { settings = {} } = await chrome.storage.sync.get('settings');
  const { vocab = [] } = await chrome.storage.local.get('vocab');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  let host = '';
  try { host = new URL(tab.url).hostname; } catch (_) { /* chrome:// etc. */ }

  const disabled = new Set(settings.disabledSites || []);
  $('enabled').checked = settings.enabled !== false;
  $('host').textContent = host || '—';
  $('site').checked = !disabled.has(host);
  $('site').disabled = !host;
  $('sl').textContent = settings.sourceLang || 'it';
  $('tl').textContent = settings.targetLang || 'en';
  $('count').textContent = vocab.length;

  async function save(patch) {
    const cur = (await chrome.storage.sync.get('settings')).settings || {};
    await chrome.storage.sync.set({ settings: { ...cur, ...patch } });
  }
  $('enabled').onchange = (e) => save({ enabled: e.target.checked });
  $('site').onchange = (e) => {
    if (e.target.checked) disabled.delete(host); else disabled.add(host);
    save({ disabledSites: [...disabled] });
  };
  $('options').onclick = () => chrome.runtime.openOptionsPage();
})();
