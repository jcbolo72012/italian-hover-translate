/* Hidden page that runs Chrome's on-device translation for the background worker. */
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return false;
  (async () => {
    if (msg.type === 'od-translate') {
      return { ok: true, translation: await IHTOD.translate(msg.text, msg.sl, msg.tl) };
    }
    if (msg.type === 'od-detect') return { ok: true, result: await IHTOD.detect(msg.text) };
    if (msg.type === 'od-availability') return { ok: true, state: await IHTOD.availability(msg.sl, msg.tl) };
    return { ok: false, error: 'unknown offscreen message' };
  })()
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e), code: e && e.code }));
  return true;
});
