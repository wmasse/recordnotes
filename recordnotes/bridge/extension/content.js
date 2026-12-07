// RecordNotes Bridge: passes requests between the RecordNotes notebook page and the RecordNotes app on this Mac.
// The page posts {rnBridge: 'req', id, req} to its own window; the answer comes back as {rnBridge: 'res', id, res}.
(() => {
  try { document.documentElement.dataset.rnBridge = '1'; } catch (e) {}
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (e.source !== window || !m || m.rnBridge !== 'req' || typeof m.id !== 'string') return;
    const reply = (res) => window.postMessage({ rnBridge: 'res', id: m.id, res }, '*');
    try {
      chrome.runtime.sendMessage({ req: m.req }, (res) => {
        if (chrome.runtime.lastError) reply({ ok: false, error: chrome.runtime.lastError.message });
        else reply(res || { ok: false, error: 'no answer' });
      });
    } catch (err) { reply({ ok: false, error: 'The bridge was updated. Reload this page.' }); }
  });
})();
