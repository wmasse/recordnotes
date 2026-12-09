import { load, save, erase, onExternalChange, uid, isExtension } from './src/store.js';
import { runSync, fetchMoodle, wesmapsLookup, termCode, courseCode } from './src/sync.js';
import { subscriptionStatus, setupCard } from './src/ai.js';
import { buildICS } from './src/ics.js';
import { linkMap, lecturesFor, pdfsFor, missedClasses, launchFor, openNotes, openFile, revealFile, guessCourse, lectureHelp } from './src/bridge.js';
import { guideIndex, archiveIndex, onLibraryChange } from './src/library.js';
import { recordSemester } from './src/archive.js';
import {
  DAY, DAYS, DAYS_LONG, MONTHS, pad, ymd, parseYmd, atTime, startOfDay, addDays, startOfWeek, minutes,
  fmtTime, fmtHHMM, fmtDate, fmtDue, relDue, inBreak, eventsBetween, weekOfSemester
} from './src/schedule.js';

// ---------------------------------------------------------------- state
let S = null;
let lastJSON = '';
const ui = { guides: {}, archives: {}, claude: null, calMode: 'week', calAnchor: startOfDay(new Date()), monthAnchor: new Date(), asg: { course: 'all', status: 'open', q: '' }, todoAdd: false };
const ROUTES = [['dashboard', 'Dashboard'], ['calendar', 'Calendar'], ['assignments', 'Assignments'], ['todo', 'To-do'], ['classes', 'Classes'], ['gym', 'Gym'], ['grades', 'Grades'], ['settings', 'Settings']];
const TYPES = ['assignment', 'reading', 'quiz', 'exam', 'project', 'paper', 'post', 'signup'];
const PALETTE = ['#2B59C3', '#0E8A7B', '#6A4FE0', '#C42D45', '#C2700F', '#7A5C2E', '#9A3B8F', '#4B5875'];

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const route = () => (location.hash.slice(1).split('?')[0] || 'dashboard');

async function commit(fn, { rerender = true } = {}) {
  fn(S);
  lastJSON = JSON.stringify(S);
  await save(S);
  if (rerender) render();
}
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 3200);
}

const sem = () => S.semesters.find((s) => s.id === S.viewSemester) || S.semesters.find((s) => s.id === S.currentSemester);
const courses = () => S.courses.filter((c) => c.semester === sem().id);
const course = (id) => S.courses.find((c) => c.id === id);
const items = () => { const ids = new Set(courses().map((c) => c.id)); return S.items.filter((i) => ids.has(i.courseId)); };
const openItems = () => items().filter((i) => !i.done);
const byDue = (a, b) => (a.due ? +new Date(a.due) : Infinity) - (b.due ? +new Date(b.due) : Infinity);
const tint = (color, pct = 14) => `color-mix(in srgb, ${color} ${pct}%, transparent)`;
const tag = (c) => c ? `<span class="tag" style="color:color-mix(in srgb, ${c.color} 82%, var(--ink));background:${tint(c.color)}">${esc(c.code)}</span>` : '';
const localInput = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const sw = (attrs, on) => `<label class="sw"><input type="checkbox" ${attrs} ${on ? 'checked' : ''}><span></span></label>`;
// RecordNotes link
const rnOn = () => S.rn && S.rn.status === 'ok';
const lecOn = (courseId, date) => rnOn() && lecturesFor(S, courseId).find((l) => l.date === date);
const rnLinked = (courseId) => rnOn() && Object.values(linkMap(S)).includes(courseId);
const pdfBtns = (list) => list.map((p) => `<button class="btn sm" data-act="rnOpen" data-path="${esc(p.path)}" title="${esc(p.file)}">${p.kind === 'full' ? 'Full explanation' : p.kind === 'guide' ? 'Study guide' : 'Notes PDF'}</button>`).join('');
const typeLabel = (t) => ({ post: 'Forum post', signup: 'Sign-up' }[t] || (t ? t[0].toUpperCase() + t.slice(1) : 'Task'));

// ---------------------------------------------------------------- boot
// Loaded unpacked: when manifest.json on disk has changed (new permissions, files), reload the extension so it
// takes effect, at most once every 10 minutes.
async function reloadIfManifestChanged() {
  if (!isExtension) return false;
  try {
    const disk = await (await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })).json();
    const live = chrome.runtime.getManifest();
    const pick = (m) => JSON.stringify([m.version, m.permissions, m.host_permissions, m.background]);
    if (pick(disk) === pick(live)) return false;
    const { lastSelfReload = 0 } = await chrome.storage.local.get('lastSelfReload');
    if (Date.now() - lastSelfReload < 10 * 60000) return false;
    await chrome.storage.local.set({ lastSelfReload: Date.now() });
    chrome.runtime.reload();
    return true;
  } catch { return false; }
}

async function boot() {
  if (await reloadIfManifestChanged()) return;
  S = await load();
  lastJSON = JSON.stringify(S);
  await loadLibrary();
  onLibraryChange(() => loadLibrary().then(() => { if (!$('#dlg').open) render(); }));
  onExternalChange((v) => { const j = JSON.stringify(v); if (j !== lastJSON) { S = v; lastJSON = j; if (!$('#dlg').open) render(); } });
  window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  setInterval(() => { if (!$('#dlg').open && !document.activeElement?.matches('input,textarea,select')) render(); }, 60000);
  render();
  if (isExtension && (!S.sync.last || Date.now() - new Date(S.sync.last) > 30 * 60000)) doSync(true);
  if (isExtension) chrome.runtime.sendMessage({ type: 'bridge' }).catch(() => {});
  // Is Claude (your subscription, through Claude Code) ready? If not, the dashboard and Settings show how to set it up.
  if (isExtension) subscriptionStatus().then((st) => { ui.claude = st; if (!$('#dlg').open) render(); });
}

// Which assignments have guides, and which semesters have summaries (see src/library.js).
async function loadLibrary() { [ui.guides, ui.archives] = await Promise.all([guideIndex(), archiveIndex()]); }
const openGuide = (id) => window.open(`guide.html?item=${encodeURIComponent(id)}`, '_blank');
const openSummary = (semId, write = false) => window.open(`summary.html?sem=${encodeURIComponent(semId)}${write ? '&write=1' : ''}`, '_blank');

function applyTheme() {
  const r = document.documentElement;
  const t = S.settings.theme;
  r.dataset.theme = t === 'system' ? '' : t;
  r.classList.toggle('auto-dark', t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  r.dataset.density = S.settings.density;
  r.style.setProperty('--accent', S.settings.accent || '#2B59C3');
}

// ---------------------------------------------------------------- chrome
function renderChrome() {
  const r = route();
  const soon = openItems().filter((i) => i.due && new Date(i.due) - Date.now() < 7 * DAY).length;
  const todos = S.todos.filter((t) => !t.done).length;
  const counts = { assignments: soon, todo: todos };
  $('#nav').innerHTML = ROUTES.map(([id, label]) => `<a href="#${id}" ${r === id ? 'aria-current="page"' : ''}>${label}${counts[id] ? `<span class="count">${counts[id]}</span>` : ''}</a>`).join('');
  $('#semSelect').innerHTML = S.semesters.map((s) => `<option value="${s.id}" ${s.id === sem().id ? 'selected' : ''}>${esc(s.name)}${s.archived ? ' (past)' : ''}</option>`).join('');
  const st = $('#syncStatus');
  const sy = S.sync;
  st.className = 'sync-status' + (sy.status === 'signin' || sy.status === 'error' ? ' bad' : '');
  st.textContent = sy.status === 'signin' ? 'Moodle sign-in needed' : sy.status === 'error' ? 'Sync problem' : sy.last ? `Synced ${fmtTime(new Date(sy.last))}` : 'Not synced yet';

  const b = $('#banner');
  let msg = '';
  if (!isExtension) msg = `<span>Preview mode: this page can’t reach Moodle. Install it as a Chrome extension to sync (see README).</span>`;
  else if (sy.status === 'signin') msg = `<span>Moodle needs you to sign in before it can be checked.</span><a class="btn sm" href="${esc(S.settings.moodleBase)}/my/" target="_blank" rel="noopener">Open Moodle</a><button class="btn sm" data-act="sync">I signed in, sync now</button>`;
  else if (S.inbox.length) {
    const fromLec = S.inbox.filter((i) => i.from === 'lecture').length, fromWeb = S.inbox.length - fromLec;
    const where = [fromWeb ? `${fromWeb} on course websites` : '', fromLec ? `${fromLec} mentioned in your lectures` : ''].filter(Boolean).join(' and ');
    msg = `<span>${S.inbox.length} possible item${S.inbox.length > 1 ? 's' : ''} to review: ${where}.</span><a class="btn sm" href="#assignments">Review</a>`;
  }
  if (sem().archived) msg = `<span>You’re looking at a past semester (${esc(sem().name)}).</span>${ui.archives[sem().id] ? `<button class="btn sm" data-act="openSummary" data-id="${sem().id}">Semester summary</button>` : ''}<button class="btn sm" data-act="viewCurrent">Back to current</button>`;
  b.hidden = !msg; b.innerHTML = msg;
  b.classList.toggle('bad', sy.status === 'signin');
}

function render() {
  applyTheme();
  renderChrome();
  const r = route();
  const v = VIEWS[r] || VIEWS.dashboard;
  $('#view').innerHTML = v();
  // app.html#settings?s=semesters (e.g. from the RecordNotes Dock menu) opens at that section.
  const sec = new URLSearchParams(location.hash.split('?')[1] || '').get('s');
  if (sec && render.went !== location.hash) { render.went = location.hash; requestAnimationFrame(() => document.getElementById('s-' + sec)?.scrollIntoView({ block: 'start' })); }
  document.title = `${(ROUTES.find((x) => x[0] === r) || ROUTES[0])[1]} · Semester Planner`;
}

// ---------------------------------------------------------------- shared pieces
function monthGrid(anchor, { big = false } = {}) {
  const s = sem();
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const ws = S.settings.weekStart;
  const gridStart = startOfWeek(first, ws);
  const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
  const gridEnd = addDays(startOfWeek(last, ws), 7);
  const evs = eventsBetween(S, s, gridStart, gridEnd, { classes: false, gym: false });
  const today = ymd(new Date());
  const dow = [...Array(7)].map((_, i) => `<span>${DAYS[(i + ws) % 7]}</span>`).join('');
  let cells = '';
  for (let d = gridStart; d < gridEnd; d = addDays(d, 1)) {
    const k = ymd(d);
    const out = d.getMonth() !== anchor.getMonth();
    const brk = inBreak(s, d);
    const dayEvs = evs.filter((e) => ymd(e.start) === k);
    const max = big ? 4 : 2;
    const cls = ['cal-cell', big ? 'big' : '', out ? 'out' : '', k === today ? 'today' : k < today ? 'past' : '', brk && !out ? 'brk' : ''].join(' ');
    const evHtml = dayEvs.slice(0, max).map((e) => {
      const overdue = e.kind === 'due' && !e.done && e.start < new Date();
      const col = overdue ? 'var(--bad)' : e.kind === 'todo' ? 'var(--muted)' : `color-mix(in srgb, ${e.color} 85%, var(--ink))`;
      const bg = e.kind === 'todo' ? '' : `background:${overdue ? 'var(--bad-soft)' : tint(e.color, 14)}`;
      return `<span class="ev ${e.kind === 'todo' ? 'todo' : 'tagged'} ${e.done ? 'done' : ''}" style="color:${col};${bg}" title="${esc(e.title)}">${esc(big ? e.title : (e.sub || e.title))}</span>`;
    }).join('') + (dayEvs.length > max ? `<span class="ev faint">+${dayEvs.length - max} more</span>` : '') + (brk && !out && !dayEvs.length && (big || d.getDay() === 3) ? `<span class="ev faint" style="font-weight:500">${esc(brk.name)}</span>` : '');
    cells += `<div class="${cls}" data-act="gotoDay" data-day="${k}">${d.getDate()}${k === today ? '<span class="ev" style="color:#fff">Today</span>' : ''}${evHtml}</div>`;
  }
  return `<div class="cal-dow">${dow}</div><div class="cal-grid">${cells}</div>`;
}

function lanes(evs) {
  const ends = [];
  for (const e of evs) {
    let l = ends.findIndex((t) => t <= e.start);
    if (l < 0) { l = ends.length; ends.push(e.end); } else ends[l] = e.end;
    e.lane = l;
  }
  const n = Math.max(1, ends.length);
  evs.forEach((e) => { e.lanes = n; });
}

function blocksFor(dayEvs, minH, PX) {
  const timed = dayEvs.filter((e) => e.kind === 'class' || e.kind === 'gym');
  lanes(timed);
  let html = '';
  for (const e of timed) {
    const top = ((e.start.getHours() * 60 + e.start.getMinutes()) - minH * 60) / 60 * PX;
    const h = Math.max(20, (e.end - e.start) / 3600000 * PX - 2);
    const w = 100 / e.lanes;
    const style = `top:${top}px;height:${h}px;left:calc(${e.lane * w}% + 4px);width:calc(${w}% - 8px);right:auto;`;
    if (e.kind === 'gym') html += `<div class="blk gym" style="${style}" data-act="go" data-to="gym"><b>${esc(e.title)}</b>${fmtTime(e.start)}</div>`;
    else {
      const lec = lecOn(e.courseId, ymd(e.start));
      html += `<div class="blk" style="${style}background:${tint(e.color, 16)};border-color:${e.color};color:color-mix(in srgb, ${e.color} 80%, var(--ink))" data-act="go" data-to="classes" ${lec ? `title="${esc(lec.title || 'Notes taken')}"` : ''}><b>${esc(e.title)}${lec ? ' · Notes ✓' : ''}</b>${fmtTime(e.start)}–${fmtTime(e.end)}${e.sub ? ` · ${esc(e.sub)}` : ''}</div>`;
    }
  }
  for (const e of dayEvs.filter((x) => x.kind === 'due')) {
    const mins = Math.min(e.start.getHours() * 60 + e.start.getMinutes(), 23 * 60 + 40);
    const top = (mins - minH * 60) / 60 * PX;
    const over = !e.done && e.start < new Date();
    const col = over ? 'var(--bad)' : e.color;
    html += `<div class="dueline" style="top:${top}px;border-color:${col};${e.done ? 'opacity:.45' : ''}" data-act="openItem" data-id="${e.itemId}" title="${esc(e.title)} · due ${fmtTime(e.start)}"><span style="background:${col}">${esc(e.sub)} ${esc(e.title)}</span></div>`;
  }
  return html;
}

function weekGrid(anchor) {
  const s = sem();
  const ws = startOfWeek(anchor, S.settings.weekStart);
  const we = addDays(ws, 7);
  const evs = eventsBetween(S, s, ws, we);
  let minH = 8, maxH = 22;
  for (const e of evs) if (!e.allDay) { minH = Math.min(minH, e.start.getHours()); maxH = Math.max(maxH, Math.ceil((e.end.getHours() * 60 + e.end.getMinutes()) / 60)); }
  maxH = Math.min(24, maxH);
  const PX = 46, H = (maxH - minH) * PX;
  const today = ymd(new Date());
  let head = '<div class="wk-h" style="border-left:0"></div>';
  let cols = `<div class="wk-gut" style="height:${H}px">${[...Array(maxH - minH)].map((_, i) => i ? `<span style="top:${i * PX}px">${fmtTime(atTime(new Date(), `${minH + i}:00`)).replace(' ', '')}</span>` : '').join('')}</div>`;
  for (let i = 0; i < 7; i++) {
    const d = addDays(ws, i); const k = ymd(d);
    const dayEvs = evs.filter((e) => ymd(e.start) === k);
    const allDay = dayEvs.filter((e) => e.kind === 'todo');
    const brk = inBreak(s, d);
    head += `<div class="wk-h ${k === today ? 'today' : ''}"><span class="muted">${DAYS[d.getDay()]}</span><span class="d">${d.getDate()}</span><div class="alld">${brk ? `<span class="ev faint">${esc(brk.name)}</span>` : ''}${allDay.map((e) => `<span class="ev todo ${e.done ? 'done' : ''}" style="color:var(--muted)">${esc(e.title)}</span>`).join('')}</div></div>`;
    let now = '';
    if (k === today) { const n = new Date(); const m = n.getHours() * 60 + n.getMinutes(); if (m >= minH * 60 && m <= maxH * 60) now = `<div class="nowline" style="top:${(m - minH * 60) / 60 * PX}px"></div>`; }
    cols += `<div class="wk-col ${k === today ? 'today' : ''} ${brk ? 'brk' : ''}" style="height:${H}px;background-size:100% ${PX}px">${blocksFor(dayEvs, minH, PX)}${now}</div>`;
  }
  return `<div class="wk">${head}${cols}</div>`;
}

function itemRow(it, { showCourse = true } = {}) {
  const c = course(it.courseId);
  const r = relDue(it.due);
  const steps = it.steps || [];
  const sd = steps.filter((x) => x.done).length;
  const help = !it.done && rnOn() ? lectureHelp(S, it).length : 0;
  const meta = [typeLabel(it.type), it.weight ? `${it.weight}% of grade` : '', steps.length ? `${sd}/${steps.length} steps` : '', ].filter(Boolean).join(' · ');
  const helpHtml = help ? `${meta ? ' · ' : ''}<span class="help-n">notes from ${help} lecture${help > 1 ? 's' : ''} help</span>` : '';
  return `<div class="li ${it.done ? 'done' : ''}">
    <input type="checkbox" aria-label="Mark ${esc(it.title)} done" data-chg="toggleItem" data-id="${it.id}" ${it.done ? 'checked' : ''}>
    ${showCourse ? tag(c) : ''}
    <div class="grow"><div class="title" data-act="openItem" data-id="${it.id}">${esc(it.title)} ${it.isNew ? '<span class="pill new">New</span>' : ''}</div>
      <div class="meta">${esc(meta)}${helpHtml}${it.flag ? ` · <span class="flag">${esc(it.flag.split('.')[0])}</span>` : ''}${it.doneBy === 'moodle' ? ' · Submitted on Moodle' : ''}</div></div>
    ${guideBtn(it)}
    <span class="meta mono">${esc(fmtDue(it.due))}</span>
    ${it.done ? '' : `<span class="pill ${r.tone}">${esc(r.text)}</span>`}
  </div>`;
}

// The step-by-step guide for an assignment (guide.html): "Make guide" until there is one, then its progress.
function claudeLine() {
  const c = ui.claude;
  if (!c) return 'Not checked yet';
  if (c.checking) return 'Checking…';
  if (c.error) return 'Can’t reach RecordNotes';
  if (!c.installed) return 'Claude Code not installed';
  if (!c.signedIn) return 'Not signed in';
  return '<span style="color:var(--ok, #2e7d32)">Connected</span>';
}

function guideBtn(it) {
  const g = ui.guides[it.id];
  if (g && g.built) return `<button class="btn sm guide-btn has" data-act="openGuide" data-id="${it.id}" title="Open the step-by-step guide">Guide ${g.done}/${g.steps}</button>`;
  if (g && g.building) return `<button class="btn sm guide-btn" data-act="openGuide" data-id="${it.id}">Guide…</button>`;
  if (it.done || it.type === 'signup') return '';
  return `<button class="btn sm guide-btn" data-act="openGuide" data-id="${it.id}" title="Claude reads the assignment and makes a step-by-step guide that explains what to do, why, and how">Make guide</button>`;
}

function gradeAhead() {
  const rows = courses().map((c) => {
    const left = (c.weights || []).filter((w) => !w.done);
    return { c, pct: left.reduce((a, w) => a + Number(w.pct || 0), 0), names: left.map((w) => w.name.replace(/\s*\(.*\)/, '')).join(' + ') };
  }).filter((x) => x.pct > 0).sort((a, b) => b.pct - a.pct);
  if (!rows.length) return '<div class="empty">Add grade weights on the Grades page to see this.</div>';
  const max = Math.max(60, ...rows.map((r) => r.pct));
  return rows.map((r) => `<div style="display:flex;flex-direction:column;gap:4px">
    <div style="display:flex;justify-content:space-between;gap:8px;font-size:12.5px"><span>${esc(r.c.code)} · ${esc(r.names.toLowerCase())}</span><span class="mono">${r.pct}%</span></div>
    <div class="bar lg"><i style="width:${(r.pct / max) * 100}%;background:${r.c.color}"></i></div></div>`).join('')
    + `<div style="display:flex;justify-content:space-between" class="mono faint"><span style="font-size:10.5px">0%</span><span style="font-size:10.5px">${max / 2}%</span><span style="font-size:10.5px">${max}%</span></div>`;
}

function todoRow(t) {
  const late = t.due && !t.done && t.due < ymd(new Date());
  const c = t.courseId ? course(t.courseId) : null;
  return `<div class="li ${t.done ? 'done' : ''}">
    <input type="checkbox" aria-label="Done: ${esc(t.text)}" data-chg="toggleTodo" data-id="${t.id}" ${t.done ? 'checked' : ''}>
    <div class="grow"><div class="title" data-act="editTodo" data-id="${t.id}">${esc(t.text)}</div>
    ${t.due || c ? `<div class="meta">${c ? esc(c.code) + ' · ' : ''}${t.due ? `<span style="${late ? 'color:var(--bad);font-weight:600' : ''}">${fmtDate(parseYmd(t.due))}</span>` : ''}</div>` : ''}</div>
    <button class="icon-btn" data-act="delTodo" data-id="${t.id}" aria-label="Delete to-do">✕</button></div>`;
}

function gymWeek(now = new Date()) {
  const ws = startOfWeek(now, 1);
  return S.gym.log.filter((l) => { const d = parseYmd(l.date); return d >= ws && d < addDays(ws, 7); }).length;
}

// ---------------------------------------------------------------- RecordNotes
const dayLabel = (d) => { const k = ymd(d), t = ymd(new Date()); return k === t ? 'Today' : k === ymd(addDays(new Date(), -1)) ? 'Yesterday' : fmtDate(d); };

function rnCard() {
  if (!rnOn()) return '';
  const now = new Date();
  const links = linkMap(S);
  const since = ymd(addDays(now, -7));
  const lecs = S.rn.lectures.filter((l) => links[l.classId] && course(links[l.classId]) && l.date >= since).slice(0, 6);
  const missed = missedClasses(S, addDays(startOfDay(now), -6), now).reverse();
  const rec = S.rn.recording && course(links[S.rn.recording.classId]);
  if (!lecs.length && !missed.length && !rec) return '';
  const lecRow = (l) => {
    const c = course(links[l.classId]);
    const pdfs = pdfsFor(S, c.id, l.date).filter((p) => p.kind !== 'guide');
    const extra = [l.minutes ? `${l.minutes} min` : '', l.exam.length ? `${l.exam.length} on the exam` : '', l.todo.length ? `${l.todo.length} to-do${l.todo.length > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ');
    return `<div class="li" style="align-items:flex-start">${tag(c)}<div class="grow"><div><b>${esc(l.title || l.sections[0] || 'Lecture')}</b> <span class="muted">· ${esc(dayLabel(parseYmd(l.date)))}</span></div>
      ${l.tldr ? `<div class="meta" style="white-space:normal">${esc(l.tldr.length > 220 ? l.tldr.slice(0, 217) + '…' : l.tldr)}</div>` : ''}${extra ? `<div class="meta">${esc(extra)}</div>` : ''}</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">${pdfBtns(pdfs)}</div></div>`;
  };
  return `<section class="card" aria-labelledby="rn-h">
    <div class="card-head"><h2 id="rn-h">Lecture notes</h2><span class="card-sub">From RecordNotes${S.rn.checked ? ` · checked ${fmtTime(new Date(S.rn.checked))}` : ''}</span></div>
    ${rec ? `<div class="li" style="border-color:var(--rec)"><span class="pill rec">Recording</span><span class="grow">RecordNotes is taking notes in ${esc(rec.code)} right now.</span></div>` : ''}
    ${missed.map((e) => `<div class="li">${tag(course(e.courseId))}<span class="grow">No notes for ${esc(dayLabel(e.start))}’s class (${fmtTime(e.start)})</span><button class="btn sm link" data-act="rnSkip" data-id="${e.courseId}" data-day="${ymd(e.start)}">Didn’t need them</button></div>`).join('')}
    <div class="list">${lecs.map(lecRow).join('') || '<div class="empty">No lectures recorded this week.</div>'}</div>
  </section>`;
}

// Lectures RecordNotes says help with this assignment: which parts, why, and the PDFs.
// Notes text from RecordNotes: plain text, with `code` kept as code.
const noteHtml = (t) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>');
const openBtn = (c, lec, sec = '') => `<button class="btn sm" data-act="rnLecture" data-c="${c.id}" data-lec="${esc(lec.id)}" data-sec="${esc(sec)}">Open in RecordNotes</button>`;
function lectureHelpBlock(it) {
  if (!rnOn()) return '';
  const list = lectureHelp(S, it);
  const links = linkMap(S);
  const c0 = course(it.courseId);
  if (!list.length) {
    // Nothing matched yet: still offer this course's latest lectures.
    const recent = c0 && rnLinked(c0.id) ? lecturesFor(S, c0.id).slice(0, 3) : [];
    if (!recent.length) return '';
    return `<div><div class="group-h" style="padding-top:0"><span class="from-notes">Your ${esc(c0.code)} lecture notes</span></div>
      <div class="card-sub" style="margin-bottom:4px">RecordNotes hasn’t tied a lecture to this yet. It checks each lecture from the last 30 days against your open work once class is over.</div>
      <div class="list">${recent.map((l) => `<div class="li"><span class="meta mono" style="width:92px">${esc(fmtDate(parseYmd(l.date)))}</span><span class="grow">${esc(l.title || 'Lecture')}</span>${openBtn(c0, l)}</div>`).join('')}</div></div>`;
  }
  return `<div><div class="group-h" style="padding-top:0"><span class="from-notes">From your lecture notes</span><span class="mono">${list.length} lecture${list.length === 1 ? '' : 's'}</span></div>
    <div class="list">${list.slice(0, 8).map(({ lec, secs, why, notes }, n) => {
      const c = course(links[lec.classId]);
      const pdfs = c ? pdfsFor(S, c.id, lec.date).filter((p) => p.kind !== 'guide') : [];
      const body = notes.length ? notes.map((x, i) => `<details class="lh-sec"${n === 0 && i === 0 ? ' open' : ''}><summary>${noteHtml(x.title)}</summary>
          <ul>${x.points.map((q) => `<li>${noteHtml(q.t)}${q.d.length ? `<ul>${q.d.map((d) => `<li>${noteHtml(d)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</ul></details>`).join('')
        : `<div>${esc(secs.join(' · ') || lec.title || 'Lecture')}</div>`;
      return `<div class="lh"><div class="lh-head"><span class="meta mono">${esc(fmtDate(parseYmd(lec.date)))}</span><span class="grow">${esc(lec.title || '')}</span>${c ? openBtn(c, lec, secs[0] || '') : ''}${pdfBtns(pdfs)}</div>
        ${why ? `<div class="lh-why">${esc(why)}</div>` : ''}${body}</div>`;
    }).join('')}</div></div>`;
}

function courseLectures(c) {
  if (!rnOn() || !rnLinked(c.id)) return '';
  const lecs = lecturesFor(S, c.id).filter((l) => l.date >= sem().start);
  const exam = [...new Set(lecs.flatMap((l) => l.exam))];
  const guides = pdfsFor(S, c.id).filter((p) => p.kind === 'guide');
  return `<details class="rn-lec"><summary class="card-sub" style="cursor:pointer">Lecture notes: ${lecs.length} lecture${lecs.length === 1 ? '' : 's'} recorded${lecs[0] ? `, last ${esc(dayLabel(parseYmd(lecs[0].date)))}` : ''}</summary>
    ${guides.length ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0">${pdfBtns(guides.slice(0, 3))}</div>` : ''}
    ${exam.length ? `<div class="group-h"><span>The professor said these will be on the exam</span><span class="mono">${exam.length}</span></div><ul style="margin:4px 0 8px;padding-left:1.2em">${exam.slice(0, 25).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    <div class="list">${lecs.slice(0, 30).map((l) => `<div class="li"><span class="meta mono" style="width:92px">${esc(fmtDate(parseYmd(l.date)))}</span><span class="grow">${esc(l.title || l.sections[0] || 'Lecture')}</span>${pdfBtns(pdfsFor(S, c.id, l.date).filter((p) => p.kind !== 'guide'))}</div>`).join('') || '<div class="empty">None yet this semester.</div>'}</div>
  </details>`;
}

function rnSettings(row, tog) {
  const rn = S.rn || {};
  const st = rn.status === 'ok' ? `<b>Connected.</b> ${rn.lectures.length} lecture${rn.lectures.length === 1 ? '' : 's'} from ${rn.classes.length} class${rn.classes.length === 1 ? '' : 'es'}, ${rn.notes.length} notes PDF${rn.notes.length === 1 ? '' : 's'}. Last checked ${fmtTime(new Date(rn.checked))}.`
    : rn.status === 'nohost' ? '<b>Not set up yet.</b> Install the latest RecordNotes (run <code>build-app.sh</code> in the recordnotes folder) and open it once, then click Check now.'
    : rn.status === 'error' ? `<b>Problem:</b> ${esc(rn.error)}` : 'Not checked yet.';
  const links = linkMap(S);
  const manual = S.settings.rnLinks || {};
  const linkRows = (rn.classes || []).map((k) => `<div class="li"><span class="grow">${esc(k.name)}</span>${!(k.id in manual) && links[k.id] ? '<span class="pill muted">matched</span>' : ''}
      <select data-chg="rnLink" data-k="${esc(k.id)}" aria-label="Course for ${esc(k.name)}"><option value="">Not one of my courses</option>${courses().map((c) => `<option value="${c.id}" ${links[k.id] === c.id ? 'selected' : ''}>${esc(c.code)} · ${esc(c.title)}</option>`).join('')}</select></div>`).join('');
  return `
    ${row('Connection', `RecordNotes on this Mac shares your class times and deadlines with your lecture notes, and sends back what was said in class. ${st}`, '<button class="btn" data-act="rnCheck">Check now</button>')}
    ${rn.classes && rn.classes.length ? `<div class="group-h"><span>Which course is each notebook class?</span></div><div class="list">${linkRows}</div>` : ''}
    ${row('Deadlines said in class', 'Homework, readings and exam dates the professor mentions go to your review list on the Assignments page.', tog('settings.rnTasks'))}
    ${row('Missing notes', 'Tell me when a class I take notes in ended with nothing recorded.', tog('settings.rnMissed'))}
    ${row('Class reminders open RecordNotes', 'Clicking the reminder before a class opens RecordNotes with that class picked. Needs “Before each class” under Reminders.', tog('settings.rnClassOpen'))}
    ${row('Open RecordNotes when class starts', 'Opens it by itself about 5 minutes before each class you take notes in, with the class picked. You still press Record.', tog('settings.rnAutoOpen'))}`;
}

// ---------------------------------------------------------------- views
const VIEWS = {};

VIEWS.dashboard = () => {
  const s = sem(); const now = new Date();
  const w = weekOfSemester(s, now);
  const open = openItems();
  const overdue = open.filter((i) => i.due && new Date(i.due) < now);
  const week = open.filter((i) => i.due && new Date(i.due) >= now && new Date(i.due) - now < 7 * DAY);
  const signups = open.filter((i) => i.type === 'signup').length;
  const hr = now.getHours();
  const greet = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
  const name = S.profile.name ? `, ${esc(S.profile.name)}` : '';

  const cards = courses().map((c) => {
    const its = items().filter((i) => i.courseId === c.id);
    const done = its.filter((i) => i.done).length;
    const next = its.filter((i) => !i.done).sort(byDue)[0];
    const grades = (c.grades || []).slice(-3);
    const r = next ? relDue(next.due) : null;
    const foot = next ? `<div style="font-size:12.5px;border-top:1px solid var(--line-2);padding-top:10px;font-weight:600;color:${r.tone === 'bad' ? 'var(--bad)' : r.tone === 'warn' ? 'var(--warn)' : 'var(--ink)'}">${esc(next.title)} · ${next.due ? esc(fmtDue(next.due)) : 'date TBD'}</div>`
      : `<div style="font-size:12.5px;border-top:1px solid var(--line-2);padding-top:10px;color:var(--ok);font-weight:600">All caught up</div>`;
    return `<article class="card" style="gap:10px;cursor:pointer" data-act="courseItems" data-id="${c.id}">
      <div style="display:flex;justify-content:space-between;align-items:center">${tag(c)}<span style="font-size:12px" class="muted">${esc(c.prof)}</span></div>
      <h2 style="font-size:15px;font-weight:600">${esc(c.title)}</h2>
      ${grades.length ? `<div class="mono" style="display:flex;gap:14px;flex-wrap:wrap;font-size:12.5px">${grades.map((g) => `<span>${esc(g.name.replace(/^Homework /, 'HW'))} <b>${esc(g.score)}</b></span>`).join('')}</div>` : `<div style="font-size:12.5px" class="muted">${esc(c.gradesNote || 'No grades posted yet.')}</div>`}
      <div style="display:flex;flex-direction:column;gap:4px"><div class="kv"><span>Items done</span><span>${done} of ${its.length}</span></div><div class="bar"><i style="width:${its.length ? (done / its.length) * 100 : 0}%;background:${c.color}"></i></div></div>
      ${foot}</article>`;
  }).join('');

  const today = eventsBetween(S, s, startOfDay(now), addDays(startOfDay(now), 1)).filter((e) => e.kind !== 'todo');
  const agenda = today.length ? today.map((e) => {
    const past = (e.kind === 'due' ? e.start : e.end) < now;
    const col = e.kind === 'gym' ? 'var(--gym)' : e.color;
    const what = e.kind === 'due' ? `<b>Due:</b> ${esc(e.title)} <span class="muted">· ${esc(e.sub)}</span>` : e.kind === 'gym' ? `<b>${esc(e.title)}</b> <span class="muted">· ${Math.round((e.end - e.start) / 60000)} min</span>` : `<b>${esc(e.title)}</b> <span class="muted">· ${esc(course(e.courseId)?.title || '')} · ${esc(e.sub)}</span>`;
    let notes = '';
    if (e.kind === 'class' && rnLinked(e.courseId)) {
      const lec = lecOn(e.courseId, ymd(e.start));
      const live = S.rn.recording && linkMap(S)[S.rn.recording.classId] === e.courseId;
      if (live) notes = ' <span class="pill rec">Recording</span>';
      else if (lec) notes = ' <span class="pill ok">Notes ✓</span>';
      else if (now >= new Date(+e.start - 20 * 60000) && now < e.end) notes = ` <button class="btn sm primary" data-act="rnStart" data-id="${e.courseId}">Start notes</button>`;
    }
    return `<div class="ag ${past ? 'past' : ''}" ${e.kind === 'due' ? `data-act="openItem" data-id="${e.itemId}" style="cursor:pointer"` : ''}><span class="t">${fmtTime(e.start)}</span><span class="c" style="background:${col}"></span><span>${what}${notes}</span></div>`;
  }).join('') : `<div class="empty">Nothing scheduled today${inBreak(s, now) ? ` (${esc(inBreak(s, now).name)})` : ''}.</div>`;

  const ma = ui.monthAnchor;
  const todos = S.todos.filter((t) => !t.done).slice(0, 6);
  const gw = gymWeek(now); const goal = S.gym.goalPerWeek || 3;
  const nextGym = eventsBetween(S, s, now, addDays(now, 8), { classes: false, due: false, todos: false })[0];

  return `
  <div class="page-head">
    <div><div class="eyebrow">Week ${w.n} of ${w.total} · ${courses().length} courses</div><h1>${greet}${name}</h1></div>
    <div class="chips">
      ${overdue.length ? `<a class="chip bad" href="#assignments" data-act="asgFilter" data-status="open">${overdue.length} overdue</a>` : ''}
      <a class="chip warn" href="#assignments">${week.length} due this week</a>
      ${signups ? `<a class="chip info" href="#assignments">${signups} sign-up${signups > 1 ? 's' : ''} open</a>` : ''}
      <a class="chip ok" href="#gym">Gym ${gw}/${goal} this week</a>
    </div>
  </div>
  ${overdue.filter((i) => i.flag).map((i) => `<div class="card" style="flex-direction:row;align-items:center;gap:12px;border-color:var(--bad);background:var(--bad-soft)"><span class="flag" style="flex:1">${tag(course(i.courseId))} ${esc(i.title)}: ${esc(i.flag)}</span><button class="btn sm" data-act="openItem" data-id="${i.id}">Open</button></div>`).join('')}
  ${S.settings.hideClaudeSetup ? '' : setupCard(ui.claude).replace('</div><button class="btn sm" data-act="checkClaude">Check again</button></div>', '</div><button class="btn sm" data-act="checkClaude">Check again</button><button class="btn sm" data-act="hideClaudeSetup">Not now</button></div>')}
  <section class="grid-courses" aria-label="Courses">${cards || '<div class="empty">No courses yet. Sync with Moodle or add a course on the Classes page.</div>'}</section>
  <div class="row">
    <section class="card" style="flex:1 1 300px" aria-labelledby="today-h">
      <div class="card-head"><h2 id="today-h">Today · ${fmtDate(now)}</h2><a class="btn link sm" href="#calendar">Week view</a></div>
      <div class="agenda">${agenda}</div>
    </section>
    <section class="card" style="flex:2 1 480px" aria-labelledby="cal-h">
      <div class="card-head"><h2 id="cal-h">${MONTHS[ma.getMonth()]} ${ma.getFullYear()}</h2>
        <div style="display:flex;gap:6px;align-items:center"><span class="card-sub legend"><span class="ev tagged" style="background:var(--accent-soft);color:var(--accent-ink)">Deadline</span><span class="ev tagged" style="background:var(--bad-soft);color:var(--bad)">Overdue</span><span class="ev todo">To-do</span>▨ break</span>
        <button class="icon-btn" data-act="month" data-d="-1" aria-label="Previous month">‹</button><button class="icon-btn" data-act="month" data-d="1" aria-label="Next month">›</button></div></div>
      ${monthGrid(ma)}
    </section>
  </div>
  ${rnCard()}
  <div class="row">
    <section class="card" style="flex:1 1 300px"><div><h2 style="font-size:15px;font-weight:600">Grade still ahead</h2><div class="card-sub">Major items left, from each syllabus</div></div>${gradeAhead()}</section>
    <section class="card" style="flex:1 1 280px;gap:6px">
      <div class="card-head"><h2>To-do</h2><button class="btn sm" style="color:var(--accent)" data-act="quickTodo">+ Add</button></div>
      ${ui.todoAdd ? `<form data-form="quickTodo" style="display:flex;gap:6px"><input type="text" name="text" placeholder="What do you need to do?" style="flex:1" required autofocus><button class="btn sm primary">Add</button></form>` : ''}
      <div class="list">${todos.map(todoRow).join('') || '<div class="empty">Nothing on your list.</div>'}</div>
      ${S.todos.filter((t) => !t.done).length > 6 ? '<a class="btn link sm" href="#todo">See all</a>' : ''}
    </section>
    <section class="card" style="flex:1 1 260px">
      <div class="card-head"><h2>Gym</h2><a class="btn link sm" href="#gym">Open</a></div>
      <div style="display:flex;gap:14px;align-items:center"><div class="ring" style="--p:${Math.min(100, (gw / goal) * 100)}"><span>${gw}/${goal}</span></div>
        <div><div style="font-weight:600">${gw >= goal ? 'Weekly goal met' : `${goal - gw} more this week`}</div><div class="card-sub">${nextGym ? `Next: ${esc(nextGym.title.replace('Gym · ', ''))} ${fmtDate(nextGym.start)} ${fmtTime(nextGym.start)}` : 'No sessions planned'}</div></div></div>
      <button class="btn primary" data-act="logWorkout">Log a workout</button>
    </section>
  </div>`;
};

VIEWS.calendar = () => {
  const a = ui.calAnchor;
  let title;
  if (ui.calMode === 'week') { const ws = startOfWeek(a, S.settings.weekStart); const we = addDays(ws, 6); title = `${MONTHS[ws.getMonth()].slice(0, 3)} ${ws.getDate()} – ${ws.getMonth() !== we.getMonth() ? MONTHS[we.getMonth()].slice(0, 3) + ' ' : ''}${we.getDate()}, ${we.getFullYear()}`; }
  else title = `${MONTHS[a.getMonth()]} ${a.getFullYear()}`;
  return `
  <div class="page-head">
    <div><div class="eyebrow">${esc(sem().name)} · classes, gym and deadlines fill in automatically</div><h1>${title}</h1></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <div class="seg" role="group" aria-label="View"><button data-act="calMode" data-m="week" aria-pressed="${ui.calMode === 'week'}">Week</button><button data-act="calMode" data-m="month" aria-pressed="${ui.calMode === 'month'}">Month</button></div>
      <button class="btn" data-act="calNav" data-d="-1" aria-label="Previous">‹</button><button class="btn" data-act="calNav" data-d="0">Today</button><button class="btn" data-act="calNav" data-d="1" aria-label="Next">›</button>
      <button class="btn primary" data-act="exportIcs" data-what="all">Add to Google / Apple Calendar</button>
    </div>
  </div>
  ${ui.calMode === 'week' ? weekGrid(a) : `<section class="card">${monthGrid(a, { big: true })}</section>`}
  <div class="card-sub">Classes come from your class schedule, minus breaks. Gym sessions come from your weekly gym plan. Change either on the Classes or Gym page and the calendar updates.</div>`;
};

VIEWS.assignments = () => {
  const f = ui.asg; const now = new Date();
  let list = items();
  if (f.course !== 'all') list = list.filter((i) => i.courseId === f.course);
  if (f.q) list = list.filter((i) => (i.title + ' ' + (i.details || '')).toLowerCase().includes(f.q.toLowerCase()));
  const open = list.filter((i) => !i.done).sort(byDue);
  const done = list.filter((i) => i.done).sort((a, b) => byDue(b, a));
  const groups = [];
  if (f.status !== 'done') {
    groups.push(['Overdue', open.filter((i) => i.due && new Date(i.due) < now)]);
    groups.push(['Next 7 days', open.filter((i) => i.due && new Date(i.due) >= now && new Date(i.due) - now < 7 * DAY)]);
    groups.push(['Later this semester', open.filter((i) => i.due && new Date(i.due) - now >= 7 * DAY)]);
    groups.push(['No date yet', open.filter((i) => !i.due)]);
  }
  if (f.status !== 'open') groups.push(['Done', done]);
  const inbox = S.inbox.filter((i) => courses().some((c) => c.id === i.courseId));
  return `
  <div class="page-head">
    <div><div class="eyebrow">${open.length} to do · ${done.length} done</div><h1>Assignments</h1></div>
    <button class="btn primary" data-act="newItem">+ Add assignment</button>
  </div>
  <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
    <input type="search" placeholder="Search assignments" value="${esc(f.q)}" data-input="asgQ" style="flex:1 1 220px" aria-label="Search assignments">
    <div class="seg" role="group" aria-label="Course"><button data-act="asgCourse" data-id="all" aria-pressed="${f.course === 'all'}">All</button>${courses().map((c) => `<button data-act="asgCourse" data-id="${c.id}" aria-pressed="${f.course === c.id}">${esc(c.code)}</button>`).join('')}</div>
    <div class="seg" role="group" aria-label="Status">${[['open', 'To do'], ['done', 'Done'], ['all', 'All']].map(([k, l]) => `<button data-act="asgStatus" data-s="${k}" aria-pressed="${f.status === k}">${l}</button>`).join('')}</div>
  </div>
  ${inbox.length ? `<section class="card" style="border-color:var(--accent)"><div class="card-head"><h2>Please review</h2><span class="card-sub">Found on course websites${inbox.some((i) => i.from === 'lecture') ? ' and heard in your lectures (RecordNotes)' : ''}. Check each one before adding it.</span></div>
    <div class="list">${inbox.map((i) => `<div class="li">${tag(course(i.courseId))}<div class="grow"><div>${esc(i.title)} ${i.from === 'lecture' ? '<span class="pill muted">From lecture</span>' : ''}</div><div class="meta">${esc(fmtDue(i.due))}${i.from === 'lecture' && i.details ? ` · ${esc(i.details)}` : ''}</div></div><button class="btn sm" data-act="inboxAdd" data-id="${i.id}">Add</button><button class="btn sm link" data-act="inboxDrop" data-id="${i.id}">Dismiss</button></div>`).join('')}</div></section>` : ''}
  <section class="card" style="gap:0">
    ${groups.filter(([, l]) => l.length).map(([name, l]) => `<div class="group-h"><span>${name}</span><span class="mono">${l.length}</span></div><div class="list">${l.map((i) => itemRow(i)).join('')}</div>`).join('') || '<div class="empty">Nothing here.</div>'}
  </section>`;
};

VIEWS.todo = () => {
  const t = ymd(new Date());
  const open = S.todos.filter((x) => !x.done);
  const g = [
    ['Today and overdue', open.filter((x) => x.due && x.due <= t)],
    ['Upcoming', open.filter((x) => x.due && x.due > t).sort((a, b) => a.due.localeCompare(b.due))],
    ['Anytime', open.filter((x) => !x.due)],
    ['Completed', S.todos.filter((x) => x.done)]
  ];
  return `
  <div class="page-head"><div><div class="eyebrow">${open.length} open</div><h1>To-do</h1></div>
    ${S.todos.some((x) => x.done) ? '<button class="btn" data-act="clearDone">Clear completed</button>' : ''}</div>
  <form class="card" data-form="addTodo" style="flex-direction:row;flex-wrap:wrap;align-items:flex-end">
    <label class="field" style="flex:3 1 260px">To-do<input type="text" name="text" placeholder="e.g. Email the professor about the oral exam" required></label>
    <label class="field" style="flex:1 1 140px">Date (optional)<input type="date" name="due"></label>
    <label class="field" style="flex:1 1 140px">Course (optional)<select name="courseId"><option value="">None</option>${courses().map((c) => `<option value="${c.id}">${esc(c.code)}</option>`).join('')}</select></label>
    <button class="btn primary">Add to-do</button>
  </form>
  <section class="card" style="gap:0">${g.filter(([, l]) => l.length).map(([n, l]) => `<div class="group-h"><span>${n}</span><span class="mono">${l.length}</span></div><div class="list">${l.map(todoRow).join('')}</div>`).join('') || '<div class="empty">Your list is empty.</div>'}</section>`;
};

function timetable() {
  const evs = [];
  const cs = courses();
  for (const c of cs) for (const m of c.meetings || []) for (const d of m.days) evs.push({ d, start: minutes(m.start), end: minutes(m.end), c, m });
  const days = [1, 2, 3, 4, 5, ...(evs.some((e) => e.d === 6) ? [6] : []), ...(evs.some((e) => e.d === 0) ? [0] : [])];
  let minH = 9, maxH = 17;
  for (const e of evs) { minH = Math.min(minH, Math.floor(e.start / 60)); maxH = Math.max(maxH, Math.ceil(e.end / 60)); }
  const PX = 44, H = (maxH - minH) * PX;
  let html = `<div class="wk" style="grid-template-columns:54px repeat(${days.length}, minmax(0,1fr))"><div class="wk-h" style="border-left:0;min-height:36px"></div>`;
  html += days.map((d) => `<div class="wk-h" style="min-height:36px">${DAYS_LONG[d]}</div>`).join('');
  html += `<div class="wk-gut" style="height:${H}px">${[...Array(maxH - minH)].map((_, i) => i ? `<span style="top:${i * PX}px">${fmtHHMM(`${minH + i}:00`).replace(' ', '')}</span>` : '').join('')}</div>`;
  for (const d of days) {
    const de = evs.filter((e) => e.d === d);
    html += `<div class="wk-col" style="height:${H}px;background-size:100% ${PX}px">${de.map((e) => `<div class="blk" style="top:${(e.start - minH * 60) / 60 * PX}px;height:${(e.end - e.start) / 60 * PX - 2}px;background:${tint(e.c.color, 16)};border-color:${e.c.color};color:color-mix(in srgb, ${e.c.color} 80%, var(--ink))"><b>${esc(e.c.code)}</b>${fmtHHMM(e.m.start)}–${fmtHHMM(e.m.end)}<br>${esc(e.m.room || '')}</div>`).join('')}</div>`;
  }
  return html + '</div>';
}

VIEWS.classes = () => {
  const s = sem();
  const dayBoxes = (ci, mi, days) => [1, 2, 3, 4, 5, 6, 0].map((d) => `<label style="display:inline-flex;align-items:center;gap:3px;font-size:12px"><input type="checkbox" data-chg="meetDay" data-c="${ci}" data-m="${mi}" data-d="${d}" ${days.includes(d) ? 'checked' : ''}>${'SMTWRFS'[d]}</label>`).join(' ');
  const cards = courses().map((c) => `
    <section class="card">
      <div class="card-head"><div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">${tag(c)}<h2>${esc(c.title)}</h2><span class="card-sub">${esc(c.prof ? 'Prof. ' + c.prof : '')}${c.section ? ` · section ${esc(c.section)}` : ''}</span></div>
        <div style="display:flex;gap:6px"><button class="btn sm" data-act="wesmaps" data-id="${c.id}">Find times</button><button class="btn sm" data-act="editCourse" data-id="${c.id}">Edit course</button></div></div>
      ${(c.meetings || []).length ? `<div class="list">${c.meetings.map((m, mi) => `<div class="li" style="flex-wrap:wrap;gap:8px 12px">
          <div style="display:flex;gap:8px;flex-wrap:nowrap" role="group" aria-label="Days">${dayBoxes(c.id, mi, m.days)}</div>
          <div style="display:flex;gap:6px;align-items:center"><input type="time" value="${m.start}" data-chg="meet" data-c="${c.id}" data-m="${mi}" data-f="start" aria-label="Start time"><span class="muted">to</span><input type="time" value="${m.end}" data-chg="meet" data-c="${c.id}" data-m="${mi}" data-f="end" aria-label="End time"></div>
          <input type="text" value="${esc(m.room)}" data-chg="meet" data-c="${c.id}" data-m="${mi}" data-f="room" style="width:110px" placeholder="Room" aria-label="Room">
          <button class="icon-btn" data-act="delMeet" data-c="${c.id}" data-m="${mi}" aria-label="Remove meeting time" style="margin-left:auto">✕</button></div>`).join('')}</div>` : '<div class="empty">No meeting times yet. Use Find times, or add them yourself.</div>'}
      <div><button class="btn sm link" data-act="addMeet" data-id="${c.id}">+ Add a meeting time</button></div>
      ${courseLectures(c)}
    </section>`).join('');
  return `
  <div class="page-head">
    <div><div class="eyebrow">${esc(s.name)} · ${fmtDate(parseYmd(s.start))} to ${fmtDate(parseYmd(s.classesEnd || s.end))}</div><h1>Class schedule</h1></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-act="wesmapsAll">Find all times on WesMaps</button><button class="btn" data-act="addCourse">+ Add course</button><button class="btn primary" data-act="exportIcs" data-what="classes">Add classes to my calendar</button></div>
  </div>
  <div class="card-sub">Your classes are already on this app’s calendar. <b>Add classes to my calendar</b> downloads a file. In Google Calendar, open Settings → Import &amp; export → Import and pick that file. On a Mac, double-click it to open Apple Calendar. Classes repeat weekly until the last day of classes and skip breaks.</div>
  ${timetable()}
  <div class="grid-2">${cards}</div>
  <section class="card">
    <div class="card-head"><h2>Semester dates and breaks</h2><span class="card-sub">Classes are left off the calendar on break days.</span></div>
    <div class="form-grid">
      <label class="field">Semester name<input type="text" value="${esc(s.name)}" data-chg="sem" data-f="name"></label>
      <label class="field">First day of classes<input type="date" value="${s.start}" data-chg="sem" data-f="start"></label>
      <label class="field">Last day of classes<input type="date" value="${s.classesEnd || ''}" data-chg="sem" data-f="classesEnd"></label>
      <label class="field">Last day of finals<input type="date" value="${s.end}" data-chg="sem" data-f="end"></label>
    </div>
    <table class="tbl"><thead><tr><th>Break</th><th>From</th><th>To</th><th></th></tr></thead><tbody>
      ${(s.breaks || []).map((b, i) => `<tr><td><input type="text" value="${esc(b.name)}" data-chg="brk" data-i="${i}" data-f="name" aria-label="Break name"></td><td><input type="date" value="${b.start}" data-chg="brk" data-i="${i}" data-f="start" aria-label="Break start"></td><td><input type="date" value="${b.end}" data-chg="brk" data-i="${i}" data-f="end" aria-label="Break end"></td><td><button class="icon-btn" data-act="delBrk" data-i="${i}" aria-label="Remove break">✕</button></td></tr>`).join('')}
    </tbody></table>
    <div><button class="btn sm link" data-act="addBrk">+ Add a break</button></div>
  </section>`;
};

function prs() {
  const best = {};
  for (const l of S.gym.log) for (const e of l.exercises || []) {
    const w = Number(e.weight) || 0;
    if (!w) continue;
    const k = e.name.trim();
    if (!best[k] || w > best[k].w) best[k] = { w, reps: e.reps, date: l.date };
  }
  return Object.entries(best).sort((a, b) => b[1].w - a[1].w).slice(0, 10);
}
function gymStreak() {
  const goal = S.gym.goalPerWeek || 3;
  let n = 0; let ws = startOfWeek(new Date(), 1);
  if (gymWeek(ws) < goal) ws = addDays(ws, -7); // this week may still be in progress
  for (let i = 0; i < 52; i++) { if (gymWeek(addDays(ws, -7 * i)) >= goal) n++; else break; }
  return n;
}

VIEWS.gym = () => {
  const goal = S.gym.goalPerWeek || 3;
  const gw = gymWeek();
  const log = [...S.gym.log].sort((a, b) => b.date.localeCompare(a.date));
  const weeks = [...Array(8)].map((_, i) => { const ws = addDays(startOfWeek(new Date(), 1), -7 * (7 - i)); return { ws, n: gymWeek(ws) }; });
  const maxN = Math.max(goal, ...weeks.map((w) => w.n), 1);
  const tpl = Object.keys(S.gym.templates);
  const conflicts = S.gym.plan.filter((g) => clashes(g).length);
  return `
  <div class="page-head"><div><div class="eyebrow">Weekly goal: ${goal} sessions</div><h1>Gym</h1></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-act="exportIcs" data-what="gym">Add gym plan to my calendar</button><button class="btn primary" data-act="logWorkout">Log a workout</button></div></div>
  <div class="stats">
    <div class="stat" style="display:flex;gap:14px;align-items:center"><div class="ring" style="--p:${Math.min(100, gw / goal * 100)}"><span>${gw}/${goal}</span></div><div><div class="l">This week</div><div style="font-weight:600">${gw >= goal ? 'Goal met' : `${goal - gw} to go`}</div></div></div>
    <div class="stat"><div class="v">${gymStreak()}</div><div class="l">Week streak at goal</div></div>
    <div class="stat"><div class="v">${S.gym.log.filter((l) => l.date >= sem().start && l.date <= sem().end).length}</div><div class="l">Workouts this semester</div></div>
    <div class="stat"><div class="v">${log[0] ? fmtDate(parseYmd(log[0].date)) : '—'}</div><div class="l">Last workout${log[0] ? ` · ${esc(log[0].workout)}` : ''}</div></div>
  </div>
  <div class="grid-2">
    <section class="card" style="grid-column:1/-1">
      <div class="card-head"><h2>Weekly plan</h2><button class="btn sm" data-act="fitGym">Fit around my classes</button></div>
      ${conflicts.length ? `<div class="flag">${conflicts.length} session${conflicts.length > 1 ? 's overlap' : ' overlaps'} a class. Use Fit around my classes to move ${conflicts.length > 1 ? 'them' : 'it'}.</div>` : ''}
      <table class="tbl"><thead><tr><th>Day</th><th>Time</th><th>Minutes</th><th>Workout</th><th></th></tr></thead><tbody>
        ${S.gym.plan.map((g) => `<tr${clashes(g).length ? ' style="background:var(--bad-soft)"' : ''}>
          <td><select data-chg="gym" data-id="${g.id}" data-f="day" aria-label="Day">${DAYS_LONG.map((d, i) => `<option value="${i}" ${g.day === i ? 'selected' : ''}>${d}</option>`).join('')}</select></td>
          <td><input type="time" value="${g.time}" data-chg="gym" data-id="${g.id}" data-f="time" aria-label="Time"></td>
          <td><input type="number" min="10" max="240" step="5" value="${g.duration}" data-chg="gym" data-id="${g.id}" data-f="duration" style="width:72px" aria-label="Minutes"></td>
          <td><select data-chg="gym" data-id="${g.id}" data-f="workout" aria-label="Workout">${tpl.map((t) => `<option ${g.workout === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></td>
          <td><button class="icon-btn" data-act="delGym" data-id="${g.id}" aria-label="Remove session">✕</button></td></tr>`).join('')}
      </tbody></table>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><button class="btn sm link" data-act="addGym">+ Add a session</button>
        <label class="field" style="flex-direction:row;align-items:center;gap:8px;margin-left:auto">Sessions per week<input type="number" min="1" max="14" value="${goal}" data-set="gym.goalPerWeek" data-type="number" style="width:64px"></label></div>
    </section>
    <section class="card">
      <div class="card-head"><h2>Last 8 weeks</h2><span class="card-sub">Dashed line = goal</span></div>
      <div style="position:relative;display:grid;grid-template-columns:repeat(8,1fr);gap:8px;align-items:end;height:150px;padding-top:8px">
        <div style="position:absolute;left:0;right:0;bottom:${(goal / maxN) * 130 + 20}px;border-top:1.5px dashed var(--faint)"></div>
        ${weeks.map((w) => `<div style="display:flex;flex-direction:column;align-items:center;gap:4px"><span class="mono" style="font-size:11px">${w.n}</span><div style="width:100%;max-width:34px;height:${Math.max(2, (w.n / maxN) * 130 - 18)}px;border-radius:4px 4px 0 0;background:${w.n >= goal ? 'var(--gym)' : 'color-mix(in srgb, var(--gym) 45%, transparent)'}"></div><span class="mono faint" style="font-size:10.5px">${w.ws.getMonth() + 1}/${w.ws.getDate()}</span></div>`).join('')}
      </div>
    </section>
    <section class="card">
      <div class="card-head"><h2>History</h2></div>
      <div class="list">${log.slice(0, 15).map((l) => `<div class="li"><span class="mono" style="width:88px;font-size:12px">${fmtDate(parseYmd(l.date))}</span><div class="grow"><div class="title" data-act="editWorkout" data-id="${l.id}">${esc(l.workout)} · ${l.duration} min</div><div class="meta">${esc((l.exercises || []).map((e) => `${e.name}${e.sets ? ` ${e.sets}×${e.reps}` : ''}${e.weight ? ` @ ${e.weight}` : ''}`).join(', '))}</div></div><button class="icon-btn" data-act="delWorkout" data-id="${l.id}" aria-label="Delete workout">✕</button></div>`).join('') || '<div class="empty">No workouts logged yet. Log your first one.</div>'}</div>
    </section>
    <section class="card">
      <div class="card-head"><h2>Personal records</h2><span class="card-sub">Heaviest weight logged</span></div>
      <div class="list">${prs().map(([n, r]) => `<div class="li"><div class="grow">${esc(n)}</div><span class="mono"><b>${r.w}</b> lb × ${esc(r.reps || '?')}</span><span class="meta mono">${fmtDate(parseYmd(r.date))}</span></div>`).join('') || '<div class="empty">Log a workout with weights to see records.</div>'}</div>
    </section>
  </div>
  <section class="card">
    <div class="card-head"><h2>Workout templates</h2><button class="btn sm" data-act="addTpl">+ New template</button></div>
    <div class="card-sub">One exercise per line, like “Bench press 3x8”. Picking a template when you log a workout fills these in.</div>
    <div class="grid-courses">${tpl.map((t) => `<label class="field"><span style="display:flex;justify-content:space-between;align-items:center"><b style="color:var(--ink)">${esc(t)}</b><button type="button" class="btn sm link danger" data-act="delTpl" data-t="${esc(t)}">Delete</button></span><textarea rows="5" data-chg="tpl" data-t="${esc(t)}">${esc(S.gym.templates[t].join('\n'))}</textarea></label>`).join('')}</div>
  </section>`;
};

VIEWS.grades = () => `
  <div class="page-head"><div><div class="eyebrow">${esc(sem().name)}</div><h1>Grades</h1></div></div>
  <div class="grid-2">${courses().map((c) => {
    const avg = c.grades.length ? Math.round(c.grades.reduce((a, g) => a + Number(g.score || 0), 0) / c.grades.length * 10) / 10 : null;
    const ahead = (c.weights || []).filter((w) => !w.done).reduce((a, w) => a + Number(w.pct || 0), 0);
    return `<section class="card">
      <div class="card-head"><div style="display:flex;gap:10px;align-items:center">${tag(c)}<h2>${esc(c.title)}</h2></div>${avg != null ? `<span class="mono" style="font-size:20px;font-weight:600">${avg}%</span>` : ''}</div>
      ${avg != null ? '<div class="card-sub" style="margin-top:-8px">Average of posted grades (not weighted)</div>' : `<div class="card-sub">${esc(c.gradesNote || 'No grades posted yet.')}</div>`}
      <div class="list">${c.grades.map((g, i) => `<div class="li"><div class="grow">${esc(g.name)}${g.note ? ` <span class="meta">· ${esc(g.note)}</span>` : ''}</div><span class="mono"><b>${esc(g.score)}</b></span><button class="icon-btn" data-act="delGrade" data-c="${c.id}" data-i="${i}" aria-label="Delete grade">✕</button></div>`).join('')}</div>
      <form data-form="addGrade" data-c="${c.id}" style="display:flex;gap:6px"><input type="text" name="name" placeholder="Add a grade, e.g. Quiz 9" style="flex:1" required aria-label="Grade name"><input type="number" name="score" step="0.1" placeholder="%" style="width:80px" required aria-label="Score"><button class="btn sm">Add</button></form>
      <div class="group-h"><span>How the grade is made up</span><span class="mono">${ahead}% still ahead</span></div>
      <table class="tbl"><tbody>${(c.weights || []).map((w, i) => `<tr><td><input type="checkbox" data-chg="weightDone" data-c="${c.id}" data-i="${i}" ${w.done ? 'checked' : ''} aria-label="Finished"></td><td style="width:100%">${esc(w.name)}</td><td class="mono">${w.pct}%</td><td><button class="icon-btn" data-act="delWeight" data-c="${c.id}" data-i="${i}" aria-label="Remove">✕</button></td></tr>`).join('')}</tbody></table>
      <form data-form="addWeight" data-c="${c.id}" style="display:flex;gap:6px"><input type="text" name="name" placeholder="Component, e.g. Final exam" style="flex:1" required aria-label="Component"><input type="number" name="pct" step="0.5" placeholder="%" style="width:80px" required aria-label="Percent"><button class="btn sm">Add</button></form>
    </section>`;
  }).join('')}</div>`;

VIEWS.settings = () => {
  const st = S.settings; const sy = S.sync;
  const row = (lbl, desc, ctrl) => `<div class="set-row"><div><div class="lbl">${lbl}</div>${desc ? `<div class="desc">${desc}</div>` : ''}</div><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${ctrl}</div></div>`;
  const tog = (path) => sw(`data-set="${path}" data-type="bool"`, path.split('.').reduce((o, k) => o[k], S));
  const leads = [[10080, '1 week'], [2880, '2 days'], [1440, '1 day'], [360, '6 hours'], [120, '2 hours'], [30, '30 min']];
  const sec = (id, title, body) => `<section class="card" id="s-${id}"><div class="card-head"><h2>${title}</h2></div><div>${body}</div></section>`;
  return `
  <div class="page-head"><div><div class="eyebrow">Everything stays in this browser</div><h1>Settings</h1></div></div>
  <div class="settings">
    <nav class="snav" aria-label="Settings sections">${[['sources', 'Sources and sync'], ['claude', 'Claude'], ['semesters', 'Semesters'], ['planner', 'Planner'], ...(isExtension && chrome.runtime.sendNativeMessage ? [['recordnotes', 'RecordNotes']] : []), ['reminders', 'Reminders'], ['appearance', 'Appearance'], ['data', 'Privacy and data']].map(([k, l]) => `<a href="#settings" data-act="scrollTo" data-id="s-${k}">${l}</a>`).join('')}</nav>
    <div style="display:flex;flex-direction:column;gap:14px">
    ${sec('sources', 'Sources and sync', `
      ${row('Moodle', `Uses your normal browser sign-in. Your Moodle password is never stored. Status: <b>${sy.status === 'signin' ? 'needs sign-in' : sy.status === 'error' ? 'problem' : sy.last ? 'connected' : 'not checked yet'}</b>${sy.last ? `, last checked ${fmtDate(new Date(sy.last))} ${fmtTime(new Date(sy.last))}` : ''}.`, `<input type="url" value="${esc(st.moodleBase)}" data-set="settings.moodleBase" style="width:260px" aria-label="Moodle address"><button class="btn" data-act="sync">Sync now</button>`)}
      ${row('Course websites', 'For courses that aren’t on Moodle. Edit each course’s website on the Classes page.', courses().filter((c) => c.url).map((c) => `<a class="btn sm" href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.code)} site</a>`).join('') || '<span class="muted">None yet</span>')}
      ${row('Check every', 'How often to look for new assignments while Chrome is open.', `<select data-set="settings.checkEveryMin" data-type="number">${[[30, '30 minutes'], [60, 'Hour'], [180, '3 hours'], [360, '6 hours']].map(([v, l]) => `<option value="${v}" ${st.checkEveryMin == v ? 'selected' : ''}>${l}</option>`).join('')}</select>`)}
      ${row('Read course websites', 'Look for new assignments and changed due dates on each course site.', tog('settings.readHandouts'))}
      ${row('Check sign-up sheets', 'Checks whether your name is on each Google sign-up sheet.', tog('settings.checkSheets') + `<input type="text" value="${esc(S.profile.sheetName)}" data-set="profile.sheetName" placeholder="Name on sheets" style="width:150px" aria-label="Name as written on sign-up sheets">`)}
      ${row('Flag suspicious dates', 'For example a due date a year after the semester ends.', tog('settings.flagSuspicious'))}
      ${row('Your first name', 'Used in the greeting.', `<input type="text" value="${esc(S.profile.name)}" data-set="profile.name" style="width:150px" aria-label="First name">`)}
      ${sy.log && sy.log.length ? `<div class="group-h"><span>Recent sync activity</span></div><div class="list">${sy.log.slice(0, 8).map((l) => `<div class="li"><span class="meta mono" style="width:120px">${fmtDate(new Date(l.at))} ${fmtTime(new Date(l.at))}</span><span class="grow">${esc(l.t)}</span></div>`).join('')}</div>` : ''}
    `)}
    ${sec('claude', 'Claude', `
      ${row('Your Claude subscription', 'Guides, semester summaries and course-site reading run on your Claude plan through Claude Code on this Mac. No API key and nothing extra to pay; it counts toward your plan’s usage limits.', `<span class="meta">${claudeLine()}</span><button class="btn sm" data-act="checkClaude">Check</button>`)}
      ${setupCard(ui.claude)}
      ${row('Read course websites with Claude', 'Claude pulls exact due dates and steps from each course site. Only pages that changed are re-read. Off, or when Claude can’t be reached, the app scans pages for dates and asks you to review what it finds.', tog('settings.claudeSites'))}
    `)}
    ${sec('semesters', 'Semesters', `
      ${S.semesters.map((s2) => row(`${esc(s2.name)} ${s2.id === S.currentSemester ? '<span class="pill new">Current</span>' : s2.archived ? '<span class="pill muted">Past</span>' : ''}`, `${fmtDate(parseYmd(s2.start), { year: true })} to ${fmtDate(parseYmd(s2.end), { year: true })} · ${S.courses.filter((c) => c.semester === s2.id).length} courses, ${S.items.filter((i) => S.courses.some((c) => c.id === i.courseId && c.semester === s2.id)).length} items`, `${ui.archives[s2.id] ? `<button class="btn sm" data-act="openSummary" data-id="${s2.id}">Summary</button>` : `<button class="btn sm" data-act="makeSummary" data-id="${s2.id}" title="Write a summary of every class: notes, work, exams and grades">Make summary</button>`}<button class="btn sm" data-act="viewSem" data-id="${s2.id}">View</button>${s2.id !== S.currentSemester ? `<button class="btn sm danger" data-act="delSem" data-id="${s2.id}">Delete</button>` : ''}`)).join('')}
      ${row('Start a new semester', 'Writes a summary of this semester (every class’s lecture notes, assignments, exams and grades), moves it to Past, and finds your new Moodle courses and class times. Your to-dos and gym plan carry over.', '<button class="btn primary" data-act="newSemester">Start new semester…</button>')}
    `)}
    ${sec('planner', 'Planner', `
      ${row('Week starts on', '', `<select data-set="settings.weekStart" data-type="number"><option value="0" ${st.weekStart == 0 ? 'selected' : ''}>Sunday</option><option value="1" ${st.weekStart == 1 ? 'selected' : ''}>Monday</option></select>`)}
      ${row('Study hours', 'When you usually do homework. Used when the app suggests times for gym sessions.', `<input type="time" value="${st.studyStart}" data-set="settings.studyStart" aria-label="Study start"> to <input type="time" value="${st.studyEnd}" data-set="settings.studyEnd" aria-label="Study end">`)}
    `)}
    ${isExtension && chrome.runtime.sendNativeMessage ? sec('recordnotes', 'RecordNotes', rnSettings(row, tog)) : ''}
    ${sec('reminders', 'Reminders', `
      ${row('Remind me before deadlines', 'Chrome notifications, shown while Chrome is open.', leads.map(([v, l]) => `<label style="display:inline-flex;gap:5px;align-items:center"><input type="checkbox" data-chg="lead" data-v="${v}" ${st.remind.includes(v) ? 'checked' : ''}>${l}</label>`).join(''))}
      ${row('Morning summary', 'One notification with today’s classes, deadlines and gym.', tog('settings.morningSummary') + `<input type="time" value="${st.morningTime}" data-set="settings.morningTime" aria-label="Morning summary time">`)}
      ${row('Before each class', `15 minutes before.${rnOn() && st.rnClassOpen ? ' For classes you take notes in, clicking it opens RecordNotes.' : ''}`, tog('settings.remindClasses'))}
      ${row('Before gym sessions', '30 minutes before.', tog('settings.remindGym'))}
      ${row('Quiet hours', 'No notifications during these hours.', `<input type="time" value="${st.quietStart}" data-set="settings.quietStart" aria-label="Quiet hours start"> to <input type="time" value="${st.quietEnd}" data-set="settings.quietEnd" aria-label="Quiet hours end">`)}
      ${row('Test', '', '<button class="btn" data-act="testNotify">Send a test notification</button>')}
    `)}
    ${sec('appearance', 'Appearance', `
      ${row('Theme', '', `<div class="seg">${[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([k, l]) => `<button data-act="setOpt" data-path="settings.theme" data-v="${k}" aria-pressed="${st.theme === k}">${l}</button>`).join('')}</div>`)}
      ${row('Density', '', `<div class="seg">${[['comfortable', 'Comfortable'], ['compact', 'Compact']].map(([k, l]) => `<button data-act="setOpt" data-path="settings.density" data-v="${k}" aria-pressed="${st.density === k}">${l}</button>`).join('')}</div>`)}
      ${row('Accent color', '', ['#2B59C3', '#0E8A7B', '#6A4FE0', '#C42D45', '#14213D'].map((c) => `<button class="icon-btn" style="background:${c};border:2px solid ${st.accent === c ? 'var(--ink)' : 'transparent'}" data-act="setOpt" data-path="settings.accent" data-v="${c}" aria-label="Accent ${c}"></button>`).join(''))}
      ${row('Course colors', 'Click a course on the Classes page and choose Edit course.', courses().map(tag).join(' '))}
    `)}
    ${sec('data', 'Privacy and data', `
      ${row('Where your data lives', 'Everything is saved in this browser only. Nothing is sent anywhere except Moodle, your course sites and, if you add a key, Anthropic.', '')}
      ${row('Calendar file', 'Classes, gym plan and deadlines as one .ics file.', '<button class="btn" data-act="exportIcs" data-what="all">Download .ics</button>')}
      ${row('Backup', 'Save or restore everything as a file.', '<button class="btn" data-act="exportJson">Export backup</button><label class="btn">Import backup<input type="file" accept="application/json" data-chg="importJson" hidden></label>')}
      ${row('Erase all data', 'Deletes everything and starts over.', '<button class="btn danger" data-act="eraseAll">Erase…</button>')}
    `)}
    </div>
  </div>`;
};

// ---------------------------------------------------------------- dialogs
const dlg = () => $('#dlg');
let dlgSubmit = null;
function openDialog(html, onSubmit) { $('#dlgBody').innerHTML = html; dlgSubmit = onSubmit; dlg().showModal(); }
function closeDialog() { dlg().close(); dlgSubmit = null; render(); }
const dlgHead = (title, sub = '') => `<div class="dlg-h"><div><h2>${title}</h2>${sub ? `<div class="card-sub">${sub}</div>` : ''}</div><button type="button" class="icon-btn" data-act="close" aria-label="Close">✕</button></div>`;

function stepRow(s = { text: '', done: false }) {
  return `<div class="li step"><input type="checkbox" name="sdone" ${s.done ? 'checked' : ''} aria-label="Step done"><input type="text" name="stext" value="${esc(s.text)}" style="flex:1" placeholder="Step" aria-label="Step"><button type="button" class="icon-btn" data-act="rmRow" aria-label="Remove step">✕</button></div>`;
}

function itemDialog(it) {
  const isNew = !it;
  it = it || { courseId: ui.asg.course !== 'all' ? ui.asg.course : (courses()[0] || {}).id, type: 'assignment', title: '', due: '', steps: [], details: '' };
  const c = course(it.courseId);
  openDialog(`<form data-form="dlg">${dlgHead(isNew ? 'Add assignment' : esc(it.title), c ? `${esc(c.code)} · ${esc(c.title)}` : '')}
    <div class="dlg-b">
      ${it.flag ? `<div class="flag" style="background:var(--bad-soft);padding:10px 12px;border-radius:8px">${esc(it.flag)}</div>` : ''}
      <label class="field">Title<input type="text" name="title" value="${esc(it.title)}" required></label>
      <div class="form-grid">
        <label class="field">Course<select name="courseId">${courses().map((x) => `<option value="${x.id}" ${x.id === it.courseId ? 'selected' : ''}>${esc(x.code)}</option>`).join('')}</select></label>
        <label class="field">Type<select name="type">${TYPES.map((t) => `<option value="${t}" ${t === it.type ? 'selected' : ''}>${typeLabel(t)}</option>`).join('')}</select></label>
        <label class="field">Due<input type="datetime-local" name="due" value="${localInput(it.due)}"></label>
        <label class="field">% of grade<input type="number" name="weight" step="0.5" value="${it.weight || ''}"></label>
      </div>
      <label class="field">What you have to do<textarea name="details" rows="3">${esc(it.details)}</textarea></label>
      ${it.brief ? `<details><summary class="card-sub" style="cursor:pointer">The assignment, as posted on Moodle</summary><div class="meta" style="white-space:pre-wrap;margin-top:6px">${esc(it.brief)}</div></details>` : ''}
      ${!isNew ? lectureHelpBlock(it) : ''}
      <div><div class="group-h" style="padding-top:0"><span>Steps</span></div><div class="list" id="steps">${(it.steps || []).map(stepRow).join('')}</div><button type="button" class="btn sm link" data-act="addStep">+ Add step</button></div>
      ${c && c.aiPolicy ? `<div class="card-sub"><b>${esc(c.code)} AI rules:</b> ${esc(c.aiPolicy)}${c.late ? ` <b>Late work:</b> ${esc(c.late)}` : ''}</div>` : ''}
    </div>
    <div class="dlg-f">${!isNew ? '<button type="button" class="btn danger left" data-act="delItem">Delete</button>' : ''}${!isNew ? `<button type="button" class="btn" data-act="openGuide" data-id="${it.id}">${ui.guides[it.id]?.built ? 'Open guide' : 'Make step-by-step guide'}</button>` : ''}${it.url ? `<a class="btn" href="${esc(it.url)}" target="_blank" rel="noopener">Open in ${it.key && it.key.startsWith('m:') ? 'Moodle' : 'course site'}</a>` : ''}<button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Save</button></div></form>`,
  (fd, form) => commit((s) => {
    const steps = $$('.step', form).map((r) => ({ text: $('[name=stext]', r).value.trim(), done: $('[name=sdone]', r).checked })).filter((x) => x.text);
    const data = { title: fd.get('title').trim(), courseId: fd.get('courseId'), type: fd.get('type'), due: fd.get('due') ? new Date(fd.get('due')).toISOString() : '', weight: Number(fd.get('weight')) || undefined, details: fd.get('details'), steps };
    if (isNew) s.items.push({ id: uid(), done: false, ...data });
    else Object.assign(s.items.find((x) => x.id === it.id), data);
  }));
  dlg().dataset.item = isNew ? '' : it.id;
  if (!isNew && it.isNew) commit((s) => { delete s.items.find((x) => x.id === it.id).isNew; }, { rerender: false });
}

function courseDialog(c) {
  const isNew = !c;
  c = c || { code: '', title: '', prof: '', color: PALETTE[courses().length % PALETTE.length], url: '', aiPolicy: '', late: '', sheets: [] };
  openDialog(`<form data-form="dlg">${dlgHead(isNew ? 'Add a course' : `Edit ${esc(c.code)}`, isNew ? 'For courses that aren’t on Moodle. Moodle courses are added automatically when you sync.' : '')}
    <div class="dlg-b">
      <div class="form-grid">
        <label class="field">Course code<input type="text" name="code" value="${esc(c.code)}" placeholder="COMP 321" required></label>
        <label class="field">Section<input type="text" name="section" value="${esc(c.section || '01')}"></label>
        <label class="field">Professor<input type="text" name="prof" value="${esc(c.prof)}"></label>
        <label class="field">Color<input type="color" name="color" value="${c.color}" style="height:36px;padding:2px"></label>
      </div>
      <label class="field">Course name<input type="text" name="title" value="${esc(c.title)}" required></label>
      <label class="field">Course website (where assignments are posted)<input type="url" name="url" value="${esc(c.url)}" placeholder="https://…"></label>
      <label class="field">AI rules for this course<input type="text" name="aiPolicy" value="${esc(c.aiPolicy)}"></label>
      <label class="field">Late work policy<input type="text" name="late" value="${esc(c.late)}"></label>
      <label class="field">Google sign-up sheets (one per line: name | link)<textarea name="sheets" rows="2">${esc((c.sheets || []).map((s) => `${s.name} | ${s.url}`).join('\n'))}</textarea></label>
    </div>
    <div class="dlg-f">${!isNew ? '<button type="button" class="btn danger left" data-act="delCourse">Delete course</button>' : ''}<button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Save</button></div></form>`,
  async (fd) => {
    const url = fd.get('url').trim();
    if (url && isExtension) await ensureHost(url);
    await commit((s) => {
      const sheets = fd.get('sheets').split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((p) => p[1]).map(([name, u]) => ({ name, url: u, signedUp: (c.sheets || []).find((x) => x.url === u)?.signedUp || false }));
      const data = { code: fd.get('code').trim().toUpperCase(), section: fd.get('section').trim(), prof: fd.get('prof').trim(), color: fd.get('color'), title: fd.get('title').trim(), url, aiPolicy: fd.get('aiPolicy'), late: fd.get('late'), sheets };
      if (isNew) s.courses.push({ id: uid(), semester: sem().id, source: url ? 'website' : 'manual', meetings: [], weights: [], grades: [], ...data });
      else Object.assign(s.courses.find((x) => x.id === c.id), data);
    });
  });
  dlg().dataset.course = isNew ? '' : c.id;
}

async function ensureHost(url) {
  try {
    const origin = new URL(url).origin + '/*';
    if (!(await chrome.permissions.contains({ origins: [origin] }))) await chrome.permissions.request({ origins: [origin] });
  } catch { /* user can still add it later */ }
}

function exRow(e = { name: '', sets: '', reps: '', weight: '' }) {
  return `<div class="li ex" style="gap:6px"><input type="text" name="exn" value="${esc(e.name)}" placeholder="Exercise" style="flex:1" aria-label="Exercise"><input type="number" name="exs" value="${esc(e.sets)}" placeholder="Sets" style="width:64px" aria-label="Sets"><input type="text" name="exr" value="${esc(e.reps)}" placeholder="Reps" style="width:64px" aria-label="Reps"><input type="number" name="exw" value="${esc(e.weight)}" placeholder="lb" step="2.5" style="width:74px" aria-label="Weight in pounds"><button type="button" class="icon-btn" data-act="rmRow" aria-label="Remove exercise">✕</button></div>`;
}
function parseTplLine(line) {
  const m = line.match(/^(.*?)\s+(\d+)\s*x\s*(\S+)$/i);
  return m ? { name: m[1], sets: m[2], reps: m[3], weight: lastWeight(m[1]) } : { name: line, sets: '', reps: '', weight: '' };
}
function lastWeight(name) {
  const log = [...S.gym.log].sort((a, b) => b.date.localeCompare(a.date));
  for (const l of log) { const e = (l.exercises || []).find((x) => x.name.toLowerCase() === name.toLowerCase()); if (e && e.weight) return e.weight; }
  return '';
}
function workoutDialog(w) {
  const isNew = !w;
  const today = ymd(new Date());
  const planned = S.gym.plan.find((g) => g.day === new Date().getDay());
  w = w || { date: today, workout: planned?.workout || Object.keys(S.gym.templates)[0] || 'Workout', duration: planned?.duration || 60, exercises: (S.gym.templates[planned?.workout || Object.keys(S.gym.templates)[0]] || []).map(parseTplLine), notes: '' };
  openDialog(`<form data-form="dlg">${dlgHead(isNew ? 'Log a workout' : 'Edit workout', 'Weights fill in from last time.')}
    <div class="dlg-b">
      <div class="form-grid">
        <label class="field">Date<input type="date" name="date" value="${w.date}" required></label>
        <label class="field">Workout<select name="workout" data-chg="pickTpl">${Object.keys(S.gym.templates).map((t) => `<option ${t === w.workout ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
        <label class="field">Minutes<input type="number" name="duration" value="${w.duration}" min="5" step="5"></label>
      </div>
      <div><div class="group-h" style="padding-top:0"><span>Exercises</span><span>sets · reps · lb</span></div><div class="list" id="exs">${w.exercises.map(exRow).join('')}</div><button type="button" class="btn sm link" data-act="addEx">+ Add exercise</button></div>
      <label class="field">Notes<textarea name="notes" rows="2">${esc(w.notes)}</textarea></label>
    </div>
    <div class="dlg-f"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Save workout</button></div></form>`,
  (fd, form) => commit((s) => {
    const exercises = $$('.ex', form).map((r) => ({ name: $('[name=exn]', r).value.trim(), sets: $('[name=exs]', r).value, reps: $('[name=exr]', r).value, weight: $('[name=exw]', r).value })).filter((e) => e.name);
    const data = { date: fd.get('date'), workout: fd.get('workout'), duration: Number(fd.get('duration')) || 60, exercises, notes: fd.get('notes') };
    if (isNew) s.gym.log.push({ id: uid(), ...data }); else Object.assign(s.gym.log.find((x) => x.id === w.id), data);
  }).then(() => toast(isNew ? 'Workout logged' : 'Workout saved')));
}

function todoDialog(t) {
  openDialog(`<form data-form="dlg">${dlgHead('Edit to-do')}<div class="dlg-b">
    <label class="field">To-do<input type="text" name="text" value="${esc(t.text)}" required></label>
    <div class="form-grid"><label class="field">Date<input type="date" name="due" value="${t.due || ''}"></label>
    <label class="field">Course<select name="courseId"><option value="">None</option>${courses().map((c) => `<option value="${c.id}" ${t.courseId === c.id ? 'selected' : ''}>${esc(c.code)}</option>`).join('')}</select></label></div>
  </div><div class="dlg-f"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Save</button></div></form>`,
  (fd) => commit((s) => Object.assign(s.todos.find((x) => x.id === t.id), { text: fd.get('text').trim(), due: fd.get('due'), courseId: fd.get('courseId') })));
}

function semesterDialog() {
  const cur = S.semesters.find((s) => s.id === S.currentSemester);
  const ce = parseYmd(cur.end);
  const spring = ce.getMonth() >= 8;
  const y = spring ? ce.getFullYear() + 1 : ce.getFullYear();
  const name = spring ? `Spring ${y}` : `Fall ${y}`;
  const guess = spring ? { start: `${y}-01-25`, classesEnd: `${y}-05-01`, end: `${y}-05-12` } : { start: `${y}-09-03`, classesEnd: `${y}-12-10`, end: `${y}-12-18` };
  openDialog(`<form data-form="dlg">${dlgHead('Start a new semester', `${esc(cur.name)} moves to Past. You can still open it from the semester menu.`)}
    <div class="dlg-b">
      <div class="form-grid">
        <label class="field">Name<input type="text" name="name" value="${name}" required></label>
        <label class="field">First day of classes<input type="date" name="start" value="${guess.start}" required></label>
        <label class="field">Last day of classes<input type="date" name="classesEnd" value="${guess.classesEnd}" required></label>
        <label class="field">Last day of finals<input type="date" name="end" value="${guess.end}" required></label>
      </div>
      <div class="card-sub">Check these against the academic calendar. You can add breaks on the Classes page afterwards.</div>
      <div class="card-sub" style="background:var(--accent-soft);color:var(--ink);padding:10px 12px;border-radius:8px"><b>${esc(cur.name)} gets a summary.</b> Before switching, the planner records every class: lecture notes from RecordNotes, assignments, exams, grades and guides. Claude then writes a detailed summary of each class in a new tab, on your Claude subscription. You’ll find it under Settings → Semesters.</div>
      <div><div class="group-h" style="padding-top:0"><span>Moodle courses</span><button type="button" class="btn sm" data-act="findMoodle">Find my Moodle courses</button></div><div class="list" id="mcourses"><div class="empty">Click Find my Moodle courses. Courses usually appear on Moodle a week or two before classes start, and sync adds any that show up later.</div></div></div>
      <label class="field">Courses that aren’t on Moodle (one per line: code | name | website)<textarea name="extra" rows="3" placeholder="COMP 211 | Computer Science I | https://…"></textarea></label>
      <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="times" checked> Look up class times on WesMaps</label>
    </div>
    <div class="dlg-f"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Start semester</button></div></form>`,
  async (fd, form) => {
    const id = 's' + uid();
    const newSem = { id, name: fd.get('name').trim(), start: fd.get('start'), classesEnd: fd.get('classesEnd'), end: fd.get('end'), breaks: [], archived: false };
    newSem.term = termCode(newSem);
    const picked = $$('#mcourses input:checked', form).map((x) => JSON.parse(x.value));
    const extra = fd.get('extra').split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((p) => p[0]);
    const list = [
      ...picked.map((m, i) => ({ id: uid(), semester: id, code: courseCode(m.shortname) || m.shortname, section: (m.shortname.match(/\d{3}[A-Z]?-(\d{2})/) || [])[1] || '01', title: m.fullname.replace(/^[A-Z]{2,5}\d{3}\S*\s*-\s*/, ''), prof: '', color: PALETTE[i % PALETTE.length], source: 'moodle', moodleId: m.id, url: '', meetings: [], weights: [], grades: [], sheets: [], aiPolicy: '' })),
      ...extra.map((p, i) => ({ id: uid(), semester: id, code: p[0].toUpperCase(), section: '01', title: p[1] || p[0], prof: '', color: PALETTE[(picked.length + i) % PALETTE.length], source: 'website', url: p[2] || '', meetings: [], weights: [], grades: [], sheets: [], aiPolicy: '' }))
    ];
    if (fd.get('times')) {
      for (const c of list) {
        try { const secs = await wesmapsLookup(c.code, newSem.term); const sct = secs.find((x) => x.section === c.section) || secs[0]; if (sct) c.meetings = sct.meetings; } catch { /* catalog unreachable */ }
      }
    }
    const oldId = S.currentSemester;
    let recorded = false;
    try { await recordSemester(S, oldId); recorded = true; } catch (e) { console.error('Semester summary', e); }
    await commit((s) => {
      s.semesters.find((x) => x.id === s.currentSemester).archived = true;
      s.semesters.push(newSem);
      s.courses.push(...list);
      s.currentSemester = id; s.viewSemester = id;
      s.sync.status = 'never'; s.inbox = [];
    });
    location.hash = '#classes';
    toast(`${newSem.name} started with ${list.length} courses${recorded ? `. ${cur.name}’s summary opened in a new tab.` : ''}`);
    if (recorded) { await loadLibrary(); render(); openSummary(oldId, true); }
  });
}

function confirmDialog(title, body, label, fn) {
  openDialog(`<form data-form="dlg">${dlgHead(title)}<div class="dlg-b"><p style="margin:0">${body}</p></div><div class="dlg-f"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary" style="background:var(--bad);border-color:var(--bad)">${label}</button></div></form>`, fn);
}

// ---------------------------------------------------------------- actions
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function doSync(quietly = false) {
  if (!isExtension) { if (!quietly) toast('Syncing works once this is installed as a Chrome extension.'); return; }
  const btn = $('#syncBtn'); btn.disabled = true; btn.textContent = 'Syncing…';
  try {
    const r = await chrome.runtime.sendMessage({ type: 'sync' });
    S = await load(); lastJSON = JSON.stringify(S);
    if (!quietly || r.log.length) toast(r.status === 'signin' ? 'Sign in to Moodle, then sync again.' : r.log.length ? r.log.slice(0, 2).join(' · ') + (r.log.length > 2 ? ` (+${r.log.length - 2} more)` : '') : 'Everything is up to date.');
  } catch (e) { toast('Sync failed: ' + e.message); }
  btn.disabled = false; btn.textContent = 'Sync now';
  render();
}

function clashes(g) {
  const s = sem();
  const a = minutes(g.time), b = a + g.duration;
  return courses().flatMap((c) => (c.meetings || []).filter((m) => m.days.includes(g.day) && minutes(m.start) < b && a < minutes(m.end)).map(() => c));
}
function fitGym() {
  let moved = 0;
  commit((s) => {
    for (const g of s.gym.plan) {
      if (!clashes(g).length) continue;
      const busy = courses().flatMap((c) => (c.meetings || []).filter((m) => m.days.includes(g.day)).map((m) => [minutes(m.start) - 15, minutes(m.end) + 15])).sort((x, y) => x[0] - y[0]);
      const study = [minutes(s.settings.studyStart), minutes(s.settings.studyEnd)];
      const free = (t) => t + g.duration <= 21 * 60 && busy.every(([x, y]) => t + g.duration <= x || t >= y) && (t + g.duration <= study[0] || t >= study[1]);
      const cands = [];
      for (let t = 7 * 60; t <= 21 * 60; t += 15) if (free(t)) cands.push(t);
      if (!cands.length) continue;
      const orig = minutes(g.time);
      const best = cands.sort((x, y) => Math.abs(x - orig) - Math.abs(y - orig))[0];
      g.time = `${pad(Math.floor(best / 60))}:${pad(best % 60)}`; moved++;
    }
  }).then(() => toast(moved ? `Moved ${moved} session${moved > 1 ? 's' : ''} to free time` : 'No clashes with your classes'));
}

const ACT = {
  sync: () => doSync(),
  go: (el) => { location.hash = '#' + el.dataset.to; },
  close: () => closeDialog(),
  viewCurrent: () => commit((s) => { s.viewSemester = s.currentSemester; }),
  viewSem: (el) => { commit((s) => { s.viewSemester = el.dataset.id; }); location.hash = '#dashboard'; },
  delSem: (el) => { const x = S.semesters.find((s) => s.id === el.dataset.id); confirmDialog(`Delete ${esc(x.name)}?`, 'This removes its courses, assignments and grades from the app. This can’t be undone.', 'Delete semester', () => commit((s) => { const ids = new Set(s.courses.filter((c) => c.semester === x.id).map((c) => c.id)); s.items = s.items.filter((i) => !ids.has(i.courseId)); s.courses = s.courses.filter((c) => c.semester !== x.id); s.semesters = s.semesters.filter((y) => y.id !== x.id); if (s.viewSemester === x.id) s.viewSemester = s.currentSemester; })); },
  month: (el) => { const a = ui.monthAnchor; ui.monthAnchor = new Date(a.getFullYear(), a.getMonth() + Number(el.dataset.d), 1); render(); },
  gotoDay: (el) => { ui.calAnchor = parseYmd(el.dataset.day); ui.calMode = 'week'; location.hash = '#calendar'; render(); },
  calMode: (el) => { ui.calMode = el.dataset.m; render(); },
  calNav: (el) => { const d = Number(el.dataset.d); if (!d) ui.calAnchor = startOfDay(new Date()); else if (ui.calMode === 'week') ui.calAnchor = addDays(ui.calAnchor, 7 * d); else ui.calAnchor = new Date(ui.calAnchor.getFullYear(), ui.calAnchor.getMonth() + d, 1); render(); },
  courseItems: (el) => { ui.asg.course = el.dataset.id; ui.asg.status = 'open'; location.hash = '#assignments'; },
  asgFilter: (el) => { ui.asg = { course: 'all', status: el.dataset.status || 'open', q: '' }; },
  asgCourse: (el) => { ui.asg.course = el.dataset.id; render(); },
  asgStatus: (el) => { ui.asg.status = el.dataset.s; render(); },
  openItem: (el) => itemDialog(S.items.find((i) => i.id === el.dataset.id)),
  newItem: () => itemDialog(null),
  delItem: () => { const id = dlg().dataset.item; dlg().close(); commit((s) => { s.items = s.items.filter((i) => i.id !== id); }); toast('Assignment deleted'); },
  addStep: () => { $('#steps').insertAdjacentHTML('beforeend', stepRow()); $('#steps .step:last-child [name=stext]').focus(); },
  rmRow: (el) => el.closest('.li').remove(),
  inboxAdd: (el) => commit((s) => { const i = s.inbox.findIndex((x) => x.id === el.dataset.id); if (i >= 0) { s.items.push(s.inbox[i]); s.inbox.splice(i, 1); } }),
  inboxDrop: (el) => commit((s) => { s.inbox = s.inbox.filter((x) => x.id !== el.dataset.id); }),
  rnCheck: async () => { toast('Checking RecordNotes…'); const r = await chrome.runtime.sendMessage({ type: 'bridge' }).catch((e) => ({ ok: false, error: String(e) })); S = await load(); lastJSON = JSON.stringify(S); render(); toast(r && r.ok ? 'RecordNotes is connected' : 'RecordNotes isn’t reachable. See Settings → RecordNotes.'); },
  rnOpen: async (el) => { const r = await openFile(el.dataset.path); if (!r.ok) toast('Couldn’t open that PDF: ' + (r.error || 'unknown problem')); },
  rnReveal: async (el) => { await revealFile(el.dataset.path); },
  rnStart: async (el) => { const c = course(el.dataset.id); const r = await launchFor(c); toast(r.ok ? `Opening RecordNotes for ${c.code}…` : 'Couldn’t open RecordNotes: ' + (r.error || '')); },
  rnLecture: async (el) => {
    const c = course(el.dataset.c), lec = (S.rn?.lectures || []).find((l) => l.id === el.dataset.lec);
    if (!c || !lec) return;
    const r = await openNotes(c, lec, el.dataset.sec || '');
    toast(r.ok ? 'Opening these notes in RecordNotes…' : 'Couldn’t open RecordNotes: ' + (r.error || ''));
  },
  rnSkip: (el) => commit((s) => { s.rn.skipped[`${el.dataset.id}|${el.dataset.day}`] = new Date().toISOString(); }),
  quickTodo: () => { ui.todoAdd = !ui.todoAdd; render(); },
  delTodo: (el) => commit((s) => { s.todos = s.todos.filter((t) => t.id !== el.dataset.id); }),
  editTodo: (el) => todoDialog(S.todos.find((t) => t.id === el.dataset.id)),
  clearDone: () => commit((s) => { s.todos = s.todos.filter((t) => !t.done); }),
  addCourse: () => courseDialog(null),
  editCourse: (el) => courseDialog(course(el.dataset.id)),
  delCourse: () => { const id = dlg().dataset.course; const c = course(id); confirmDialog(`Delete ${esc(c.code)}?`, 'Its assignments are deleted too.', 'Delete course', () => commit((s) => { s.courses = s.courses.filter((x) => x.id !== id); s.items = s.items.filter((i) => i.courseId !== id); })); },
  addMeet: (el) => commit((s) => { s.courses.find((c) => c.id === el.dataset.id).meetings.push({ days: [1, 3], start: '10:00', end: '11:20', room: '' }); }),
  delMeet: (el) => commit((s) => { s.courses.find((c) => c.id === el.dataset.c).meetings.splice(Number(el.dataset.m), 1); }),
  wesmaps: async (el) => { const n = await lookupTimes([course(el.dataset.id)]); toast(n ? 'Class times updated from WesMaps' : 'Couldn’t find this course on WesMaps'); },
  wesmapsAll: async () => { const n = await lookupTimes(courses()); toast(`Found times for ${n} of ${courses().length} courses`); },
  addBrk: () => commit((s) => { const x = sem(); x.breaks = x.breaks || []; x.breaks.push({ name: 'Break', start: x.start, end: x.start }); }),
  delBrk: (el) => commit(() => { sem().breaks.splice(Number(el.dataset.i), 1); }),
  exportIcs: (el) => {
    const w = el.dataset.what;
    const opts = { classes: w === 'all' || w === 'classes', deadlines: w === 'all', gym: w === 'all' || w === 'gym' };
    download(`${sem().name.replace(/\s+/g, '-')}-${w}.ics`, buildICS(S, sem(), opts), 'text/calendar');
    toast('Calendar file downloaded. Import it into Google or Apple Calendar.');
  },
  logWorkout: () => workoutDialog(null),
  editWorkout: (el) => workoutDialog(S.gym.log.find((l) => l.id === el.dataset.id)),
  delWorkout: (el) => commit((s) => { s.gym.log = s.gym.log.filter((l) => l.id !== el.dataset.id); }),
  addEx: () => { $('#exs').insertAdjacentHTML('beforeend', exRow()); $('#exs .ex:last-child [name=exn]').focus(); },
  addGym: () => commit((s) => { s.gym.plan.push({ id: uid(), day: 5, time: '17:00', duration: 60, workout: Object.keys(s.gym.templates)[0] || 'Workout' }); }),
  delGym: (el) => commit((s) => { s.gym.plan = s.gym.plan.filter((g) => g.id !== el.dataset.id); }),
  fitGym: () => fitGym(),
  addTpl: () => openDialog(`<form data-form="dlg">${dlgHead('New workout template')}<div class="dlg-b"><label class="field">Name<input type="text" name="name" required placeholder="Upper body"></label><label class="field">Exercises, one per line<textarea name="ex" rows="5" placeholder="Bench press 3x8"></textarea></label></div><div class="dlg-f"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Create</button></div></form>`,
    (fd) => commit((s) => { s.gym.templates[fd.get('name').trim()] = fd.get('ex').split('\n').map((x) => x.trim()).filter(Boolean); })),
  delTpl: (el) => commit((s) => { delete s.gym.templates[el.dataset.t]; }),
  delGrade: (el) => commit((s) => { s.courses.find((c) => c.id === el.dataset.c).grades.splice(Number(el.dataset.i), 1); }),
  delWeight: (el) => commit((s) => { s.courses.find((c) => c.id === el.dataset.c).weights.splice(Number(el.dataset.i), 1); }),
  scrollTo: (el, e) => { e.preventDefault(); document.getElementById(el.dataset.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); },
  setOpt: (el) => commit((s) => { setPath(s, el.dataset.path, el.dataset.v); }),
  newSemester: () => semesterDialog(),
  openSummary: (el) => openSummary(el.dataset.id),
  makeSummary: async (el) => { toast('Recording the semester…'); await recordSemester(S, el.dataset.id); await loadLibrary(); render(); openSummary(el.dataset.id, true); },
  openGuide: (el, e) => { e.stopPropagation(); openGuide(el.dataset.id); },
  findMoodle: async (el) => {
    const box = $('#mcourses');
    if (!isExtension) { box.innerHTML = '<div class="empty">Works once installed as a Chrome extension.</div>'; return; }
    el.disabled = true; box.innerHTML = '<div class="empty">Looking…</div>';
    try {
      const d = await fetchMoodle(S.settings.moodleBase, new Date(Date.now() + 200 * DAY).toISOString());
      if (d.signin) box.innerHTML = `<div class="empty">Sign in to <a href="${esc(S.settings.moodleBase)}/my/" target="_blank">Moodle</a> first, then try again.</div>`;
      else {
        const old = new Set(S.courses.map((c) => c.moodleId).filter(Boolean));
        box.innerHTML = d.courses.map((c) => `<label class="li"><input type="checkbox" value="${esc(JSON.stringify({ id: c.id, shortname: c.shortname, fullname: c.fullname }))}" ${old.has(c.id) ? '' : 'checked'}><span class="grow">${esc(c.fullname)}</span>${old.has(c.id) ? '<span class="pill muted">this semester</span>' : ''}</label>`).join('') || '<div class="empty">No current courses on Moodle yet.</div>';
      }
    } catch (e) { box.innerHTML = `<div class="empty">Couldn’t reach Moodle: ${esc(e.message)}</div>`; }
    el.disabled = false;
  },
  copyCmd: (el) => { navigator.clipboard.writeText(el.dataset.cmd).then(() => toast('Copied. Paste it in Terminal.'), () => toast(el.dataset.cmd)); },
  hideClaudeSetup: () => { commit((st) => { st.settings.hideClaudeSetup = true; }); toast('Hidden. Settings → Claude has the setup anytime.'); },
  checkClaude: async (el) => { el.disabled = true; ui.claude = { checking: true }; render(); ui.claude = await subscriptionStatus(); render(); toast(ui.claude.signedIn ? 'Claude is connected to your subscription.' : 'Not connected yet: follow the step shown.'); },
  testNotify: () => { if (isExtension) chrome.runtime.sendMessage({ type: 'testNotify' }); else toast('Notifications work once installed as a Chrome extension.'); },
  exportJson: () => download(`semester-planner-backup-${ymd(new Date())}.json`, JSON.stringify(S, null, 2), 'application/json'),
  eraseAll: () => confirmDialog('Erase all data?', 'This deletes every semester, assignment, to-do and workout from this browser. Export a backup first if you might want it back.', 'Erase everything', async () => { await erase(); S = await load(); lastJSON = JSON.stringify(S); location.hash = '#dashboard'; render(); })
};

async function lookupTimes(list) {
  let n = 0;
  const term = termCode(sem());
  for (const c of list) {
    try {
      const secs = await wesmapsLookup(c.code, term);
      const sct = secs.find((x) => x.section === (c.section || '01')) || secs[0];
      if (sct && sct.meetings.length) { await commit((s) => { s.courses.find((x) => x.id === c.id).meetings = sct.meetings; }, { rerender: false }); n++; }
    } catch { /* offline or not in catalog */ }
  }
  render();
  return n;
}

function setPath(obj, path, val) {
  const ks = path.split('.'); const last = ks.pop();
  ks.reduce((o, k) => o[k], obj)[last] = val;
}

const CHG = {
  toggleItem: (el) => commit((s) => { const it = s.items.find((i) => i.id === el.dataset.id); it.done = el.checked; delete it.doneBy; delete it.isNew; }),
  toggleTodo: (el) => commit((s) => { s.todos.find((t) => t.id === el.dataset.id).done = el.checked; }),
  viewSemester: (el) => commit((s) => { s.viewSemester = el.value; }),
  meetDay: (el) => commit((s) => { const m = s.courses.find((c) => c.id === el.dataset.c).meetings[Number(el.dataset.m)]; const d = Number(el.dataset.d); m.days = el.checked ? [...new Set([...m.days, d])].sort() : m.days.filter((x) => x !== d); }),
  meet: (el) => commit((s) => { s.courses.find((c) => c.id === el.dataset.c).meetings[Number(el.dataset.m)][el.dataset.f] = el.value; }),
  sem: (el) => commit(() => { if (el.value || el.dataset.f === 'name') sem()[el.dataset.f] = el.value; }),
  brk: (el) => commit(() => { sem().breaks[Number(el.dataset.i)][el.dataset.f] = el.value; }),
  gym: (el) => commit((s) => { const g = s.gym.plan.find((x) => x.id === el.dataset.id); g[el.dataset.f] = ['day', 'duration'].includes(el.dataset.f) ? Number(el.value) : el.value; }),
  tpl: (el) => commit((s) => { s.gym.templates[el.dataset.t] = el.value.split('\n').map((x) => x.trim()).filter(Boolean); }, { rerender: false }),
  weightDone: (el) => commit((s) => { s.courses.find((c) => c.id === el.dataset.c).weights[Number(el.dataset.i)].done = el.checked; }),
  rnLink: (el) => commit((s) => { s.settings.rnLinks[el.dataset.k] = el.value; }),
  lead: (el) => commit((s) => { const v = Number(el.dataset.v); s.settings.remind = el.checked ? [...new Set([...s.settings.remind, v])].sort((a, b) => b - a) : s.settings.remind.filter((x) => x !== v); }, { rerender: false }),
  pickTpl: (el) => { $('#exs').innerHTML = (S.gym.templates[el.value] || []).map(parseTplLine).map(exRow).join(''); const g = S.gym.plan.find((p) => p.workout === el.value); if (g) el.form.duration.value = g.duration; },
  importJson: async (el) => {
    try { const data = JSON.parse(await el.files[0].text()); if (!data.semesters || !data.courses) throw new Error('Not a Semester Planner backup'); await commit((s) => { Object.keys(s).forEach((k) => delete s[k]); Object.assign(s, data); }); toast('Backup restored'); }
    catch (e) { toast('Couldn’t import: ' + e.message); }
  }
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || !ACT[el.dataset.act]) return;
  if (el.tagName === 'BUTTON' && el.type !== 'submit') e.preventDefault();
  ACT[el.dataset.act](el, e);
});
document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.chg && CHG[el.dataset.chg]) return CHG[el.dataset.chg](el);
  if (el.dataset.set) {
    const v = el.dataset.type === 'bool' ? el.checked : el.dataset.type === 'number' ? Number(el.value) : el.value;
    const path = el.dataset.set;
    commit((s) => setPath(s, path, v), { rerender: el.dataset.type !== 'bool' && el.type !== 'text' && el.type !== 'password' && el.type !== 'url' })
      .then(() => { if (path === 'settings.checkEveryMin' && isExtension) chrome.runtime.sendMessage({ type: 'reschedule' }); });
  }
});
document.addEventListener('input', (e) => {
  if (e.target.dataset.input === 'asgQ') {
    ui.asg.q = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const n = $('[data-input=asgQ]'); n.focus(); n.setSelectionRange(pos, pos);
  }
});
document.addEventListener('submit', async (e) => {
  const f = e.target;
  e.preventDefault();
  const fd = new FormData(f);
  if (f.dataset.form === 'dlg' && dlgSubmit) {
    const fn = dlgSubmit;
    const btn = f.querySelector('.dlg-f .btn.primary'); if (btn) { btn.disabled = true; }
    try { await fn(fd, f); } finally { if (dlg().open) { dlg().close(); dlgSubmit = null; render(); } }
    return;
  }
  if (f.dataset.form === 'quickTodo') { ui.todoAdd = false; return commit((s) => { s.todos.unshift({ id: uid(), text: fd.get('text').trim(), done: false, due: '' }); }); }
  if (f.dataset.form === 'addTodo') return commit((s) => { s.todos.unshift({ id: uid(), text: fd.get('text').trim(), done: false, due: fd.get('due'), courseId: fd.get('courseId') }); });
  if (f.dataset.form === 'addGrade') return commit((s) => { s.courses.find((c) => c.id === f.dataset.c).grades.push({ name: fd.get('name').trim(), score: Number(fd.get('score')) }); });
  if (f.dataset.form === 'addWeight') return commit((s) => { s.courses.find((c) => c.id === f.dataset.c).weights.push({ name: fd.get('name').trim(), pct: Number(fd.get('pct')), done: false }); });
});
dlg().addEventListener('close', () => { dlgSubmit = null; });
dlg().addEventListener('click', (e) => { if (e.target === dlg()) closeDialog(); });

boot();
