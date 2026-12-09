// Claude for the planner: assignment guides, semester summaries and reading course websites.
// It runs on your Claude subscription only (no API key, no per-use billing): through Claude Code on this Mac,
// started by the RecordNotes helper (recordnotes/bridge/RNBridgeHost.swift, op "claude"). Same model, prompts,
// files and JSON answers as before, streamed back as it's written.
export const MODEL = 'claude-opus-5-5';
const HOST = 'com.recordnotes.bridge';
const hasChrome = typeof chrome !== 'undefined' && chrome.runtime;

/** Can the planner reach Claude at all (Chrome extension with native messaging)? Sign-in is checked by subscriptionStatus. */
export const claudeReady = () => !!(hasChrome && chrome.runtime.connectNative);

/** Is Claude Code installed and signed in to your Claude account on this Mac? { installed, signedIn } or { error }. */
export function subscriptionStatus() {
  return new Promise((resolve) => {
    if (!hasChrome || !chrome.runtime.sendNativeMessage) { resolve({ error: 'This works in the Chrome extension on a Mac with RecordNotes installed.' }); return; }
    chrome.runtime.sendNativeMessage(HOST, { op: 'claudeStatus' }, (r) => {
      if (chrome.runtime.lastError || !r) resolve({ error: 'The RecordNotes helper isn’t reachable. Open RecordNotes once (it sets up the link), then check again.' });
      else if (r.ok === false) resolve({ error: 'RecordNotes needs updating: rebuild it, then check again.' });
      else resolve(r);
    });
  });
}

export const SIGNIN_HELP = 'In Terminal, run: claude auth login --claudeai';
const ERRORS = {
  signin: `Claude Code on this Mac isn’t signed in to your Claude account. ${SIGNIN_HELP} (then try again).`,
  noclaude: 'Claude Code isn’t installed on this Mac. Install it from claude.com/claude-code, sign in with your Claude account, then try again.',
  limit: 'You’ve reached your Claude plan’s usage limit for now. It resets after a while; try again then.'
};

/**
 * One request to Claude on your subscription. `content` is the user turn (a string or content blocks, PDFs and images included).
 * With `schema`, the answer is parsed JSON. onText(sofar) is called as text arrives. Throws with a readable message.
 */
export function ask({ system, content, schema, effort = 'medium', maxTokens = 32000, onText, signal }) {
  return new Promise((resolve, reject) => {
    if (!claudeReady()) { reject(new Error('Claude runs through the planner’s Chrome extension on a Mac with RecordNotes installed.')); return; }
    let port, text = '', settled = false;
    const end = (fn, v) => { if (settled) return; settled = true; try { port.disconnect(); } catch { /* gone */ } fn(v); };
    try { port = chrome.runtime.connectNative(HOST); } catch (e) { reject(new Error('The RecordNotes helper isn’t reachable. Open RecordNotes once, then try again.')); return; }
    port.onMessage.addListener((m) => {
      if (!m) return;
      if (m.type === 'delta') { text += m.text; if (onText) onText(text); }
      else if (m.type === 'done') {
        if (!schema) end(resolve, m.text);
        else if (m.json && typeof m.json === 'object') end(resolve, m.json);
        else { try { end(resolve, JSON.parse(m.text)); } catch { end(reject, new Error('Claude’s answer couldn’t be read. Try again.')); } }
      } else if (m.type === 'error') end(reject, new Error(ERRORS[m.code] ? `${ERRORS[m.code]}${m.code === 'limit' && m.error ? ` (${m.error})` : ''}` : (m.error || 'Claude Code stopped.')));
      else if (m.ok === false) end(reject, new Error(/unknown op/.test(m.error || '') ? 'RecordNotes needs updating to run Claude: rebuild it, then try again.' : (m.error || 'The RecordNotes helper refused.')));
    });
    port.onDisconnect.addListener(() => {
      const why = chrome.runtime.lastError && chrome.runtime.lastError.message;
      end(reject, new Error(why && /not found|forbidden/i.test(why) ? 'The RecordNotes helper isn’t set up for this planner. Open RecordNotes once (it registers the link), then try again.' : 'Claude Code stopped before it finished. Try again.'));
    });
    if (signal) signal.addEventListener('abort', () => { try { port.postMessage({ op: 'cancel' }); } catch { /* gone */ } end(reject, new Error('Stopped.')); });
    port.postMessage({ op: 'claude', system, content, schema: schema || null, effort, maxTokens, model: MODEL });
  });
}

export const b64 = async (blob) => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
export const pdfBlock = (data, title) => ({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data }, ...(title ? { title } : {}) });

// Light formatting for Claude's text: ``` blocks, `code`, **bold**, "- " lists, blank-line paragraphs.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inline = (s) => esc(s).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
export function fmt(t) {
  return String(t || '').split('```').map((part, i) => {
    if (i % 2) return `<div class="cb"><pre><code>${esc(part.replace(/^[\w+-]*\n/, '').replace(/\n$/, ''))}</code></pre></div>`;
    return part.split(/\n\s*\n/).map((para) => {
      const lines = para.split('\n').filter((l) => l.trim());
      if (!lines.length) return '';
      if (lines.every((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l))) {
        const ol = /^\s*\d/.test(lines[0]);
        return `<${ol ? 'ol' : 'ul'}>${lines.map((l) => `<li>${inline(l.replace(/^\s*([-*•]|\d+[.)])\s+/, ''))}</li>`).join('')}</${ol ? 'ol' : 'ul'}>`;
      }
      if (/^#{1,4}\s/.test(lines[0])) return `<h4>${inline(lines[0].replace(/^#+\s*/, ''))}</h4>${lines.length > 1 ? `<p>${lines.slice(1).map(inline).join('<br>')}</p>` : ''}`;
      return `<p>${lines.map(inline).join('<br>')}</p>`;
    }).join('');
  }).join('');
}
export { esc };
