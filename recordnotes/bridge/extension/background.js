// RecordNotes Bridge: forwards the notebook's requests to the RecordNotes app (native messaging host com.recordnotes.bridge).
const HOST = 'com.recordnotes.bridge';
// Only your RecordNotes notebook may use the bridge.
// Your notebook's artifact id(s), from rn-config.json (./setup.sh writes it).
let rnIds = null;
async function notebookIds() {
  if (rnIds) return rnIds;
  const ids = await fetch(chrome.runtime.getURL('rn-config.json')).then((r) => r.json()).then((j) => j.notebookIds || []).catch(() => []);
  if (ids.length) rnIds = ids;
  return ids;
}
function isNotebook(url, ids) {
  const m = /^https:\/\/claude\.ai\/(?:desktop\/)?artifact\/([A-Za-z0-9-]+)(?:[/?#]|$)/.exec(url || '');
  return !!m && ids.includes(m[1]);
}
const OPS = new Set(['ping', 'get', 'putNotebook', 'takePending', 'open', 'reveal', 'imports', 'doneImport']);

chrome.runtime.onMessage.addListener((msg, sender, send) => {
  const url = (sender.tab && sender.tab.url) || '';
  const req = msg && msg.req;
  notebookIds().then((ids) => {
    if (isNotebook(url, ids)) relay(req, send);
    else send({ ok: false, error: 'not the RecordNotes notebook' });
  });
  return true;
});

function relay(req, send) {
  if (!req || !OPS.has(req.op)) { send({ ok: false, error: 'not allowed' }); return false; }
  if (req.op === 'get') req.want = (req.want || []).filter((w) => ['planner', 'notes', 'pending'].includes(w));
  chrome.runtime.sendNativeMessage(HOST, req, (res) => {
    if (chrome.runtime.lastError) send({ ok: false, error: chrome.runtime.lastError.message, noHost: true });
    else send(res);
  });
}
