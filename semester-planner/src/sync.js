// Sync: Moodle (through the browser's own sign-in), course websites, Google sign-up sheets, WesMaps class times.
// Network work happens first; the result is applied to a freshly loaded state so edits made meanwhile are kept.
import { load, save, uid } from './store.js';
import { parseYmd } from './schedule.js';

const PALETTE = ['#2B59C3', '#0E8A7B', '#6A4FE0', '#C42D45', '#C2700F', '#1F7A3A', '#9A3B8F', '#4B5875'];
const DAY = 86400000;

export const courseCode = (s) => { const m = String(s || '').match(/([A-Z]{2,5})\s?-?(\d{3}[A-Z]?)/); return m ? `${m[1]} ${m[2]}` : ''; };
const sectionOf = (s) => (String(s || '').match(/\d{3}[A-Z]?-(\d{2})/) || [])[1] || '';
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function htmlToText(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d|section|article|table)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&rsquo;/g, '\u2019').replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ').replace(/\s*\|\s*(\|\s*)*$/gm, '').replace(/\n\s*\n+/g, '\n').trim();
}
function hash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }

// ---------- Moodle ----------
export async function fetchMoodle(base, semEndIso) {
  const r = await fetch(base + '/my/', { credentials: 'include', redirect: 'follow' });
  const html = await r.text();
  const sesskey = (html.match(/"sesskey":"([^"]+)"/) || [])[1];
  if (!sesskey || /\/login\//.test(r.url)) return { signin: true };

  const call = async (methodname, args) => {
    const res = await fetch(`${base}/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=${methodname}`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([{ index: 0, methodname, args }])
    });
    const j = await res.json();
    if (!Array.isArray(j) || j[0].error) throw new Error((j[0] && j[0].exception && j[0].exception.message) || 'Moodle refused the request');
    return j[0].data;
  };

  const cdata = await call('core_course_get_enrolled_courses_by_timeline_classification', { classification: 'inprogress', limit: 0, offset: 0, sort: 'fullname' });
  const courses = (cdata.courses || []).map((c) => ({ id: c.id, fullname: c.fullname, shortname: c.shortname, url: c.viewurl }));

  const now = Math.floor(Date.now() / 1000);
  const from = now - 21 * 86400;
  const to = Math.floor(new Date(semEndIso).getTime() / 1000) + 14 * 86400;
  const events = [];
  let after = 0;
  for (let page = 0; page < 6; page++) {
    const args = { timesortfrom: from, timesortto: to, limitnum: 50, limittononsuspendedevents: true };
    if (after) args.aftereventid = after;
    const d = await call('core_calendar_get_action_events_by_timesort', args);
    const evs = d.events || [];
    events.push(...evs);
    if (evs.length < 50) break;
    after = evs[evs.length - 1].id;
  }

  // Grades and submission status come from each course's assignment list (the grade web service is often switched off).
  const grades = {};
  const submitted = {};
  for (const c of courses) {
    try {
      const h = await (await fetch(`${base}/mod/assign/index.php?id=${c.id}`, { credentials: 'include' })).text();
      const rows = [...h.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((x) => x[1].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()));
      const head = rows.find((r) => r.some((x) => /^grade$/i.test(x)));
      if (!head) continue;
      const iName = head.findIndex((x) => /assignment/i.test(x)), iSub = head.findIndex((x) => /submission/i.test(x)), iGrade = head.findIndex((x) => /^grade$/i.test(x));
      grades[c.id] = []; submitted[c.id] = [];
      for (const r of rows.slice(rows.indexOf(head) + 1)) {
        const name = r[iName]; if (!name) continue;
        const g = r[iGrade] || '';
        const pm = g.match(/([\d.]+)\s*%/) || g.match(/([\d.]+)\s*\/\s*([\d.]+)/);
        if (pm) grades[c.id].push({ name, score: pm[2] ? Math.round((pm[1] / pm[2]) * 1000) / 10 : Number(pm[1]) });
        if (pm || /submitted/i.test(r[iSub] || '')) submitted[c.id].push(name);
      }
    } catch { /* keep existing grades */ }
  }
  return { courses, events, grades, submitted, from: from * 1000 };
}

const TYPE = { assign: 'assignment', quiz: 'quiz', forum: 'post', choice: 'signup', lesson: 'reading', workshop: 'assignment', scheduler: 'signup' };

export function applyMoodle(state, data, log) {
  const mc_of = (ev) => ev.course && ev.course.id;
  const sem = state.semesters.find((s) => s.id === state.currentSemester);
  const mine = state.courses.filter((c) => c.semester === sem.id);
  const moodleToLocal = {};
  for (const mc of data.courses) {
    const code = courseCode(mc.shortname) || courseCode(mc.fullname);
    let local = mine.find((c) => c.moodleId === mc.id) || (code && mine.find((c) => c.code === code));
    if (!local) {
      local = { id: uid(), semester: sem.id, code: code || mc.shortname, section: sectionOf(mc.shortname), title: mc.fullname.replace(/^[A-Z]{2,5}\d{3}\S*\s*-\s*/, ''),
        prof: '', color: PALETTE[mine.length % PALETTE.length], source: 'moodle', url: '', meetings: [], weights: [], grades: [], sheets: [], aiPolicy: '' };
      state.courses.push(local); mine.push(local);
      log.push(`New course found on Moodle: ${local.code}`);
    }
    local.moodleId = mc.id;
    if (!local.section) local.section = sectionOf(mc.shortname);
    moodleToLocal[mc.id] = local;
    if (data.grades[mc.id] && data.grades[mc.id].length) {
      const g = data.grades[mc.id];
      for (const x of g) {
        const ex = local.grades.find((y) => norm(y.name) === norm(x.name) || (norm(y.name).length > 3 && norm(x.name).startsWith(norm(y.name))));
        if (ex) ex.score = x.score; else { local.grades.push(x); log.push(`New grade in ${local.code}: ${x.name} ${x.score}`); }
      }
    }
  }

  const seen = new Set();
  for (const ev of data.events) {
    const course = moodleToLocal[ev.course && ev.course.id];
    if (!course) continue;
    const key = `m:${ev.modulename}:${ev.instance}`;
    seen.add(key);
    let due = new Date(ev.timesort * 1000);
    let flag = '';
    if (state.settings.flagSuspicious) {
      const semEnd = parseYmd(sem.end);
      if (due - semEnd > 60 * DAY) {
        const fixed = new Date(due); fixed.setFullYear(semEnd.getFullYear());
        if (Math.abs(fixed - semEnd) < 60 * DAY) { flag = `Moodle says ${due.getFullYear()}, which looks like a typo, so this uses ${fixed.getFullYear()}.`; due = fixed; }
      }
    }
    const title = ev.activityname || ev.name.replace(/ is due$/, '');
    const handedIn = ((data.submitted || {})[mc_of(ev)] || []).some((n) => norm(n) === norm(title))
      || (course.grades || []).some((g) => norm(g.name).length > 3 && (norm(title).includes(norm(g.name)) || norm(g.name).includes(norm(title))));
    if (handedIn) { seen.delete(key); const ex = state.items.find((i) => i.key === key); if (ex && !ex.done) { ex.done = true; ex.doneBy = 'moodle'; } continue; }
    let it = state.items.find((i) => i.key === key)
      || state.items.find((i) => !i.key && i.courseId === course.id && (norm(i.title) === norm(title) || (i.due && Math.abs(new Date(i.due) - due) < 60000)));
    if (!it) {
      it = { id: uid(), courseId: course.id, type: TYPE[ev.modulename] || 'assignment', title, due: due.toISOString(), done: false, steps: [], details: '', isNew: true };
      state.items.push(it);
      log.push(`New in ${course.code}: ${title}`);
    } else if (it.due && Math.abs(new Date(it.due) - due) > 60000 && it.key) {
      log.push(`Due date changed in ${course.code}: ${it.title}`);
      it.due = due.toISOString();
    }
    it.key = key;
    it.url = ev.url || it.url;
    if (flag) it.flag = flag;
    if (it.doneBy === 'moodle') { it.done = false; delete it.doneBy; }
  }
  // Moodle drops an item from its to-do feed once it is submitted.
  for (const it of state.items) {
    if (!it.key || !it.key.startsWith('m:') || it.done || seen.has(it.key)) continue;
    if (it.due && new Date(it.due).getTime() >= data.from) { it.done = true; it.doneBy = 'moodle'; log.push(`Marked done (submitted on Moodle): ${it.title}`); }
  }
}

// ---------- Course websites ----------
const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const KW = /\b(due|hw\s?\d+|homework|assignment|exam|midterm|final|quiz|project|paper|lab|problem set|pset|presentation|proposal)\b/i;

export function heuristicItems(text, sem, now = new Date()) {
  const out = [];
  const year = parseYmd(sem.start).getFullYear();
  const M = '(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
  const dateRe = new RegExp(`\\b${M}\\s+(\\d{1,2})\\b|\\b(\\d{1,2})\\s+${M}\\b|\\b(\\d{1,2})\\/(\\d{1,2})\\b`, 'gi');
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.length < 6 || line.length > 260) continue;
    const timeMatches = [...line.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s?(am|pm)\b/gi)];
    if (!KW.test(line) && !timeMatches.length) continue;
    const dates = [...line.matchAll(dateRe)];
    if (!dates.length) continue;
    const m = dates[dates.length - 1]; // the due date is usually the last date in a row
    let d;
    if (m[1]) d = new Date(year, MON[m[1].slice(0, 3).toLowerCase()], Number(m[2]));
    else if (m[3]) d = new Date(year, MON[m[4].slice(0, 3).toLowerCase()], Number(m[3]));
    else d = new Date(year, Number(m[5]) - 1, Number(m[6]));
    if (isNaN(d)) continue;
    if (d < addDaysLocal(parseYmd(sem.start), -30)) d.setFullYear(year + 1);
    const t = timeMatches[timeMatches.length - 1];
    if (t) { let h = Number(t[1]) % 12; if (/pm/i.test(t[3])) h += 12; d.setHours(h, Number(t[2] || 0)); } else d.setHours(23, 59);
    if (d < now) continue;
    const title = line.split('|')[0].trim().slice(0, 110) || line.slice(0, 110);
    out.push({ title, due: d.toISOString(), type: /exam|midterm|final|quiz/i.test(line) ? 'exam' : 'assignment', steps: [], details: line.replace(/\s*\|\s*/g, ' · ') });
  }
  return out;
}
const addDaysLocal = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

export async function aiExtract(apiKey, { course, text, today, sem }) {
  const schema = {
    type: 'object', additionalProperties: false, required: ['items'],
    properties: { items: { type: 'array', items: {
      type: 'object', additionalProperties: false,
      required: ['title', 'due', 'type', 'details', 'steps', 'weight_percent'],
      properties: {
        title: { type: 'string' },
        due: { type: 'string', description: 'ISO 8601 with America/New_York offset, or empty string if no date is given' },
        type: { type: 'string', enum: ['assignment', 'reading', 'quiz', 'exam', 'project', 'paper', 'post', 'signup'] },
        details: { type: 'string' },
        steps: { type: 'array', items: { type: 'string' } },
        weight_percent: { type: 'number', description: '0 if the page does not say' }
      } } } }
  };
  const body = {
    model: 'claude-opus-5-5',
    max_tokens: 16000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema } },
    fallbacks: 'default',
    system: 'You read a college course web page and list the work a student still has to do: assignments, readings, quizzes, exams, projects, papers, posts and sign-ups. Only include items due on or after today, or with no date yet. Use the dates and times the page gives, in America/New_York time. For steps, list what the page says must be done or handed in (for example "answer questions 1-6", "submit a PDF on Gradescope"). Never answer or solve the work itself.',
    messages: [{ role: 'user', content: `Course: ${course.code} ${course.title}\nSemester: ${sem.name} (${sem.start} to ${sem.end})\nToday: ${today}\n\nPage text:\n${text}` }]
  };
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01',
      'anthropic-beta': 'server-side-fallback-2026-07-01', 'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify(body)
  });
  const j = await r.json();
  if (!r.ok) throw new Error((j.error && j.error.message) || `Claude API error ${r.status}`);
  if (j.stop_reason === 'refusal') throw new Error('Claude declined to read this page.');
  const block = (j.content || []).find((b) => b.type === 'text');
  if (!block) throw new Error('Claude returned no text.');
  return JSON.parse(block.text).items;
}

export async function testApiKey(apiKey) {
  const r = await fetch('https://api.anthropic.com/v1/models?limit=1', {
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }
  });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error((j.error && j.error.message) || `Error ${r.status}`); }
  return true;
}

async function fetchSites(state) {
  const sem = state.semesters.find((s) => s.id === state.currentSemester);
  const out = [];
  for (const c of state.courses.filter((x) => x.semester === sem.id && x.url)) {
    try {
      const r = await fetch(c.url, { credentials: 'include' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const text = htmlToText(await r.text());
      const h = hash(text);
      if (h === c.siteHash) { out.push({ courseId: c.id, unchanged: true }); continue; }
      let items = null, via = 'scan';
      if (state.settings.apiKey) {
        items = await aiExtract(state.settings.apiKey, { course: c, text, today: new Date().toISOString().slice(0, 10), sem });
        via = 'claude';
      } else items = heuristicItems(text, sem);
      out.push({ courseId: c.id, hash: h, items, via });
    } catch (e) { out.push({ courseId: c.id, error: String(e.message || e) }); }
  }
  return out;
}

function applySites(state, results, log) {
  for (const r of results) {
    const c = state.courses.find((x) => x.id === r.courseId);
    if (!c) continue;
    if (r.error) { log.push(`${c.code} site: ${r.error}`); continue; }
    if (r.unchanged) continue;
    c.siteHash = r.hash;
    let added = 0;
    for (const x of r.items) {
      const key = `w:${c.id}:${norm(x.title).slice(0, 60)}`;
      const exists = state.items.find((i) => i.courseId === c.id && (i.key === key || norm(i.title) === norm(x.title) || (x.due && i.due && Math.abs(new Date(i.due) - new Date(x.due)) < 60000)))
        || state.inbox.find((i) => i.key === key);
      if (exists) { if (exists.key === key && x.due && exists.due !== x.due && r.via === 'claude') { exists.due = x.due; log.push(`Due date changed in ${c.code}: ${exists.title}`); } continue; }
      const item = { id: uid(), key, courseId: c.id, type: x.type, title: x.title, due: x.due || '', done: false, details: x.details || '', weight: x.weight_percent || undefined,
        steps: (x.steps || []).map((t) => ({ text: t, done: false })), url: c.url, isNew: true };
      if (r.via === 'claude') state.items.push(item); else state.inbox.push(item);
      added++;
    }
    if (added) log.push(r.via === 'claude' ? `${added} new from ${c.code} site` : `${added} possible items from ${c.code} site to review`);
  }
}

// ---------- Google sign-up sheets ----------
function sheetCsvUrl(url) {
  const id = (url.match(/\/spreadsheets\/d\/([^/]+)/) || [])[1];
  const gid = (url.match(/[#&?]gid=(\d+)/) || [])[1];
  return id ? `https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv${gid ? `&gid=${gid}` : ''}` : null;
}
async function fetchSheets(state) {
  const name = (state.profile.sheetName || state.profile.name || '').toLowerCase();
  const out = [];
  if (!name) return out;
  for (const c of state.courses.filter((x) => x.semester === state.currentSemester)) {
    for (const [i, s] of (c.sheets || []).entries()) {
      const u = sheetCsvUrl(s.url);
      if (!u) continue;
      try { const t = await (await fetch(u, { credentials: 'include' })).text(); out.push({ courseId: c.id, i, signedUp: t.toLowerCase().includes(name) }); }
      catch { /* sheet not readable */ }
    }
  }
  return out;
}

// ---------- WesMaps (public catalog) ----------
export function termCode(sem) {
  const y = parseYmd(sem.start).getFullYear() % 100;
  const mo = parseYmd(sem.start).getMonth();
  return sem.term || `1${String(y).padStart(2, '0')}${mo >= 7 ? 9 : mo <= 4 ? 1 : 6}`;
}
export async function wesmapsLookup(code, term) {
  const [subj, num] = code.split(' ');
  const url = `https://owaprod-pub.wesleyan.edu/reg/!wesmaps_page.html?stuid=&facid=NONE&crse_list=${encodeURIComponent(subj)}&term=${term}&offered=Y`;
  const html = await (await fetch(url)).text();
  const text = htmlToText(html).replace(/\s+/g, ' ');
  const sections = [];
  const re = new RegExp(`${subj}${num}\\w*-(\\d{2})\\s`, 'g');
  let m;
  while ((m = re.exec(text))) {
    const rest = text.slice(m.index + m[0].length);
    const next = rest.search(/[A-Z]{3,4}\d{3}\w*-\d{2}\s/);
    const chunk = next > 0 ? rest.slice(0, next) : rest.slice(0, 400);
    const meetings = [];
    const mre = /([.SMTWRFU]{7})\s+(\d\d):(\d\d)(AM|PM)-(\d\d):(\d\d)(AM|PM)/g;
    let mm;
    while ((mm = mre.exec(chunk))) {
      const days = [...mm[1]].map((ch, i) => (ch !== '.' ? i : -1)).filter((i) => i >= 0);
      const to24 = (h, mi, ap) => `${String((Number(h) % 12) + (ap === 'PM' ? 12 : 0)).padStart(2, '0')}:${mi}`;
      meetings.push({ days, start: to24(mm[2], mm[3], mm[4]), end: to24(mm[5], mm[6], mm[7]) });
    }
    const rooms = [...chunk.matchAll(/;\s*([A-Z]{3,6})(\d{1,4}[A-Z]?)\s*;/g)].map((r) => `${r[1]} ${r[2]}`);
    meetings.forEach((x, i) => { x.room = rooms[i] || rooms[0] || ''; });
    // Merge identical times on different days (WesMaps lists "..T...." and "....R.." separately).
    const merged = [];
    for (const x of meetings) {
      const same = merged.find((y) => y.start === x.start && y.end === x.end && y.room === x.room);
      if (same) same.days = [...new Set([...same.days, ...x.days])].sort(); else merged.push({ ...x });
    }
    const title = chunk.split(/\s{2,}|\s[.SMTWRFU]{7}\s/)[0].trim();
    sections.push({ section: m[1], title, meetings: merged });
  }
  return sections;
}

// ---------- Run everything ----------
let running = null;
export function runSync() { if (!running) running = doSync().finally(() => { running = null; }); return running; }

async function doSync() {
  const before = await load();
  const sem = before.semesters.find((s) => s.id === before.currentSemester);
  const log = [];
  let moodle = null, moodleErr = null, sites = [], sheets = [];
  try { moodle = await fetchMoodle(before.settings.moodleBase, sem.end + 'T23:59:00'); } catch (e) { moodleErr = String(e.message || e); }
  if (before.settings.readHandouts) sites = await fetchSites(before);
  if (before.settings.checkSheets) sheets = await fetchSheets(before);

  const state = await load();
  let status = 'ok';
  if (moodle && moodle.signin) { status = 'signin'; log.push('Moodle needs you to sign in.'); }
  else if (moodleErr) { status = 'error'; log.push(`Moodle: ${moodleErr}`); }
  else if (moodle) applyMoodle(state, moodle, log);
  applySites(state, sites, log);
  for (const s of sheets) {
    const c = state.courses.find((x) => x.id === s.courseId);
    const sh = c && c.sheets[s.i];
    if (sh && sh.signedUp !== s.signedUp) { sh.signedUp = s.signedUp; log.push(`${c.code} ${sh.name}: ${s.signedUp ? 'you are on the sheet' : 'you are not on the sheet'}`); }
  }
  state.sync = { last: new Date().toISOString(), status, log: [...log.map((t) => ({ t, at: new Date().toISOString() })), ...(state.sync.log || [])].slice(0, 40) };
  await save(state);
  if (status === 'ok') await syncBriefs(state.settings.moodleBase).catch(() => {});
  return { status, log };
}

// ---------- what each Moodle assignment actually asks (its description), so RecordNotes can match lectures to it

/** The activity's description from a Moodle activity page (assignment, quiz, forum…), as plain text. */
export function moodleIntro(html) {
  const i = html.search(/id="intro"|class="[^"]*\bactivity-description\b/);
  if (i < 0) return '';
  let text = htmlToText(html.slice(html.lastIndexOf('<', i), html.lastIndexOf('<', i) + 30000));
  const cut = text.search(/\b(Submission status|Grading summary|Add submission|Attempts allowed|Grading method|Your progress|Back to top|Jump to\.\.\.)/);
  if (cut >= 0) text = text.slice(0, cut);
  return text.replace(/\n{2,}/g, '\n').trim().slice(0, 2500);
}
const BRIEF_EVERY = 3 * DAY;
async function syncBriefs(base) {
  const want = (await load()).items.filter((i) => i.key && i.key.startsWith('m:') && i.url && i.url.startsWith(base) && !i.done
    && (!i.due || new Date(i.due) > Date.now() - DAY) && (!i.briefAt || Date.now() - new Date(i.briefAt) > BRIEF_EVERY))
    .sort((a, b) => (a.due || '9').localeCompare(b.due || '9')).slice(0, 25);
  if (!want.length) return;
  const got = {};
  for (const it of want) {
    try {
      const r = await fetch(it.url, { credentials: 'include' });
      if (!r.ok || /\/login\//.test(r.url)) continue;
      got[it.id] = moodleIntro(await r.text());
    } catch { /* try again next sync */ }
  }
  if (!Object.keys(got).length) return;
  const state = await load();
  const at = new Date().toISOString();
  for (const it of state.items) if (it.id in got) { if (got[it.id]) it.brief = got[it.id]; it.briefAt = at; }
  await save(state);
}
