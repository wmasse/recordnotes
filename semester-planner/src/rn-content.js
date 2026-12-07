// RecordNotes link (Mac build only): passes requests between the RecordNotes notebook page on claude.ai and the
// planner's background, which forwards them to the RecordNotes app on this Mac (native host com.recordnotes.bridge).
// The page posts {rnBridge: 'req', id, req} to its own window; the answer comes back as {rnBridge: 'res', id, res}.
(() => {
  try { document.documentElement.dataset.rnBridge = '1'; } catch (e) {}
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (e.source !== window || !m || m.rnBridge !== 'req' || typeof m.id !== 'string') return;
    const reply = (res) => window.postMessage({ rnBridge: 'res', id: m.id, res }, '*');
    try {
      chrome.runtime.sendMessage({ type: 'rnRelay', req: m.req }, (res) => {
        if (chrome.runtime.lastError) reply({ ok: false, error: chrome.runtime.lastError.message });
        else reply(res || { ok: false, error: 'no answer' });
      });
    } catch (err) { reply({ ok: false, error: 'Semester Planner was updated. Reload this page.' }); }
  });
})();
