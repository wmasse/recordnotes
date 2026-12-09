// End-of-semester summary. When you start a new semester, everything the planner knows about the old one is
// written down per class (assignments, grades, exams, lectures and what was said will be on the exam, notes PDFs,
// guides), and then Claude (on your subscription, through Claude Code) writes a detailed summary of each class and of the semester.
// The record is taken before the switch: RecordNotes lectures are only linked to the current semester's courses.
import { guessCourse } from './bridge.js';
import { getArchive, putArchive, getGuide } from './library.js';
import { ask, claudeReady } from './ai.js';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const clip = (s, n) => { s = String(s || '').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const norm = (s) => String(s || '').toLowerCase().replace(/homework|problem set|pset/g, 'hw').replace(/[^a-z0-9]+/g, ' ').trim();

/** Notebook class id → course id, for any semester's courses (manual links first, then name matching). */
function classLinks(state, semId) {
  const courses = state.courses.filter((c) => c.semester === semId);
  const manual = state.settings.rnLinks || {};
  const out = {};
  for (const k of state.rn?.classes || []) {
    if (k.id in manual && courses.some((c) => c.id === manual[k.id])) { out[k.id] = manual[k.id]; continue; }
    const g = guessCourse(k.name, courses);
    if (g) out[k.id] = g.id;
  }
  return out;
}

function gradeFor(c, it) {
  const n = norm(it.title);
  const g = (c.grades || []).find((x) => { const m = norm(x.name); return m === n || (m.length > 3 && (m.includes(n) || n.includes(m))); });
  return g ? g.score : null;
}

/** Everything about one semester, per class, as plain data. */
export async function snapshot(state, semId) {
  const sem = state.semesters.find((s) => s.id === semId);
  const links = classLinks(state, semId);
  const lastDay = sem.end;
  const courses = [];
  for (const c of state.courses.filter((x) => x.semester === semId)) {
    const classIds = Object.keys(links).filter((k) => links[k] === c.id);
    const classNames = new Set(classIds.map((id) => (state.rn.classes.find((k) => k.id === id)?.name || '').toLowerCase()));
    const lectures = (state.rn?.lectures || []).filter((l) => classIds.includes(l.classId) && l.date >= sem.start && l.date <= lastDay)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((l) => ({ date: l.date, title: l.title || '', tldr: l.tldr || '', sections: l.sections || [], exam: l.exam || [], minutes: l.minutes || 0 }));
    const items = [];
    for (const it of state.items.filter((i) => i.courseId === c.id).sort((a, b) => (a.due || '9').localeCompare(b.due || '9'))) {
      const g = await getGuide(it.id);
      const gSteps = (g?.data?.zones || []).flatMap((z) => z.steps || []);
      items.push({
        id: it.id, title: it.title, type: it.type || 'assignment', due: it.due || '', done: !!it.done, submitted: it.doneBy === 'moodle',
        weight: it.weight || 0, grade: gradeFor(c, it), details: clip(it.details, 500), brief: clip(it.brief, 1200),
        steps: (it.steps || []).map((s) => s.text).filter(Boolean).slice(0, 12), url: it.url || '',
        guide: g?.data ? { summary: clip(g.data.summary, 900), steps: gSteps.length, done: gSteps.filter((s) => g.done?.[s.id]).length } : null
      });
    }
    const posted = (c.grades || []).filter((g) => g.score !== '' && g.score != null && !isNaN(Number(g.score)));
    courses.push({
      id: c.id, code: c.code, title: c.title, prof: c.prof || '', color: c.color, url: c.url || '', aiPolicy: c.aiPolicy || '', late: c.late || '',
      meetings: (c.meetings || []).map((m) => `${(m.days || []).map((d) => DAYS[d]).join('/')} ${m.start}–${m.end}${m.room ? ' · ' + m.room : ''}`),
      grades: (c.grades || []).map((g) => ({ name: g.name, score: g.score, note: g.note || '' })),
      average: posted.length ? Math.round(posted.reduce((a, g) => a + Number(g.score), 0) / posted.length * 10) / 10 : null,
      weights: (c.weights || []).map((w) => ({ name: w.name, pct: w.pct, done: !!w.done })),
      items,
      lectures,
      examSaid: [...new Set(lectures.flatMap((l) => l.exam))],
      notesPdfs: (state.rn?.notes || []).filter((p) => classNames.has(String(p.folder).toLowerCase()) && (!p.date || (p.date >= sem.start && p.date <= lastDay)))
        .map((p) => ({ file: p.file, date: p.date || '', kind: p.kind || 'notes', path: p.path })),
      todos: (state.todos || []).filter((t) => t.courseId === c.id).map((t) => ({ text: t.text, due: t.due || '', done: !!t.done })),
      ai: null
    });
  }
  const all = courses.flatMap((c) => c.items);
  return {
    semId, name: sem.name, start: sem.start, classesEnd: sem.classesEnd || sem.end, end: sem.end, breaks: sem.breaks || [],
    made: new Date().toISOString(), status: 'snapshot', error: '',
    stats: {
      courses: courses.length, items: all.length, done: all.filter((i) => i.done).length,
      exams: all.filter((i) => ['exam', 'quiz'].includes(i.type)).length,
      lectures: courses.reduce((a, c) => a + c.lectures.length, 0),
      lectureMinutes: courses.reduce((a, c) => a + c.lectures.reduce((b, l) => b + l.minutes, 0), 0),
      guides: all.filter((i) => i.guide).length
    },
    courses, ai: null
  };
}

// ---------- Claude's write-up

const COURSE_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['overview', 'topics', 'exams', 'work', 'performance', 'keepForLater', 'openEnds'],
  properties: {
    overview: { type: 'string', description: '2 to 4 paragraphs: what the class was about, how it was run, and how the semester went in it.' },
    topics: { type: 'array', description: 'What was taught, in the order it was taught.', items: {
      type: 'object', additionalProperties: false, required: ['name', 'when', 'summary', 'keyIdeas'],
      properties: { name: { type: 'string' }, when: { type: 'string', description: 'Dates or weeks, e.g. "Sep 4 – Sep 18"' }, summary: { type: 'string' }, keyIdeas: { type: 'array', items: { type: 'string' } } } } },
    exams: { type: 'array', description: 'Each exam or quiz: when, what it covered (including what the professor said would be on it), and the grade if known.', items: {
      type: 'object', additionalProperties: false, required: ['name', 'date', 'covered', 'result'],
      properties: { name: { type: 'string' }, date: { type: 'string' }, covered: { type: 'array', items: { type: 'string' } }, result: { type: 'string', description: 'The grade, or "not posted"' } } } },
    work: { type: 'object', additionalProperties: false, required: ['summary', 'highlights'], properties: {
      summary: { type: 'string', description: 'The assignments as a whole: kinds, how many, how they built on each other, workload rhythm.' },
      highlights: { type: 'array', items: { type: 'string' }, description: 'One line per notable assignment: what it asked and what it taught.' } } },
    performance: { type: 'object', additionalProperties: false, required: ['summary', 'strengths', 'weakSpots'], properties: {
      summary: { type: 'string', description: 'Grades and completion, only from the data. Say plainly when grades were not posted.' },
      strengths: { type: 'array', items: { type: 'string' } }, weakSpots: { type: 'array', items: { type: 'string' } } } },
    keepForLater: { type: 'array', items: { type: 'string' }, description: 'Concepts, skills and facts worth remembering for later classes, each with why.' },
    openEnds: { type: 'array', items: { type: 'string' }, description: 'Anything unfinished, ungraded or worth following up on. Empty if none.' }
  }
};
const SEM_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['headline', 'overview', 'acrossClasses', 'nextTime'],
  properties: {
    headline: { type: 'string', description: 'One sentence.' },
    overview: { type: 'string', description: '2 to 3 paragraphs about the semester as a whole.' },
    acrossClasses: { type: 'array', items: { type: 'string' }, description: 'Patterns across classes: busiest stretches, connections between subjects, habits.' },
    nextTime: { type: 'array', items: { type: 'string' }, description: 'Concrete suggestions for next semester, drawn from what happened in this one.' }
  }
};
const SYSTEM = 'You write a student\'s end-of-semester record: a detailed, lasting summary they can come back to years later. Write to the student ("you"), in plain, specific language. Use only the facts in the data you are given: never invent grades, dates, topics or results. When something is missing (no grades posted, no lecture notes), say so briefly instead of guessing. Prefer concrete names of topics, assignments and dates over generalities.';

function courseText(sem, c) {
  const lines = [`SEMESTER: ${sem.name} (${sem.start} to ${sem.end})`, `CLASS: ${c.code} ${c.title}${c.prof ? ' · ' + c.prof : ''}`, `Meetings: ${c.meetings.join('; ') || 'not recorded'}`];
  if (c.weights.length) lines.push(`Grade breakdown: ${c.weights.map((w) => `${w.name} ${w.pct}%`).join(', ')}`);
  lines.push(c.grades.length ? `Posted grades: ${c.grades.map((g) => `${g.name}: ${g.score}${g.note ? ' (' + g.note + ')' : ''}`).join('; ')}${c.average != null ? ` · unweighted average ${c.average}%` : ''}` : 'Posted grades: none');
  lines.push('', `ASSIGNMENTS, EXAMS AND OTHER WORK (${c.items.length}):`);
  for (const i of c.items) {
    lines.push(`- [${i.type}] ${i.title} · due ${i.due ? i.due.slice(0, 10) : 'no date'} · ${i.done ? (i.submitted ? 'submitted' : 'done') : 'not marked done'}${i.weight ? ` · ${i.weight}% of grade` : ''}${i.grade != null ? ` · grade ${i.grade}` : ''}`);
    if (i.details) lines.push(`  details: ${i.details}`);
    if (i.brief) lines.push(`  as posted: ${i.brief}`);
    if (i.steps.length) lines.push(`  steps: ${i.steps.join(' | ')}`);
    if (i.guide) lines.push(`  study guide made (${i.guide.done}/${i.guide.steps} steps done): ${i.guide.summary}`);
  }
  lines.push('', `LECTURES RECORDED IN RECORDNOTES (${c.lectures.length}):`);
  for (const l of c.lectures) {
    lines.push(`- ${l.date} · ${l.title || 'Lecture'}${l.minutes ? ` · ${l.minutes} min` : ''}`);
    if (l.tldr) lines.push(`  summary: ${l.tldr}`);
    if (l.sections.length) lines.push(`  sections: ${l.sections.join(' | ')}`);
    if (l.exam.length) lines.push(`  said will be on the exam: ${l.exam.join(' | ')}`);
  }
  if (!c.lectures.length) lines.push('(none — no lecture notes for this class)');
  if (c.notesPdfs.length) lines.push('', `Notes PDFs saved: ${c.notesPdfs.length}`);
  if (c.todos.length) lines.push('', `Your own to-dos for this class: ${c.todos.map((t) => `${t.text}${t.done ? ' (done)' : ''}`).join('; ')}`);
  return lines.join('\n');
}

let running = null;
/** Write (or finish writing) the summary for a semester. Safe to call again after an interruption: done classes are kept. */
export function writeSummary(semId, onProgress = () => {}) {
  if (running && running.semId === semId) return running.p;
  const p = (async () => {
    let a = await getArchive(semId);
    if (!a) throw new Error('No record of this semester yet.');
    if (!claudeReady()) { a.status = 'nokey'; await putArchive(a); return a; }
    a.status = 'writing'; a.error = ''; await putArchive(a);
    const todo = a.courses.filter((c) => !c.ai);
    let n = a.courses.length - todo.length;
    onProgress(n, a.courses.length + 1);
    const queue = [...todo];
    let saving = Promise.resolve();
    const saveNow = () => (saving = saving.then(() => putArchive(a)));   // one record in memory, saved in order
    const worker = async () => {
      for (let c = queue.shift(); c; c = queue.shift()) {
        c.ai = await ask({ system: SYSTEM, content: courseText(a, c) + '\n\nWrite the record for this class.', schema: COURSE_SCHEMA, effort: 'medium', maxTokens: 32000 });
        await saveNow();
        onProgress(++n, a.courses.length + 1);
      }
    };
    try {
      await Promise.all([worker(), worker(), worker()]);
      await saving;
      const digest = a.courses.map((c) => `${c.code} ${c.title}: ${c.ai.overview}\nPerformance: ${c.ai.performance.summary}\nAssignments: ${c.items.length}, lectures recorded: ${c.lectures.length}`).join('\n\n');
      const busy = a.courses.flatMap((c) => c.items.filter((i) => i.due).map((i) => `${i.due.slice(0, 10)} ${c.code} ${i.type} ${i.title}`)).sort().join('\n');
      a.ai = await ask({ system: SYSTEM, content: `SEMESTER: ${a.name} (${a.start} to ${a.end})\n\nEACH CLASS:\n${digest}\n\nEVERY DUE DATE, IN ORDER:\n${busy}\n\nWrite the record for the semester as a whole.`, schema: SEM_SCHEMA, effort: 'medium', maxTokens: 16000 });
      a.status = 'done';
      await putArchive(a);
      onProgress(a.courses.length + 1, a.courses.length + 1);
      return a;
    } catch (e) {
      await saving.catch(() => {});
      a.status = 'error'; a.error = String(e.message || e);
      await putArchive(a);
      throw e;
    }
  })().finally(() => { running = null; });
  running = { semId, p };
  return p;
}

/** Record a semester (keeps any summary Claude already wrote for a class that's still there). */
export async function recordSemester(state, semId) {
  const snap = await snapshot(state, semId);
  const old = await getArchive(semId);
  if (old) for (const c of snap.courses) {
    const prev = old.courses.find((x) => x.id === c.id);
    // Keep the earlier record of lectures if RecordNotes no longer has them (it keeps about five months).
    if (prev) { if (!c.lectures.length && prev.lectures.length) { c.lectures = prev.lectures; c.examSaid = prev.examSaid; } c.ai = null; }
  }
  await putArchive(snap);
  return snap;
}
