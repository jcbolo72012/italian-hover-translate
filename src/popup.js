const $ = (id) => document.getElementById(id);

(async () => {
  const s = await IHTUI.loadSettings();
  const { vocab = [] } = await chrome.storage.local.get('vocab');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  let host = '';
  try { host = new URL(tab.url).hostname; } catch (_) { /* chrome:// etc. */ }

  const disabled = new Set(s.disabledSites || []);
  $('enabled').checked = s.enabled !== false;
  $('host').textContent = host || '—';
  $('site').checked = !disabled.has(host);
  $('site').disabled = !host;
  $('langs').textContent = s.learning.map(IHTUI.langName).join(', ') + ' → ' + IHTUI.langName(s.nativeLang);
  $('ai').textContent = { off: 'off', byok: 'your key', cloud: 'server', mock: 'mock' }[s.aiMode];
  $('count').textContent = vocab.length;
  $('setup').hidden = !!s.onboarded;

  $('enabled').onchange = (e) => IHTUI.saveSettings({ enabled: e.target.checked });
  $('site').onchange = (e) => {
    if (e.target.checked) disabled.delete(host); else disabled.add(host);
    IHTUI.saveSettings({ disabledSites: [...disabled] });
  };
  $('setup').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
  $('options').onclick = () => chrome.runtime.openOptionsPage();
})();
