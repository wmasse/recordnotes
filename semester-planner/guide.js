// Step-by-step guide for one assignment: guide.html?item=<id>
// Claude reads the assignment (Moodle text, the handout it finds or you add, your lecture notes, your work so far)
// and writes a plain guide that follows the handout: each step says what you're doing, why, how, and what you
// should see. You tick steps off, link your work file so Claude can check progress, and ask about any step.
import { load } from './src/store.js';
import { htmlToText } from './src/sync.js';
import { lectureHelp, lecturesFor } from './src/bridge.js';
import { getGuide, putGuide } from './src/library.js';
import { ask, b64, pdfBlock, fmt, esc, claudeReady, subscriptionStatus, setupCard, setupNeeded } from './src/ai.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const itemId = new URLSearchParams(location.search).get('item');
let S, it, c, G;               // planner state, the assignment, its course, the guide record
let building = false, found = null, findMsg = '';
const added = [];              // files and pasted text you add before building: { name, kind: 'pdf'|'text'|'image', data, size, handout }
const MAX_FILE = 30 * 1024 * 1024;

function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 3600); }
const fmtDue = (iso) => iso ? new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'no due date';
const tag = (x) => x ? `<span class="tag" style="color:color-mix(in srgb, ${x.color} 82%, var(--ink));background:color-mix(in srgb, ${x.color} 14%, transparent)">${esc(x.code)}</span>` : '';
const kb = (n) => n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
const steps = () => (G?.data?.zones || []).flatMap((z) => z.steps);
const save = () => putGuide(G);

function applyTheme() {
  const r = document.documentElement, t = S.settings.theme;
  r.dataset.theme = t === 'system' ? '' : t;
  r.classList.toggle('auto-dark', t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  r.style.setProperty('--accent', S.settings.accent || '#2B59C3');
}

// ---------------------------------------------------------------- your work file
// Linked with the File System Access API when Chrome allows it, so every check and question reads the version you
// last saved in your editor. Otherwise the file is loaded once (load it again after saving).
const DB = () => new Promise((res, rej) => { const r = indexedDB.open('spGuideFiles', 1); r.onupgradeneeded = () => r.result.createObjectStore('h'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function idb(mode, fn) { const db = await DB(); return new Promise((res, rej) => { const tx = db.transaction('h', mode); const r = fn(tx.objectStore('h')); tx.oncomplete = () => res(r && r.result); tx.onerror = () => rej(tx.error); }); }
const getHandles = () => idb('readonly', (s) => s.get(itemId)).then((x) => x || []).catch(() => []);
const setHandles = (h) => idb('readwrite', (s) => s.put(h, itemId)).catch(() => {});

/** The latest text of your work files: from linked files when possible, else from what was loaded. */
async function workFiles({ prompt = false } = {}) {
  const handles = await getHandles();
  if (handles.length) {
    const out = [];
    for (const h of handles) {
      try {
        let p = await h.queryPermission({ mode: 'read' });
        if (p !== 'granted' && prompt) p = await h.requestPermission({ mode: 'read' });
        if (p !== 'granted') continue;
        const f = await h.getFile();
        out.push({ name: f.name, text: await f.text(), at: f.lastModified, live: true });
      } catch { /* moved or deleted */ }
    }
    if (out.length) { G.work = out.map(({ name, text, at }) => ({ name, text, at })); return out; }
  }
  return G.work || [];
}
const numbered = (t) => t.split('\n').map((l, i) => `${String(i + 1).padStart(4, ' ')}| ${l}`).join('\n');
const workText = (files) => files.map((f) => `THE STUDENT'S ${f.name} (saved ${new Date(f.at).toLocaleString()}), each line starts with its number:\n"""\n${numbered(f.text)}\n"""`).join('\n\n');

async function linkWork() {
  if (window.showOpenFilePicker) {
    try {
      const hs = await window.showOpenFilePicker({ multiple: true });
      await setHandles(hs);
      await workFiles({ prompt: true }); await save(); renderWork();
      toast('Linked. Checks and questions read the latest saved version.');
    } catch (e) { if (e.name !== 'AbortError') toast('Couldn’t link that file: ' + e.message); }
    return;
  }
  $('#workPick').click();
}
async function takeWork(fileList) {
  const files = [...fileList].filter((f) => f.size < 500000);
  if (!files.length) { toast('Pick your own work file (text or code, under 500 KB).'); return; }
  await setHandles([]);
  G.work = await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text(), at: f.lastModified || Date.now() })));
  await save(); renderWork();
}
async function renderWork() {
  const box = $('#workBox'); if (!box) return;
  const handles = await getHandles();
  const files = G.work || [];
  box.querySelector('.work-st').innerHTML = files.length
    ? `${handles.length ? '<b>Linked:</b>' : '<b>Loaded:</b>'} ${files.map((f) => `${esc(f.name)} <span class="meta">(${f.text.split('\n').length} lines, saved ${esc(new Date(f.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))})</span>`).join(', ')}${handles.length ? '<div class="meta">Claude reads the version you last saved each time you ask or check.</div>' : '<div class="meta">Load it again after you save changes, so Claude sees the latest.</div>'}`
    : `Not linked yet. Link ${G.data?.workFile?.name ? `<b>${esc(G.data.workFile.name)}</b>` : 'the file you’re working in'} so Claude can check your progress and help with bugs.${G.data?.workFile?.where ? `<div class="meta">${esc(G.data.workFile.where)}</div>` : ''}`;
  $('#checkBtn').disabled = !files.length;
  $('#forgetBtn').hidden = !files.length;
}

// ---------------------------------------------------------------- finding the handout
async function canFetch(url) {
  try { return await chrome.permissions.contains({ origins: [new URL(url).origin + '/*'] }); } catch { return false; }
}
/** The assignment's own page (Moodle or course site) and the handout files linked on it. */
async function findHandout() {
  const res = { pageText: '', files: [] };
  if (!it.url) { findMsg = 'This assignment has no Moodle or course page link, so there’s nothing to search.'; return res; }
  if (!(await canFetch(it.url))) { findMsg = `The planner isn’t allowed to read ${new URL(it.url).host} yet.`; res.needHost = new URL(it.url).origin; return res; }
  try {
    const r = await fetch(it.url, { credentials: 'include' });
    const html = await r.text();
    if (/\/login\//.test(r.url)) { findMsg = 'Moodle wants you to sign in first. Sign in, then click Look again.'; return res; }
    const main = (html.match(/<div role="main"[\s\S]*?<\/section>/) || html.match(/<main[\s\S]*?<\/main>/) || [html])[0];
    res.pageText = htmlToText(main).slice(0, 30000);
    const base = new URL(r.url);
    const links = [...main.matchAll(/href="([^"#]+)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({ href: m[1].replace(/&amp;/g, '&'), text: htmlToText(m[2]) }));
    const isMoodle = /pluginfile\.php/.test(main);
    const num = (it.title.match(/\d+/) || [])[0];
    const wanted = links.filter((l) => {
      const h = l.href.toLowerCase();
      if (/pluginfile\.php/.test(h)) return true;
      if (isMoodle) return false;
      // On a course website, only files that look like this assignment's (e.g. "hw09.pdf" for HW 9).
      if (!/\.(pdf|txt|md|py|rs|java|c|cpp|h|js|ts|sml|ml|hs|rkt|r|ipynb|csv|tex)(\?|$)/.test(h)) return false;
      const name = decodeURIComponent(h.split('/').pop()) + ' ' + l.text.toLowerCase();
      return num ? new RegExp(`(^|[^0-9])0*${num}([^0-9]|$)`).test(name) : false;
    });
    const seen = new Set();
    for (const l of wanted) {
      let u; try { u = new URL(l.href, base).href; } catch { continue; }
      if (seen.has(u) || seen.size >= 6) continue;
      seen.add(u);
      if (!(await canFetch(u))) continue;
      try {
        const fr = await fetch(u, { credentials: 'include' });
        const blob = await fr.blob();
        if (!fr.ok || blob.size > MAX_FILE) continue;
        const name = decodeURIComponent(new URL(fr.url).pathname.split('/').pop()) || l.text || 'file';
        const type = blob.type || '';
        if (type.includes('pdf') || /\.pdf$/i.test(name)) res.files.push({ name, kind: 'pdf', data: await b64(blob), size: blob.size, handout: true, on: true });
        else if (/^text\/|json|javascript|x-/.test(type) || /\.\w{1,5}$/.test(name)) { const t = await blob.text(); if (!/\u0000/.test(t.slice(0, 2000))) res.files.push({ name, kind: 'text', data: t.slice(0, 200000), size: blob.size, handout: true, on: true }); }
      } catch { /* skip this one */ }
    }
    findMsg = res.files.length ? '' : `I read the assignment page but didn’t find a handout file on it.`;
  } catch (e) { findMsg = `Couldn’t read the assignment page (${e.message}).`; }
  return res;
}

async function addFiles(fileList, handout) {
  for (const f of fileList) {
    if (f.size > MAX_FILE) { toast(`${f.name} is too big (over 30 MB).`); continue; }
    if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) added.push({ name: f.name, kind: 'pdf', data: await b64(f), size: f.size, handout });
    else if (/^image\/(png|jpeg|gif|webp)$/.test(f.type)) added.push({ name: f.name, kind: 'image', media: f.type, data: await b64(f), size: f.size, handout });
    else if (f.name.endsWith('.docx')) toast(`${f.name}: Word files can’t be read here. Save it as PDF and add that, or paste the text.`);
    else { const t = await f.text(); if (/\u0000/.test(t.slice(0, 2000))) toast(`${f.name} isn’t a text file. Add a PDF or paste the text.`); else added.push({ name: f.name, kind: 'text', data: t.slice(0, 200000), size: f.size, handout }); }
  }
  renderBuild();
}

// ---------------------------------------------------------------- building the guide
const SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['summary', 'purpose', 'grading', 'timeEstimate', 'before', 'workFile', 'zones', 'submit', 'glossary', 'handout', 'openQuestions'],
  properties: {
    summary: { type: 'string', description: 'The assignment in plain words: what you hand in and what it has to do. 1 to 3 short paragraphs.' },
    purpose: { type: 'string', description: 'Why the assignment exists: what doing it teaches. 1 short paragraph.' },
    grading: { type: 'array', description: 'The graded parts as the handout lists them, in its order.', items: { type: 'object', additionalProperties: false, required: ['part', 'weight', 'what'], properties: { part: { type: 'string' }, weight: { type: 'string', description: 'e.g. "20%" or "" if not given' }, what: { type: 'string' } } } },
    timeEstimate: { type: 'string', description: 'A realistic total, e.g. "4 to 6 hours", with a few words on what takes longest.' },
    before: { type: 'array', items: { type: 'string' }, description: 'What you need before starting (software, files, readings). Empty if nothing.' },
    workFile: { type: 'object', additionalProperties: false, required: ['name', 'where'], properties: { name: { type: 'string', description: 'The main file the student works in or hands in, e.g. "hw09.rs" or "essay.docx"; "" if none' }, where: { type: 'string', description: 'Where that file comes from or should be saved; "" if unknown' } } },
    zones: { type: 'array', description: 'Groups of steps. When there is a handout, one zone per part/task of the handout, in the handout\'s order and named as the handout names them. Setup (if any) is its own first zone.', items: {
      type: 'object', additionalProperties: false, required: ['title', 'gradeNote', 'steps'],
      properties: {
        title: { type: 'string' }, gradeNote: { type: 'string', description: 'e.g. "Task 2 · 20%" or ""' },
        steps: { type: 'array', items: {
          type: 'object', additionalProperties: false,
          required: ['title', 'what', 'why', 'how', 'commands', 'expect', 'pitfalls', 'doneWhen', 'looksDone'],
          properties: {
            title: { type: 'string', description: 'Short, starts with a verb.' },
            what: { type: 'string', description: 'What you are doing, in one or two plain sentences.' },
            why: { type: 'string', description: 'Why this step matters for the assignment, in one or two sentences.' },
            how: { type: 'string', description: 'Exactly how to do it, as numbered instructions simple enough to follow without thinking.' },
            commands: { type: 'array', description: 'Anything to type or run, each with a short label. Empty if none.', items: { type: 'object', additionalProperties: false, required: ['label', 'code'], properties: { label: { type: 'string' }, code: { type: 'string' } } } },
            expect: { type: 'string', description: 'What you should see when it worked.' },
            pitfalls: { type: 'array', items: { type: 'string' }, description: 'Common mistakes, at most 3. Empty if none.' },
            doneWhen: { type: 'string', description: 'How to know the step is finished.' },
            looksDone: { type: 'boolean', description: 'True only if the student\'s work provided shows this step is already done.' }
          } } }
      } } },
    submit: { type: 'object', additionalProperties: false, required: ['how', 'checklist'], properties: { how: { type: 'string' }, checklist: { type: 'array', items: { type: 'string' }, description: 'Final checks before handing in, from the handout\'s requirements.' } } },
    glossary: { type: 'array', description: 'Terms a beginner would not know, at most 12.', items: { type: 'object', additionalProperties: false, required: ['term', 'meaning'], properties: { term: { type: 'string' }, meaning: { type: 'string' } } } },
    handout: { type: 'string', description: 'The full text of the handout, copied faithfully in reading order (tasks, rules, examples, grading), lightly cleaned. If there is no handout, the assignment description as given. Never summarize here.' },
    openQuestions: { type: 'array', items: { type: 'string' }, description: 'Things the materials leave unclear, worth asking the professor. Empty if none.' }
  }
};

const SYSTEM = `You write step-by-step guides that walk a college student through one assignment, from setup to handing it in. The student will use your guide instead of opening the handout.

Keep it as simple as possible:
- Plain words, short sentences, one idea per sentence. Explain any term the first time it appears.
- Only the steps the work actually needs. No filler, no motivational lines, no repeating yourself.
- Each step small enough to do in one sitting, with instructions as concrete as "open Terminal, type this, press Return".

Follow the handout:
- When there is a handout, it is the source of truth. Use its parts and tasks, in its order, with its names, file names, commands, formats and grading weights. Every requirement in it must appear in some step or in the submit checklist.
- Don't add requirements the handout doesn't have. When something isn't specified, say so and put it in openQuestions.
- With no handout, work from the assignment description, and keep the guide short.

Academic honesty: follow the course's AI policy if one is given. Teach and explain; small examples are fine when they are not the graded answer. Never write the graded answers, solution code, proofs or essay text. For code, give the commands to set up, build, run and test, and describe the logic in words.

Formatting inside text fields: \`code\`, **bold**, "- " bullets, "1. " numbered lines, blank lines between paragraphs, and \`\`\` fenced blocks for multi-line code or output.`;

function courseInfo() {
  return [`COURSE: ${c ? `${c.code} ${c.title}${c.prof ? ' · ' + c.prof : ''}` : 'unknown'}`,
    c?.aiPolicy ? `COURSE AI POLICY: ${c.aiPolicy}` : 'COURSE AI POLICY: not recorded',
    c?.late ? `LATE WORK: ${c.late}` : ''].filter(Boolean).join('\n');
}
function lectureContext() {
  const help = lectureHelp(S, it);
  const out = [];
  for (const h of help.slice(0, 6)) {
    out.push(`- ${h.lec.date} ${h.lec.title}${h.why ? ` (why it helps: ${h.why})` : ''}`);
    for (const n of h.notes) out.push(`  ${n.title}: ${n.points.map((p) => p.t).join(' | ')}`);
  }
  if (c) for (const l of lecturesFor(S, c.id).slice(0, 10)) if (!help.some((h) => h.lec.id === l.id) && l.tldr) out.push(`- ${l.date} ${l.title}: ${l.tldr}`);
  return out.length ? `THE STUDENT'S LECTURE NOTES FOR THIS CLASS (from RecordNotes; use them to explain things the way the class did):\n${out.join('\n')}` : '';
}

async function build() {
  if (building) return;
  S = await load();
  if (!claudeReady()) { toast('Claude isn’t reachable: see Settings → Claude.'); return; }
  const pasted = ($('#pasteHandout')?.value || '').trim();
  const note = ($('#buildNote')?.value || '').trim();
  const files = [...(found?.files || []).filter((f) => f.on), ...added];
  if (pasted) files.push({ name: 'Handout (pasted)', kind: 'text', data: pasted, size: pasted.length, handout: true });
  const work = await workFiles({ prompt: true });
  const content = [];
  for (const f of files) {
    if (f.kind === 'pdf') content.push(pdfBlock(f.data, f.name));
    if (f.kind === 'image') content.push({ type: 'image', source: { type: 'base64', media_type: f.media, data: f.data } });
  }
  const handoutNames = files.filter((f) => f.handout).map((f) => f.name);
  const text = [
    `TODAY: ${new Date().toDateString()}. The student uses a Mac.`,
    courseInfo(),
    `ASSIGNMENT: ${it.title}\nType: ${it.type || 'assignment'} · Due: ${fmtDue(it.due)}${it.weight ? ` · ${it.weight}% of the course grade` : ''}`,
    it.details ? `WHAT THE PLANNER SAYS TO DO: ${it.details}` : '',
    it.brief ? `THE ASSIGNMENT AS POSTED ON MOODLE:\n${it.brief}` : '',
    (it.steps || []).length ? `STEPS LISTED ON THE COURSE SITE: ${it.steps.map((s) => s.text).join(' | ')}` : '',
    found?.pageText ? `THE ASSIGNMENT PAGE (${it.url}):\n${found.pageText}` : '',
    handoutNames.length ? `THE HANDOUT: ${handoutNames.join(', ')} (attached above or below). Follow it.` : 'THERE IS NO HANDOUT. Work from the description above.',
    ...files.filter((f) => f.kind === 'text').map((f) => `FILE ${f.name}${f.handout ? ' (handout)' : ''}:\n"""\n${f.data}\n"""`),
    lectureContext(),
    work.length ? `${workText(work)}\nSet looksDone on the steps this work already completes.` : 'The student has not shared their work yet; set looksDone to false everywhere.',
    note ? `A NOTE FROM THE STUDENT: ${note}` : '',
    'Write the guide.'
  ].filter(Boolean).join('\n\n');
  content.push({ type: 'text', text });

  building = true;
  G = { itemId, building: true, started: new Date().toISOString(), done: G?.done || {}, qa: G?.qa || {}, work: G?.work, data: G?.data || null };
  await save();
  renderBuilding(0);
  try {
    const data = await ask({ system: SYSTEM, content, schema: SCHEMA, effort: 'high', maxTokens: 64000, onText: (t) => renderBuilding(t.length, (t.match(/"looksDone"/g) || []).length) });
    let n = 0;
    for (const z of data.zones) for (const s of z.steps) s.id = 's' + (++n);
    const done = {};
    for (const s of data.zones.flatMap((z) => z.steps)) if (s.looksDone) done[s.id] = true;
    G = { itemId, data, built: new Date().toISOString(), sources: [...handoutNames, ...(found?.pageText ? ['Assignment page'] : []), ...(it.brief ? ['Moodle description'] : [])], hadHandout: handoutNames.length > 0, done, qa: {}, check: null, work: G.work };
    await save();
    building = false;
    added.length = 0;
    render();
    toast(`Guide ready: ${n} steps`);
  } catch (e) {
    building = false;
    G.building = false; await save();
    if (G.data) render(); else renderBuild();
    toast('The guide couldn’t be made: ' + e.message);
  }
}

function renderBuilding(chars, stepsSoFar = 0) {
  $('#view').innerHTML = `${head()}<section class="card"><div class="status"><div class="spin" aria-hidden="true"></div><div class="grow"><b>Claude is reading the assignment and writing your guide.</b>
    <div class="meta">${chars ? `${stepsSoFar} step${stepsSoFar === 1 ? '' : 's'} written so far…` : 'Reading the handout…'} This usually takes one to three minutes, using your Claude subscription. Keep this tab open.</div></div></div></section>`;
}

// ---------------------------------------------------------------- pages
function head() {
  const due = it.due ? new Date(it.due) : null;
  const left = due ? Math.round((due - Date.now()) / 3600000) : null;
  const when = due ? (left < 0 ? `was due ${fmtDue(it.due)}` : left < 48 ? `due in ${left} hours (${fmtDue(it.due)})` : `due ${fmtDue(it.due)}`) : 'no due date';
  return `<div class="page-head"><div><div class="eyebrow">${tag(c)} ${esc(c?.title || '')}</div><h1>${esc(it.title)}</h1><div class="card-sub" style="margin-top:4px">${esc(when)}${it.weight ? ` · ${it.weight}% of your grade` : ''}${G?.data?.timeEstimate ? ` · about ${esc(G.data.timeEstimate.replace(/^about\s+/i, ''))}` : ''}</div></div></div>`;
}

function renderBuild() {
  document.title = `Make a guide: ${it.title}`;
  const hasKey = claudeReady();
  const auto = found ? found.files : [];
  const lec = lectureHelp(S, it).length;
  const fileRow = (f, i, src) => `<div class="li"><span class="pill ${f.kind === 'pdf' ? 'new' : 'muted'}">${f.kind.toUpperCase()}</span><div class="grow">${esc(f.name)} <span class="meta">· ${kb(f.size)}${f.handout ? ' · handout' : ''}</span></div>${src === 'auto' ? `<label class="meta" style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-chg="foundOn" data-i="${i}" ${f.on ? 'checked' : ''}> Use</label>` : `<button class="icon-btn" data-act="rmAdded" data-i="${i}" aria-label="Remove ${esc(f.name)}">✕</button>`}</div>`;
  const anyHandout = auto.some((f) => f.on) || added.some((f) => f.handout);
  $('#topBtns').innerHTML = '';
  $('#view').innerHTML = `${head()}
    <section class="card">
      <div class="card-head"><h2>Make a step-by-step guide</h2></div>
      <p class="lead" style="margin:0">Claude reads this assignment and writes a simple guide that follows the handout: every step says what you’re doing, why, exactly how, and what you should see. You can tick steps off, link your work so Claude can check it, and ask about any step.</p>
      ${c?.aiPolicy ? `<div class="card-sub"><b>${esc(c.code)} AI rules:</b> ${esc(c.aiPolicy)} The guide follows them: it explains and walks you through the work, but won’t write graded answers.</div>` : ''}
      <div id="claudeSetup">${setupCard(cst)}</div>
      ${hasKey ? '' : `<div class="status warn"><div class="grow"><b>Claude isn’t reachable.</b> Guides run on your Claude subscription through Claude Code on this Mac. Open this from the planner’s Chrome extension with RecordNotes installed.</div><a class="btn sm" href="app.html#settings" target="_blank">Open Settings</a></div>`}
    </section>

    <section class="card" id="handoutCard" style="${anyHandout ? '' : 'border-color:var(--warn)'}">
      <div class="card-head"><h2>1. The handout</h2><span class="card-sub">The guide follows it step by step</span></div>
      ${found === null ? '<div class="status"><div class="spin" aria-hidden="true"></div><div class="grow">Looking for the handout on the assignment page…</div></div>' : ''}
      ${auto.length ? `<div class="card-sub">Found on the assignment page:</div><div class="list">${auto.map((f, i) => fileRow(f, i, 'auto')).join('')}</div>` : ''}
      ${found && !auto.length ? `<div class="status warn"><div class="grow"><b>No handout found.</b> ${esc(findMsg)} Add it below if there is one: upload the PDF, or paste its text.</div>${found.needHost ? `<button class="btn sm" data-act="allowHost">Allow and look again</button>` : `<button class="btn sm" data-act="findAgain">Look again</button>`}</div>` : ''}
      ${added.filter((f) => f.handout).length ? `<div class="card-sub">Added by you:</div><div class="list">${added.map((f, i) => f.handout ? fileRow(f, i, 'added') : '').join('')}</div>` : ''}
      <label class="drop" id="dropHandout"><input type="file" multiple accept=".pdf,.txt,.md,image/*,text/*" data-chg="addHandout" hidden><b>Add the handout</b><span class="meta">Click to choose a file, or drop it here. PDF, text or a screenshot.</span></label>
      <details ${$('#pasteHandout')?.value ? 'open' : ''}><summary class="card-sub" style="cursor:pointer">Or paste the handout text</summary><textarea id="pasteHandout" rows="7" style="width:100%;margin-top:8px" placeholder="Paste the assignment instructions here">${esc($('#pasteHandout')?.value || '')}</textarea></details>
    </section>

    <section class="card">
      <div class="card-head"><h2>2. Also read (optional)</h2></div>
      <div class="list">
        ${it.brief || it.details ? `<div class="li"><span class="pill muted">✓</span><div class="grow">The assignment description from ${it.key?.startsWith('m:') ? 'Moodle' : 'the planner'}</div></div>` : ''}
        ${lec ? `<div class="li"><span class="pill muted">✓</span><div class="grow">Your lecture notes from ${lec} lecture${lec > 1 ? 's' : ''} that help (RecordNotes)</div></div>` : ''}
        ${added.filter((f) => !f.handout).map((f, i) => fileRow(f, added.indexOf(f), 'added')).join('')}
      </div>
      <label class="drop sm"><input type="file" multiple data-chg="addOther" hidden><b>Add starter code, readings or slides</b></label>
      <div id="workBox" class="work"><div class="work-st"></div><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button class="btn sm" data-act="linkWork">Link my work so far</button><button class="btn sm link" id="forgetBtn" data-act="forgetWork" hidden>Forget</button><button id="checkBtn" hidden></button></div><input type="file" id="workPick" multiple hidden data-chg="workPick"></div>
      <label class="field">Anything Claude should know?<textarea id="buildNote" rows="2" placeholder="e.g. I already finished part 1. I use VS Code.">${esc($('#buildNote')?.value || '')}</textarea></label>
    </section>
    <div style="display:flex;justify-content:flex-end;gap:8px">${G?.data ? '<button class="btn" data-act="cancelRebuild">Back to the guide</button>' : ''}<button class="btn primary" data-act="build" ${hasKey && !setupNeeded(cst) ? '' : 'disabled'}>${G?.data ? 'Rebuild the guide' : 'Make the guide'}</button></div>`;
  renderWork();
}

function stepHtml(s, n, next) {
  const done = !!G.done[s.id];
  const chk = G.check?.steps?.find((x) => x.id === s.id);
  const qa = G.qa[s.id] || [];
  return `<article class="step ${done ? 'isdone' : ''} ${s.id === next ? 'isnext' : ''}" id="${s.id}">
    <div class="sh"><span class="num mono">${n}</span><h3>${esc(s.title)}</h3><span class="pill ${done ? 'ok' : s.id === next ? 'new' : 'muted'}">${done ? 'Done' : s.id === next ? 'Up next' : 'To do'}</span></div>
    <div class="sb">
      <div class="sec"><div class="lab">What you’re doing</div><div class="prose">${fmt(s.what)}</div></div>
      <div class="sec"><div class="lab">Why</div><div class="prose">${fmt(s.why)}</div></div>
      <div class="sec"><div class="lab">How</div><div class="prose">${fmt(s.how)}</div></div>
      ${s.commands.length ? `<div class="sec"><div class="lab">Type or run</div>${s.commands.map((cm) => `<div class="cmd"><div class="meta">${esc(cm.label)}</div><div class="cb"><pre><code>${esc(cm.code)}</code></pre></div></div>`).join('')}</div>` : ''}
      <div class="sec"><div class="lab">You should see</div><div class="prose">${fmt(s.expect)}</div></div>
      ${s.pitfalls.length ? `<div class="sec"><div class="lab">Watch out for</div><ul>${s.pitfalls.map((p) => `<li>${fmt(p).replace(/^<p>|<\/p>$/g, '')}</li>`).join('')}</ul></div>` : ''}
      <div class="sec"><div class="lab">Done when</div><div class="prose">${fmt(s.doneWhen)}</div></div>
      ${chk ? `<div class="chk ${chk.status}"><b>Claude’s check (${esc(new Date(G.check.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}):</b> ${esc({ done: 'looks done', partial: 'partly done', todo: 'not started' }[chk.status] || chk.status)}. ${esc(chk.note)}</div>` : ''}
    </div>
    <div class="sf">
      <label class="tick"><input type="checkbox" data-chg="tick" data-id="${s.id}" ${done ? 'checked' : ''}> I’ve done this step</label>
      <details class="ask" ${qa.length ? 'open' : ''}><summary>Ask about this step${qa.length ? ` (${qa.length})` : ''}</summary>
        <div class="qa">${qa.map((x) => `<div class="q">${esc(x.q)}</div><div class="a prose">${fmt(x.a)}</div>`).join('')}</div>
        <div class="ask-row"><textarea rows="2" placeholder="What’s confusing? Paste an error message too." data-q="${s.id}"></textarea><button class="btn sm primary" data-act="ask" data-id="${s.id}">Ask</button></div>
        <div class="ans" data-ans="${s.id}"></div>
      </details>
    </div>
  </article>`;
}

function render() {
  if (!G?.data) { renderBuild(); return; }
  const d = G.data;
  document.title = `Guide: ${it.title}`;
  const all = steps();
  const next = all.find((s) => !G.done[s.id])?.id;
  const nDone = all.filter((s) => G.done[s.id]).length;
  let n = 0;
  $('#topBtns').innerHTML = `${it.url ? `<a class="btn ghost-dark" href="${esc(it.url)}" target="_blank" rel="noopener">Open in ${it.key?.startsWith('m:') ? 'Moodle' : 'course site'}</a>` : ''}<button class="btn ghost-dark" data-act="rebuild">Rebuild or add handout</button>`;
  $('#view').innerHTML = `${head()}
    <nav class="route" aria-label="Steps">${d.zones.map((z) => `<div class="zone" style="flex:${z.steps.length}"><div class="zl"><b>${esc(z.title)}</b>${z.gradeNote ? ` <span class="meta">${esc(z.gradeNote)}</span>` : ''}</div><div class="stns">${z.steps.map((s) => { n++; return `<a href="#${s.id}" class="stn ${G.done[s.id] ? 'done' : ''} ${s.id === next ? 'next' : ''}" title="${n}. ${esc(s.title)}"><span class="mono">${n}</span></a>`; }).join('')}</div></div>`).join('')}</nav>
    <div class="meter">${next ? `<b>${nDone} of ${all.length} steps done.</b> Up next: <a href="#${next}">step ${all.findIndex((s) => s.id === next) + 1}, ${esc(all.find((s) => s.id === next).title)}</a>` : `<b>All ${all.length} steps done.</b> Go through the checklist at the bottom, then hand it in.`}</div>
    ${G.hadHandout ? '' : `<div class="status warn"><div class="grow"><b>This guide was made without a handout.</b> If the assignment has one, add it and rebuild so the guide follows it exactly.</div><button class="btn sm" data-act="rebuild">Add handout</button></div>`}

    <section class="card">
      <div class="card-head"><h2>The assignment, in plain words</h2></div>
      <div class="prose">${fmt(d.summary)}</div>
      <div class="prose meta-why">${fmt(d.purpose)}</div>
      ${d.grading.length ? `<table class="tbl"><tbody>${d.grading.map((g) => `<tr><td style="white-space:nowrap"><b>${esc(g.part)}</b></td><td style="width:100%">${esc(g.what)}</td><td class="mono">${esc(g.weight)}</td></tr>`).join('')}</tbody></table>` : ''}
      ${d.before.length ? `<div><div class="lab">Before you start</div><ul>${d.before.map((x) => `<li>${fmt(x).replace(/^<p>|<\/p>$/g, '')}</li>`).join('')}</ul></div>` : ''}
      ${c?.aiPolicy || c?.late ? `<div class="card-sub">${c.aiPolicy ? `<b>${esc(c.code)} AI rules:</b> ${esc(c.aiPolicy)} ` : ''}${c.late ? `<b>Late work:</b> ${esc(c.late)}` : ''}</div>` : ''}
      <details><summary class="card-sub" style="cursor:pointer">The full assignment text${G.sources?.length ? ` (from ${esc(G.sources.join(', '))})` : ''}</summary><div class="prose handout">${fmt(d.handout)}</div></details>
    </section>

    <section class="card" id="workBox">
      <div class="card-head"><h2>Your work</h2></div>
      <div class="work-st"></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><button class="btn sm" data-act="linkWork">Link my work</button><button class="btn sm primary" id="checkBtn" data-act="check">Check my progress</button><button class="btn sm link" id="forgetBtn" data-act="forgetWork" hidden>Forget file</button><input type="file" id="workPick" multiple hidden data-chg="workPick"></div>
      <div class="ans" id="checkAns">${G.check ? `<div class="prose">${fmt(G.check.summary)}</div>` : ''}</div>
    </section>

    ${(() => { n = 0; return d.zones.map((z) => `<section class="zone-sec"><div class="zone-h"><h2>${esc(z.title)}</h2>${z.gradeNote ? `<span class="pill new">${esc(z.gradeNote)}</span>` : ''}</div>${z.steps.map((s) => stepHtml(s, ++n, next)).join('')}</section>`).join(''); })()}

    <section class="card">
      <div class="card-head"><h2>Handing it in</h2></div>
      <div class="prose">${fmt(d.submit.how)}</div>
      <div class="list">${d.submit.checklist.map((x, i) => `<label class="li tick"><input type="checkbox" data-chg="subTick" data-i="${i}" ${G.sub?.[i] ? 'checked' : ''}> <span class="grow">${fmt(x).replace(/^<p>|<\/p>$/g, '')}</span></label>`).join('')}</div>
    </section>
    ${d.openQuestions.length ? `<section class="card"><div class="card-head"><h2>Worth asking your professor</h2></div><ul>${d.openQuestions.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></section>` : ''}
    ${d.glossary.length ? `<section class="card"><div class="card-head"><h2>Words to know</h2></div><dl class="gloss">${d.glossary.map((g) => `<dt>${esc(g.term)}</dt><dd>${fmt(g.meaning).replace(/^<p>|<\/p>$/g, '')}</dd>`).join('')}</dl></section>` : ''}
    <section class="card"><div class="card-head"><h2>Stuck on something else?</h2><span class="card-sub">Ask anything about this assignment, or paste an error</span></div>
      <div class="qa">${(G.qa.general || []).map((x) => `<div class="q">${esc(x.q)}</div><div class="a prose">${fmt(x.a)}</div>`).join('')}</div>
      <div class="ask-row"><textarea rows="3" data-q="general" placeholder="Your question, error message or code"></textarea><button class="btn sm primary" data-act="ask" data-id="general">Ask</button></div><div class="ans" data-ans="general"></div></section>
    <p class="meta" style="text-align:center">Made ${esc(new Date(G.built).toLocaleString())} by Claude from ${esc((G.sources || []).join(', ') || 'the assignment description')}. Check anything important against the handout.</p>`;
  $$('.cb').forEach((cb) => { if (cb.querySelector('.copy')) return; const b = document.createElement('button'); b.className = 'copy'; b.type = 'button'; b.textContent = 'Copy'; b.onclick = async () => { try { await navigator.clipboard.writeText(cb.querySelector('pre').innerText); b.textContent = 'Copied'; } catch { b.textContent = 'Select and copy'; } setTimeout(() => { b.textContent = 'Copy'; }, 1600); }; cb.appendChild(b); });
  renderWork();
}

// ---------------------------------------------------------------- asking and checking
function guideOutline() {
  let n = 0;
  return G.data.zones.map((z) => `${z.title}${z.gradeNote ? ` (${z.gradeNote})` : ''}\n${z.steps.map((s) => `  ${++n}. [${s.id}] ${s.title}: ${s.what}${G.done[s.id] ? ' (student marked done)' : ''}`).join('\n')}`).join('\n');
}
const qaSystem = () => `You help a student with one assignment: ${c ? c.code + ' ' : ''}${it.title}. ${c?.aiPolicy ? `The course's AI policy: ${c.aiPolicy}. Follow it.` : ''}
Answer in plain, friendly, short sentences, for someone new to the topic. Explain why, not just what. Give hints, commands and small examples, and help find bugs in code they paste or link (point to line numbers). Don't write the graded answer or the full solution; if asked, explain the approach and help them write it themselves.
The assignment text below is the source of truth. Quote it when it matters. If the guide and the assignment disagree, say so and follow the assignment.
Use \`code\`, **bold**, "- " bullets and \`\`\` blocks for code. Keep it focused on the question.`;

async function askStep(id, btn) {
  const ta = $(`[data-q="${id}"]`), out = $(`[data-ans="${id}"]`);
  const question = ta.value.trim();
  if (!question) { ta.focus(); return; }
  S = await load();
  if (!claudeReady()) { toast('Claude isn’t reachable: see Settings → Claude.'); return; }
  btn.disabled = true; out.innerHTML = '<div class="meta">Thinking…</div>';
  const step = steps().find((s) => s.id === id);
  const prev = (G.qa[id] || []).slice(-4).map((x) => `Q: ${x.q}\nA: ${x.a}`).join('\n\n');
  const work = await workFiles({ prompt: true });
  const content = [
    `THE ASSIGNMENT TEXT:\n"""\n${G.data.handout}\n"""`,
    `THE GUIDE'S STEPS:\n${guideOutline()}`,
    step ? `THE STEP THEY'RE ASKING ABOUT: ${step.title}\nWhat: ${step.what}\nHow: ${step.how}\nCommands: ${step.commands.map((x) => x.code).join(' ; ') || 'none'}\nExpected: ${step.expect}` : 'A GENERAL QUESTION ABOUT THE ASSIGNMENT.',
    work.length ? workText(work) : 'They have not linked their work file.',
    prev ? `EARLIER QUESTIONS ON THIS:\n${prev}` : '',
    `QUESTION: ${question}`
  ].filter(Boolean).join('\n\n');
  try {
    const a = await ask({ system: qaSystem(), content, effort: 'medium', maxTokens: 16000, onText: (t) => { out.innerHTML = `<div class="q">${esc(question)}</div><div class="a prose">${fmt(t)}</div>`; } });
    G.qa[id] = [...(G.qa[id] || []), { q: question, a, at: new Date().toISOString() }];
    await save();
    ta.value = '';
    render();
    document.getElementById(id)?.querySelector('.ask')?.setAttribute('open', '');
  } catch (e) { out.innerHTML = `<div class="flag">${esc(e.message)}</div>`; }
  btn.disabled = false;
}

const CHECK_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['summary', 'steps'],
  properties: {
    summary: { type: 'string', description: 'Two to four plain sentences: where the student is and what to do next.' },
    steps: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'status', 'note'], properties: { id: { type: 'string' }, status: { type: 'string', enum: ['done', 'partial', 'todo'] }, note: { type: 'string', description: 'One sentence, pointing to line numbers when useful.' } } } }
  }
};
async function check(btn) {
  S = await load();
  if (!claudeReady()) { toast('Claude isn’t reachable: see Settings → Claude.'); return; }
  const work = await workFiles({ prompt: true });
  if (!work.length) { toast('Link your work file first.'); return; }
  btn.disabled = true; $('#checkAns').innerHTML = '<div class="meta">Claude is reading your work…</div>';
  try {
    const r = await ask({
      system: 'You check a student\'s progress on an assignment against a step-by-step guide. Judge each step only from the work you are shown; for steps that can\'t be seen in the files (installing software, reading), say "can\'t tell from the file" and use "todo" unless the student marked it done. Be plain and brief. Don\'t write solutions.',
      content: `THE ASSIGNMENT TEXT:\n"""\n${G.data.handout}\n"""\n\nTHE GUIDE'S STEPS:\n${steps().map((s) => `[${s.id}] ${s.title}. Done when: ${s.doneWhen}${G.done[s.id] ? ' (student marked done)' : ''}`).join('\n')}\n\n${workText(work)}\n\nCheck each step.`,
      schema: CHECK_SCHEMA, effort: 'medium', maxTokens: 16000
    });
    G.check = { ...r, at: new Date().toISOString() };
    for (const s of r.steps) if (s.status === 'done') G.done[s.id] = true;
    await save(); render();
    toast('Checked. Steps that look done are ticked.');
  } catch (e) { $('#checkAns').innerHTML = `<div class="flag">${esc(e.message)}</div>`; btn.disabled = false; }
}

// ---------------------------------------------------------------- events
const ACT = {
  build: () => build(),
  rebuild: () => { renderBuild(); window.scrollTo(0, 0); },
  cancelRebuild: () => render(),
  findAgain: async () => { found = null; renderBuild(); found = await findHandout(); renderBuild(); },
  allowHost: async () => { try { await chrome.permissions.request({ origins: [found.needHost + '/*'] }); } catch { /* declined */ } found = null; renderBuild(); found = await findHandout(); renderBuild(); },
  rmAdded: (el) => { added.splice(Number(el.dataset.i), 1); renderBuild(); },
  linkWork: () => linkWork(),
  forgetWork: async () => { await setHandles([]); G.work = []; await save(); renderWork(); },
  ask: (el) => askStep(el.dataset.id, el),
  check: (el) => check(el),
  copyCmd: (el) => { navigator.clipboard.writeText(el.dataset.cmd).then(() => toast('Copied. Paste it in Terminal.'), () => toast(el.dataset.cmd)); },
  checkClaude: async () => { cst = await subscriptionStatus(); showSetup(); toast(setupNeeded(cst) ? 'Not connected yet: follow the step shown.' : 'Claude is connected to your subscription.'); }
};

// Claude's setup state (your subscription through Claude Code). Shown on the build screen without re-rendering it,
// so a pasted handout isn't lost.
let cst = null;
function showSetup() {
  const box = $('#claudeSetup'); if (box) box.innerHTML = setupCard(cst);
  const b = $('[data-act="build"]'); if (b && claudeReady()) b.disabled = !!setupNeeded(cst);
}
document.addEventListener('click', (e) => { const el = e.target.closest('[data-act]'); if (el && ACT[el.dataset.act]) { e.preventDefault(); ACT[el.dataset.act](el, e); } });
document.addEventListener('change', async (e) => {
  const el = e.target, k = el.dataset.chg;
  if (k === 'tick') { G.done[el.dataset.id] = el.checked; await save(); const y = window.scrollY; render(); window.scrollTo(0, y); }
  if (k === 'subTick') { G.sub = { ...(G.sub || {}), [el.dataset.i]: el.checked }; await save(); }
  if (k === 'foundOn') { found.files[Number(el.dataset.i)].on = el.checked; renderBuild(); }
  if (k === 'addHandout') { await addFiles(el.files, true); }
  if (k === 'addOther') { await addFiles(el.files, false); }
  if (k === 'workPick') { await takeWork(el.files); el.value = ''; }
});
document.addEventListener('dragover', (e) => { const d = e.target.closest?.('.drop'); if (d) { e.preventDefault(); d.classList.add('over'); } });
document.addEventListener('dragleave', (e) => { e.target.closest?.('.drop')?.classList.remove('over'); });
document.addEventListener('drop', (e) => { const d = e.target.closest?.('.drop'); if (!d) return; e.preventDefault(); d.classList.remove('over'); addFiles(e.dataTransfer.files, d.id === 'dropHandout'); });
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.target.dataset?.q) $(`[data-act="ask"][data-id="${e.target.dataset.q}"]`)?.click(); });

(async () => {
  S = await load(); applyTheme();
  it = S.items.find((x) => x.id === itemId);
  if (!it) { $('#view').innerHTML = '<div class="empty">This assignment isn’t in the planner anymore.</div>'; return; }
  c = S.courses.find((x) => x.id === it.courseId);
  $('#topTitle').textContent = `${c ? c.code + ' · ' : ''}${it.title}`;
  G = await getGuide(itemId);
  if (G?.data) { if (G.building) { G.building = false; await save(); } render(); if (location.hash) document.querySelector(location.hash)?.scrollIntoView(); return; }
  G = G || { itemId, done: {}, qa: {} };
  renderBuild();
  if (claudeReady()) subscriptionStatus().then((st) => { cst = st; showSetup(); });
  found = await findHandout();
  renderBuild();
})();
