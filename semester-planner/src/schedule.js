// Date helpers and the generated calendar: classes, gym sessions, deadlines and to-dos.

export const DAY = 86400000;
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function parseYmd(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
export function atTime(date, hhmm) { const [h, m] = hhmm.split(':').map(Number); const d = new Date(date); d.setHours(h, m, 0, 0); return d; }
export function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
export function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
export function startOfWeek(d, weekStart = 0) { const x = startOfDay(d); const diff = (x.getDay() - weekStart + 7) % 7; return addDays(x, -diff); }
export function minutes(hhmm) { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; }

export function fmtTime(d) {
  let h = d.getHours(); const m = d.getMinutes(); const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12; return m ? `${h}:${pad(m)} ${ap}` : `${h} ${ap}`;
}
export function fmtHHMM(hhmm) { return fmtTime(atTime(new Date(2000, 0, 1), hhmm)); }
export function fmtDate(d, opts = {}) {
  const s = `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
  return opts.year ? `${s}, ${d.getFullYear()}` : s;
}
export function fmtDue(iso) {
  if (!iso) return 'No date yet';
  const d = new Date(iso);
  const t = (d.getHours() === 23 && d.getMinutes() === 59) ? 'end of day' : fmtTime(d);
  return `${fmtDate(d)} · ${t}`;
}
export function relDue(iso, now = new Date()) {
  if (!iso) return { text: 'TBD', tone: 'muted' };
  const ms = new Date(iso) - now;
  if (ms < 0) {
    const days = Math.floor(-ms / DAY);
    return { text: days >= 1 ? `${days} day${days > 1 ? 's' : ''} overdue` : 'Overdue', tone: 'bad' };
  }
  const h = ms / 3600000;
  if (h < 1) return { text: `in ${Math.max(1, Math.round(ms / 60000))} min`, tone: 'bad' };
  if (h < 24) return { text: `in ${Math.round(h)} h`, tone: 'warn' };
  const days = Math.round(h / 24);
  return { text: `in ${days} day${days > 1 ? 's' : ''}`, tone: days <= 3 ? 'warn' : 'ok' };
}

export function inBreak(sem, date) {
  const k = ymd(date);
  return (sem.breaks || []).find((b) => k >= b.start && k <= b.end) || null;
}
export function classDay(sem, date) {
  const k = ymd(date);
  return k >= sem.start && k <= (sem.classesEnd || sem.end) && !inBreak(sem, date);
}

// Every calendar event between two dates (inclusive of from, exclusive of to).
export function eventsBetween(state, sem, from, to, opts = {}) {
  const out = [];
  const courses = state.courses.filter((c) => c.semester === sem.id);
  const byId = Object.fromEntries(courses.map((c) => [c.id, c]));
  for (let d = startOfDay(from); d < to; d = addDays(d, 1)) {
    const dow = d.getDay();
    if (opts.classes !== false && classDay(sem, d)) {
      for (const c of courses) for (const m of c.meetings || []) {
        if (m.days.includes(dow)) out.push({ kind: 'class', start: atTime(d, m.start), end: atTime(d, m.end), title: c.code, sub: m.room || '', color: c.color, courseId: c.id });
      }
    }
    if (opts.gym !== false && ymd(d) >= sem.start && ymd(d) <= sem.end) {
      for (const g of state.gym.plan) {
        if (g.day === dow) { const s = atTime(d, g.time); out.push({ kind: 'gym', start: s, end: new Date(+s + g.duration * 60000), title: `Gym · ${g.workout}`, sub: '', color: 'var(--gym)', planId: g.id }); }
      }
    }
  }
  if (opts.due !== false) {
    for (const it of state.items) {
      if (!it.due || !byId[it.courseId]) continue;
      const d = new Date(it.due);
      if (d >= from && d < to) out.push({ kind: 'due', start: d, end: d, title: it.title, sub: byId[it.courseId].code, color: byId[it.courseId].color, itemId: it.id, done: it.done });
    }
  }
  if (opts.todos !== false) {
    for (const t of state.todos) {
      if (!t.due) continue;
      const d = parseYmd(t.due);
      if (d >= startOfDay(from) && d < to) out.push({ kind: 'todo', start: d, end: d, allDay: true, title: t.text, color: 'var(--muted)', todoId: t.id, done: t.done });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

export function weekOfSemester(sem, now = new Date()) {
  const s = startOfWeek(parseYmd(sem.start), 1);
  const e = parseYmd(sem.classesEnd || sem.end);
  const total = Math.ceil((e - s + DAY) / (7 * DAY));
  const n = Math.floor((startOfDay(now) - s) / (7 * DAY)) + 1;
  return { n: Math.min(Math.max(n, 1), total), total };
}
