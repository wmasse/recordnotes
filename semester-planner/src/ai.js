// Claude, called straight from the extension with the key in Settings → AI reading.
// Long answers (guides, semester summaries) stream, so they aren't cut off by a timeout and the page can show progress.
const URL_ = 'https://api.anthropic.com/v1/messages';
export const MODEL = 'claude-opus-5-5';

/**
 * One request. `content` is the user turn (a string or content blocks). With `schema`, the answer is parsed JSON.
 * onText(sofar) is called as text arrives. Throws with a readable message.
 */
export async function ask(apiKey, { system, content, schema, effort = 'medium', maxTokens = 32000, onText, signal }) {
  if (!apiKey) throw new Error('Add your Claude API key in Settings → AI reading first.');
  const body = {
    model: MODEL,
    max_tokens: maxTokens,
    stream: true,
    output_config: { effort, ...(schema ? { format: { type: 'json_schema', schema } } : {}) },
    fallbacks: 'default',
    system,
    messages: [{ role: 'user', content }]
  };
  const r = await fetch(URL_, {
    method: 'POST', signal,
    headers: {
      'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01',
      'anthropic-beta': 'server-side-fallback-2026-07-01', 'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify(body)
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    const m = (j.error && j.error.message) || `Claude API error ${r.status}`;
    throw new Error(r.status === 401 ? 'Your Claude API key was refused. Check it in Settings → AI reading.' : r.status === 429 ? 'Claude is busy or your API rate limit was reached. Try again in a minute.' : m);
  }
  let text = '', stop = '', buf = '';
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      const line = chunk.split('\n').find((l) => l.startsWith('data:'));
      if (!line) continue;
      let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
      // On a refusal mid-answer, the fallback model continues the same text on this stream.
      if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') { text += ev.delta.text; if (onText) onText(text); }
      else if (ev.type === 'message_delta' && ev.delta && ev.delta.stop_reason) stop = ev.delta.stop_reason;
      else if (ev.type === 'error') throw new Error((ev.error && ev.error.message) || 'Claude stopped with an error.');
    }
  }
  if (stop === 'refusal') throw new Error('Claude declined this request.');
  if (stop === 'max_tokens') throw new Error('The answer was too long and got cut off. Try again, or attach less material.');
  if (!schema) return text;
  try { return JSON.parse(text); } catch { throw new Error('Claude’s answer couldn’t be read. Try again.'); }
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
