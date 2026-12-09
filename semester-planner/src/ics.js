// Builds an .ics file that Google Calendar, Apple Calendar and Outlook can import.
// Classes and gym sessions repeat weekly; class dates in breaks are skipped.
import { parseYmd, addDays, ymd, inBreak, pad, DAYS } from './schedule.js';

const BYDAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const TZ = [
  'BEGIN:VTIMEZONE', 'TZID:America/New_York',
  'BEGIN:DAYLIGHT', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'TZNAME:EDT', 'DTSTART:19700308T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'TZNAME:EST', 'DTSTART:19701101T020000', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'END:STANDARD',
  'END:VTIMEZONE'
];
const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
const local = (dateYmd, hhmm) => `${dateYmd.replace(/-/g, '')}T${hhmm.replace(':', '')}00`;
const utc = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;
function fold(line) {
  const out = []; let s = line;
  while (s.length > 74) { out.push(s.slice(0, 74)); s = ' ' + s.slice(74); }
  out.push(s); return out.join('\r\n');
}

function firstOn(semStart, days) {
  for (let i = 0; i < 7; i++) { const d = addDays(parseYmd(semStart), i); if (days.includes(d.getDay())) return d; }
  return parseYmd(semStart);
}

export function buildICS(state, sem, { classes = true, deadlines = true, gym = true, events = deadlines } = {}) {
  const stamp = utc(new Date());
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Semester Planner//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${esc(sem.name)}`, ...TZ];
  const courses = state.courses.filter((c) => c.semester === sem.id);
  const until = `${(sem.classesEnd || sem.end).replace(/-/g, '')}T235959Z`;

  if (classes) for (const c of courses) (c.meetings || []).forEach((m, mi) => {
    if (!m.days.length) return;
    const first = firstOn(sem.start, m.days);
    const ex = [];
    for (let d = new Date(first); ymd(d) <= (sem.classesEnd || sem.end); d = addDays(d, 1)) {
      if (m.days.includes(d.getDay()) && inBreak(sem, d)) ex.push(local(ymd(d), m.start));
    }
    L.push('BEGIN:VEVENT', `UID:class-${c.id}-${mi}-${sem.id}@semester-planner`, `DTSTAMP:${stamp}`,
      `DTSTART;TZID=America/New_York:${local(ymd(first), m.start)}`, `DTEND;TZID=America/New_York:${local(ymd(first), m.end)}`,
      `RRULE:FREQ=WEEKLY;BYDAY=${m.days.map((d) => BYDAY[d]).join(',')};UNTIL=${until}`,
      ...(ex.length ? [`EXDATE;TZID=America/New_York:${ex.join(',')}`] : []),
      `SUMMARY:${esc(`${c.code} · ${c.title}`)}`, `LOCATION:${esc(m.room)}`, `DESCRIPTION:${esc(c.prof ? `Prof. ${c.prof}` : '')}`, 'END:VEVENT');
  });

  if (gym) for (const g of state.gym.plan) {
    const first = firstOn(ymd(new Date()) > sem.start ? ymd(new Date()) : sem.start, [g.day]);
    const [h, mi] = g.time.split(':').map(Number);
    const endMin = h * 60 + mi + g.duration;
    const end = `${pad(Math.floor(endMin / 60) % 24)}:${pad(endMin % 60)}`;
    L.push('BEGIN:VEVENT', `UID:gym-${g.id}-${sem.id}@semester-planner`, `DTSTAMP:${stamp}`,
      `DTSTART;TZID=America/New_York:${local(ymd(first), g.time)}`, `DTEND;TZID=America/New_York:${local(ymd(first), end)}`,
      `RRULE:FREQ=WEEKLY;BYDAY=${BYDAY[g.day]};UNTIL=${sem.end.replace(/-/g, '')}T235959Z`,
      `SUMMARY:${esc(`Gym · ${g.workout}`)}`, `DESCRIPTION:${esc((state.gym.templates[g.workout] || []).join('\n'))}`, 'END:VEVENT');
  }

  if (deadlines) for (const it of state.items) {
    const c = courses.find((x) => x.id === it.courseId);
    if (!c || !it.due || it.done) continue;
    const d = new Date(it.due);
    L.push('BEGIN:VEVENT', `UID:due-${it.id}@semester-planner`, `DTSTAMP:${stamp}`,
      `DTSTART:${utc(new Date(+d - 30 * 60000))}`, `DTEND:${utc(d)}`,
      `SUMMARY:${esc(`Due: ${c.code} ${it.title}`)}`, `DESCRIPTION:${esc([it.details, ...(it.steps || []).map((s) => '• ' + s.text)].filter(Boolean).join('\n'))}`,
      ...(it.url ? [`URL:${it.url}`] : []),
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(it.title)}`, 'TRIGGER:-P1D', 'END:VALARM', 'END:VEVENT');
  }
  // Your own events. One-time moves become a skipped date plus a single event.
  if (events) for (const e of state.events || []) {
    const allDay = !e.start;
    const end = allDay ? null : (() => { const m = Number(e.start.slice(0, 2)) * 60 + Number(e.start.slice(3, 5)) + (e.dur || 60); return `${pad(Math.min(23, Math.floor(m / 60)))}:${pad(m >= 1440 ? 59 : m % 60)}`; })();
    const dt = (k, t) => allDay ? `;VALUE=DATE:${k.replace(/-/g, '')}` : `;TZID=America/New_York:${local(k, t)}`;
    const rule = { daily: 'FREQ=DAILY', weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', weekly: 'FREQ=WEEKLY', monthly: 'FREQ=MONTHLY' }[e.repeat || ''];
    const ex = [], once = [];
    for (const [key, m] of Object.entries(state.moved || {})) {
      if (!key.startsWith(`event:${e.id}:`)) continue;
      const occ = key.split(':')[2];
      ex.push(allDay ? occ.replace(/-/g, '') : local(occ, e.start));
      if (!m.cancel) once.push({ occ, m });
    }
    L.push('BEGIN:VEVENT', `UID:event-${e.id}@semester-planner`, `DTSTAMP:${stamp}`,
      `DTSTART${dt(e.date, e.start)}`, `DTEND${allDay ? dt(ymd(addDays(parseYmd(e.date), 1))) : dt(e.date, end)}`,
      ...(rule ? [`RRULE:${rule}${e.until ? `;UNTIL=${e.until.replace(/-/g, '')}T235959Z` : ''}`] : []),
      ...(rule && ex.length ? [`EXDATE${allDay ? ';VALUE=DATE' : ';TZID=America/New_York'}:${ex.join(',')}`] : []),
      `SUMMARY:${esc(e.title)}`, ...(e.where ? [`LOCATION:${esc(e.where)}`] : []), ...(e.notes ? [`DESCRIPTION:${esc(e.notes)}`] : []), 'END:VEVENT');
    for (const { occ, m } of once) {
      if (!rule || allDay || !m.start) continue;
      const s0 = new Date(`${m.date || occ}T${m.start}:00`);
      L.push('BEGIN:VEVENT', `UID:event-${e.id}-${occ}@semester-planner`, `DTSTAMP:${stamp}`, `DTSTART:${utc(s0)}`, `DTEND:${utc(new Date(+s0 + (m.dur || e.dur || 60) * 60000))}`,
        `SUMMARY:${esc(m.title || e.title)}`, 'END:VEVENT');
    }
  }
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n') + '\r\n';
}

export const dayNames = (days) => days.map((d) => DAYS[d]).join(' / ');
