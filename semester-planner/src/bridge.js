// RecordNotes link. The RecordNotes app on this Mac includes a small helper (native messaging host
// com.recordnotes.bridge) that keeps a shared file between this planner and the RecordNotes notebook.
// - The planner publishes the current semester, courses, class times and deadlines, and which notebook
//   class goes with which course.
// - The notebook publishes each lecture: title, summary, to-dos and deadlines mentioned in class, and what
//   the professor said will be on the exam. The helper also lists the notes PDFs in ~/Desktop/School.
// Deadlines from lectures go to the planner's review inbox, never straight onto the list.
import { load, save, uid } from './store.js';
import { eventsBetween, startOfDay, addDays, ymd, parseYmd } from './schedule.js';
import { courseCode } from './sync.js';

const HOST = 'com.recordnotes.bridge';
const LECTURE_DAYS = 150;   // lectures kept in the planner
const TASK_DAYS = 21;       // lectures whose to-dos are still worth importing

export function call(req) {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendNativeMessage) { resolve({ ok: false, noHost: true, error: 'Not running as an extension' }); return; }
    try {
      chrome.runtime.sendNativeMessage(HOST, req, (res) => {
        if (chrome.runtime.lastError) resolve({ ok: false, noHost: true, error: chrome.runtime.lastError.message });
        else resolve(res || { ok: false, error: 'No answer' });
      });
    } catch (e) { resolve({ ok: false, noHost: true, error: String(e.message || e) }); }
  });
}

// ---------- matching notebook classes to courses

const STOP = new Set(['the', 'and', 'of', 'in', 'to', 'for', 'on', 'with', 'an', 'intro', 'introduction', 'course', 'class', 'its', 'age']);
const words = (s) => String(s || '').toLowerCase().replace(/&/g, ' ').split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)).map((w) => w.replace(/s$/, ''));

export function matchScore(className, c) {
  const code = courseCode(String(className || '').toUpperCase());
  if (code && code === c.code) return 2;
  const a = words(className); if (!a.length) return 0;
  const b = new Set(words(`${c.title} ${c.code}`));
  return a.filter((w) => b.has(w)).length / a.length;
}

export function guessCourse(className, courses) {
  let best = null, score = 0;
  for (const c of courses) { const s = matchScore(className, c); if (s > score) { best = c; score = s; } }
  return score >= 0.5 ? best : null;
}

/** notebook class id → course id ('' when you said it isn't one of your courses). */
export function linkMap(state) {
  const sem = state.semesters.find((s) => s.id === state.currentSemester);
  const courses = state.courses.filter((c) => c.semester === sem.id);
  const manual = state.settings.rnLinks || {};
  const out = {};
  for (const k of state.rn?.classes || []) {
    if (k.id in manual) { out[k.id] = courses.some((c) => c.id === manual[k.id]) ? manual[k.id] : ''; continue; }
    const g = guessCourse(k.name, courses);
    out[k.id] = g ? g.id : '';
  }
  return out;
}
export const classesFor = (state, courseId) => { const m = linkMap(state); return Object.keys(m).filter((k) => m[k] === courseId); };
export const lecturesFor = (state, courseId) => { const ids = new Set(classesFor(state, courseId)); return (state.rn?.lectures || []).filter((l) => ids.has(l.classId)).sort((a, b) => b.date.localeCompare(a.date)); };
/** Lectures whose notes help with this assignment (RecordNotes matched them), newest first. */
export function lectureHelp(state, item) {
  const out = [];
  for (const l of state.rn?.lectures || []) for (const h of l.hw || []) if (h.itemId === item.id) out.push({ lec: l, secs: h.secs, why: h.why, notes: h.secs.map((t) => (l.hwNotes || []).find((x) => x.title === t)).filter(Boolean) });
  return out;
}
export function pdfsFor(state, courseId, date) {
  const names = new Set(classesFor(state, courseId).map((id) => (state.rn.classes.find((k) => k.id === id)?.name || '').toLowerCase()));
  return (state.rn?.notes || []).filter((p) => names.has(String(p.folder).toLowerCase()) && (!date || p.date === date));
}

// ---------- what the planner shares

export function snapshot(state) {
  const sem = state.semesters.find((s) => s.id === state.currentSemester);
  const courses = state.courses.filter((c) => c.semester === sem.id);
  const ids = new Set(courses.map((c) => c.id));
  const since = Date.now() - 14 * 86400000;
  const items = state.items
    .filter((i) => ids.has(i.courseId) && (!i.due || new Date(i.due) >= since || !i.done))
    .sort((a, b) => (a.due || '9').localeCompare(b.due || '9')).slice(0, 300)
    .map((i) => {
      const out = { id: i.id, courseId: i.courseId, title: i.title, type: i.type, due: i.due || '', done: !!i.done, weight: i.weight || 0, details: String(i.details || '').slice(0, 300) };
      // What open work asks for (Moodle description, steps from the syllabus or course site): RecordNotes matches lectures to it.
      if (!i.done) {
        if (i.brief) out.brief = String(i.brief).slice(0, 1500);
        const steps = (i.steps || []).map((x) => String(x.text || '').slice(0, 160)).filter(Boolean).slice(0, 10);
        if (steps.length) out.steps = steps;
      }
      return out;
    });
  return {
    version: 1,
    profile: { name: state.profile.name || '' },
    semester: { id: sem.id, name: sem.name, start: sem.start, classesEnd: sem.classesEnd || sem.end, end: sem.end, breaks: sem.breaks || [] },
    courses: courses.map((c) => ({ id: c.id, code: c.code, title: c.title, prof: c.prof || '', color: c.color, meetings: c.meetings || [], aiPolicy: c.aiPolicy || '' })),
    items,
    links: linkMap(state)
  };
}

// ---------- turning what was said in class into planner items

const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const WD = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** A due date in a sentence like "HW 9 due Friday" or "paper due Dec 12 at 5pm", relative to the lecture's date. */
export function parseWhen(text, lectureDate) {
  const t = String(text).toLowerCase();
  const base = parseYmd(lectureDate);
  let d = null;
  let m = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?!\d)/);
  if (m) { d = new Date(base.getFullYear(), MON[m[1]], Number(m[2])); if (d < addDays(base, -60)) d.setFullYear(d.getFullYear() + 1); }
  if (!d && (m = t.match(/\b(\d{1,2})\/(\d{1,2})\b/))) { d = new Date(base.getFullYear(), Number(m[1]) - 1, Number(m[2])); if (d < addDays(base, -60)) d.setFullYear(d.getFullYear() + 1); }
  if (!d && /\btomorrow\b/.test(t)) d = addDays(base, 1);
  if (!d && /\btonight\b|\btoday\b|end of (the )?day/.test(t)) d = new Date(base);
  if (!d && (m = t.match(/\b(next\s+)?(sun|mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?)(day)?\b/))) {
    const want = WD.findIndex((w) => w.startsWith(m[2].slice(0, 3)));
    let n = (want - base.getDay() + 7) % 7 || 7;
    if (m[1] && n <= 2) n += 7;   // "next Tuesday" said on a Monday or Sunday means the week after
    d = addDays(base, n);
  }
  if (!d && /\bnext week\b/.test(t)) return null;
  if (!d) return null;
  const tm = t.match(/\b(\d{1,2})(?::(\d{2}))?\s?(am|pm)\b/) || (/\bnoon\b/.test(t) ? [0, '12', '00', 'pm'] : /\bmidnight\b/.test(t) ? [0, '11', '59', 'pm'] : null);
  if (tm) { let h = Number(tm[1]) % 12; if (tm[3] === 'pm') h += 12; d.setHours(h, Number(tm[2] || 0), 0, 0); }
  else if (/before class|in class|start of class/.test(t)) d.setHours(9, 0, 0, 0);
  else d.setHours(23, 59, 0, 0);
  return d.toISOString();
}
const guessType = (t) => /\b(exam|midterm|final)\b/i.test(t) ? 'exam' : /\bquiz/i.test(t) ? 'quiz' : /\bread(ing)?\b|chapter|pages?\b/i.test(t) ? 'reading' : /\bproject\b/i.test(t) ? 'project' : /\b(paper|essay)\b/i.test(t) ? 'paper' : /\bpost\b|forum/i.test(t) ? 'post' : /sign[- ]?up/i.test(t) ? 'signup' : 'assignment';
const DEADLINE = /\b(due|hw|homework|assignment|problem set|pset|exam|midterm|final|quiz|project|paper|essay|read|reading|chapter|lab|presentation|submit|turn in|hand in|post|sign[- ]?up)\b/i;

/** Tasks for one lecture: the notebook's own (Claude-structured) list, or parsed from its plain to-do lines. */
export function lectureTasks(lec) {
  if (Array.isArray(lec.tasks) && !lec.tasksPending) {
    return lec.tasks.filter((x) => x && x.title).map((x) => ({ key: String(x.key || x.title).slice(0, 80), title: String(x.title).slice(0, 140), due: x.due || '', type: x.type || guessType(x.title), quote: String(x.quote || '').slice(0, 300) }));
  }
  return (lec.todo || []).filter((x) => DEADLINE.test(x)).map((x) => ({ key: norm(x).slice(0, 80), title: String(x).replace(/\*\*|`/g, '').slice(0, 140), due: parseWhen(x, lec.date) || '', type: guessType(x), quote: String(x).slice(0, 300) }));
}

const norm = (s) => String(s || '').toLowerCase().replace(/homework|problem set|pset/g, 'hw').replace(/[^a-z0-9]+/g, ' ').trim();
const numKey = (s) => { const m = norm(s).match(/\b(hw|assignment|lab|quiz|exam|project|paper|reading|chapter|midterm)\s*(\d+)/); return m ? m[1] + m[2] : ''; };
export function sameItem(a, b) {
  const ka = numKey(a.title), kb = numKey(b.title);
  if (ka && kb) return ka === kb;
  const wa = new Set(norm(a.title).split(' ').filter((w) => w.length > 2)), wb = new Set(norm(b.title).split(' ').filter((w) => w.length > 2));
  const inter = [...wa].filter((w) => wb.has(w)).length;
  if (inter && inter / Math.min(wa.size, wb.size) >= 0.75) return true;
  return !!(a.due && b.due && a.type === b.type && Math.abs(new Date(a.due) - new Date(b.due)) < 86400000 && ['exam', 'quiz', 'project', 'paper'].includes(a.type));
}

// ---------- taking in what the notebook shares

export function applyNotebook(state, res, now = new Date()) {
  const nb = res.notebook || {};
  state.rn ??= {};
  const rn = state.rn;
  const sem = state.semesters.find((s) => s.id === state.currentSemester);
  const cutoff = ymd(addDays(now, -LECTURE_DAYS));
  rn.classes = (nb.classes || []).map((k) => ({ id: k.id, name: String(k.name || '') }));
  rn.lectures = Object.values(nb.lectures || {}).filter((l) => l && l.id && l.date >= cutoff)
    .map((l) => ({ id: l.id, classId: l.classId, date: l.date, started: l.started || 0, title: l.title || '', tldr: l.tldr || '', sections: (l.sections || []).slice(0, 20), todo: (l.todo || []).slice(0, 20), exam: (l.exam || []).slice(0, 20), tasks: l.tasks, tasksPending: !!l.tasksPending, minutes: l.minutes || 0,
      hw: (Array.isArray(l.hw) ? l.hw : []).filter((h) => h && h.itemId).slice(0, 12).map((h) => ({ itemId: String(h.itemId), secs: (h.secs || []).map(String).slice(0, 6), why: String(h.why || '').slice(0, 300) })),
      hwNotes: (Array.isArray(l.hwNotes) ? l.hwNotes : []).filter((x) => x && x.title).slice(0, 6).map((x) => ({ title: String(x.title).slice(0, 200), points: (Array.isArray(x.points) ? x.points : []).filter((q) => q && q.t).slice(0, 8).map((q) => ({ t: String(q.t).slice(0, 240), d: (Array.isArray(q.d) ? q.d : []).map(String).slice(0, 2) })) })) }))
    .sort((a, b) => b.date.localeCompare(a.date));
  rn.notes = res.notes || [];
  rn.recording = nb.recording && nb.recording.classId && Date.now() - new Date(nb.recording.at || 0) < 3 * 60000 ? nb.recording : null;
  rn.status = 'ok'; rn.error = '';
  rn.checked = now.toISOString();
  rn.seen ??= {};

  const log = [];
  if (state.settings.rnTasks !== false) {
    const links = linkMap(state);
    const taskCut = ymd(addDays(now, -TASK_DAYS));
    for (const lec of rn.lectures) {
      const courseId = links[lec.classId];
      if (!courseId || lec.date < taskCut || lec.date < sem.start) continue;
      // Claude is still dating this lecture's to-dos (it does once the lecture is over); without Claude, read them the next day.
      if (lec.tasksPending && lec.date >= ymd(now)) continue;
      const c = state.courses.find((x) => x.id === courseId);
      for (const t of lectureTasks(lec)) {
        const key = `rn:${lec.id}:${t.key}`;
        if (rn.seen[key]) continue;
        rn.seen[key] = now.toISOString();
        if (t.due && new Date(t.due) < addDays(now, -1)) continue;   // already past
        const cand = { title: t.title, due: t.due, type: t.type };
        const pool = [...state.items, ...state.inbox].filter((i) => i.courseId === courseId);
        const dup = pool.find((i) => sameItem(i, cand));
        if (dup) { if (!dup.due && t.due && dup.id && state.items.includes(dup)) { dup.due = t.due; log.push(`${c.code}: ${dup.title} is due ${new Date(t.due).toLocaleDateString()} (said in class)`); } continue; }
        state.inbox.push({ id: uid(), key, courseId, type: t.type, title: t.title, due: t.due, done: false, details: t.quote ? `Said in class on ${lec.date}: “${t.quote}”` : `From your notes on ${lec.date}.`, steps: [], url: '', isNew: true, from: 'lecture', lectureId: lec.id });
        log.push(`${c.code}: “${t.title}” from your ${lec.date} notes, to review`);
      }
    }
    // Forget old keys.
    const old = addDays(now, -60);
    for (const [k, v] of Object.entries(rn.seen)) if (new Date(v) < old) delete rn.seen[k];
  }
  return log;
}

/** Classes that met (and ended) since `from`, in courses you take notes for, with no lecture recorded that day. */
export function missedClasses(state, from, to = new Date()) {
  const sem = state.semesters.find((s) => s.id === state.currentSemester);
  const links = linkMap(state);
  const linked = new Set(Object.values(links).filter(Boolean));
  if (!linked.size) return [];
  const have = new Set((state.rn?.lectures || []).map((l) => `${links[l.classId]}|${l.date}`));
  const first = {};
  for (const l of state.rn?.lectures || []) { const c = links[l.classId]; if (c && (!first[c] || l.date < first[c])) first[c] = l.date; }
  const rec = state.rn?.recording;
  return eventsBetween(state, sem, startOfDay(from), addDays(startOfDay(to), 1), { gym: false, due: false, todos: false })
    .filter((e) => e.kind === 'class' && linked.has(e.courseId) && e.end <= to && e.start >= from && first[e.courseId] && ymd(e.start) >= first[e.courseId]
      && !have.has(`${e.courseId}|${ymd(e.start)}`) && !(rec && links[rec.classId] === e.courseId))
    .filter((e) => !(state.rn?.skipped || {})[`${e.courseId}|${ymd(e.start)}`]);
}

// ---------- one round: publish, then take in

let busy = null;
export function exchange(opts) { if (!busy) busy = doExchange(opts).finally(() => { busy = null; }); return busy; }

async function doExchange({ force = false } = {}) {
  let state = await load();
  const snap = snapshot(state);
  const body = JSON.stringify(snap);
  const prev = (await chrome.storage.local.get('rnPublished')).rnPublished;
  if (force || prev !== body || !state.rn?.status || state.rn.status !== 'ok') {
    const r = await call({ op: 'putPlanner', data: snap });
    if (!r.ok) return markDown(r);
    await chrome.storage.local.set({ rnPublished: body });
  }
  const res = await call({ op: 'get', want: ['notebook', 'notes'] });
  if (!res.ok) return markDown(res);
  state = await load();
  const before = JSON.stringify([state.rn, state.inbox, state.items]);
  const log = applyNotebook(state, res);
  if (log.length) state.sync.log = [...log.map((t) => ({ t, at: new Date().toISOString() })), ...(state.sync.log || [])].slice(0, 40);
  const after = JSON.stringify([state.rn, state.inbox, state.items]);
  // `checked` alone changing isn't worth a save every two minutes.
  const strip = (j) => j.replace(/"checked":"[^"]*"/, '');
  if (strip(before) !== strip(after)) await save(state);
  // The links depend on the notebook's classes, so they can change now: publish again if so.
  const again = JSON.stringify(snapshot(state));
  if (again !== body) { const r = await call({ op: 'putPlanner', data: JSON.parse(again) }); if (r.ok) await chrome.storage.local.set({ rnPublished: again }); }
  return { ok: true, log };
}

async function markDown(r) {
  const state = await load();
  state.rn ??= {};
  const status = r.noHost ? 'nohost' : 'error';
  if (state.rn.status !== status || state.rn.error !== r.error) { state.rn.status = status; state.rn.error = r.error || ''; state.rn.checked = new Date().toISOString(); await save(state); }
  return { ok: false, error: r.error };
}

/** A planner reminder or button asked to take notes in a class: open RecordNotes with that class picked. */
export function launchFor(c) { return call({ op: 'launch', courseId: c.id, code: c.code, title: c.title }); }
/** Open RecordNotes at one lecture (and section), e.g. from an assignment the notes help with. */
export function openNotes(c, lec, section = '') { return call({ op: 'launch', courseId: c.id, code: c.code, title: c.title, lectureId: lec.id, date: lec.date, section }); }
export function openFile(path) { return call({ op: 'open', path }); }
export function revealFile(path) { return call({ op: 'reveal', path }); }
export { parseYmd };
