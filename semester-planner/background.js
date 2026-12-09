// Background: hourly sync, reminders, morning summary.
import { load, save } from './src/store.js';
import { runSync } from './src/sync.js';
import { eventsBetween, startOfDay, addDays, fmtTime, ymd, minutes } from './src/schedule.js';
import { exchange, linkMap, launchFor, missedClasses } from './src/bridge.js';

const APP = () => chrome.runtime.getURL('app.html');

async function setup() {
  const s = await load();
  await chrome.alarms.clearAll();
  chrome.alarms.create('sync', { periodInMinutes: Math.max(15, Number(s.settings.checkEveryMin) || 60), delayInMinutes: 1 });
  chrome.alarms.create('remind', { periodInMinutes: 5 });
  chrome.alarms.create('bridge', { periodInMinutes: 2, delayInMinutes: 0.2 });
}
chrome.runtime.onInstalled.addListener(async (d) => { await setup(); if (d.reason === 'install') chrome.tabs.create({ url: APP() }); });
chrome.runtime.onStartup.addListener(setup);
chrome.action.onClicked.addListener(async () => {
  const tabs = await chrome.tabs.query({ url: APP() });
  if (tabs[0]) { chrome.tabs.update(tabs[0].id, { active: true }); chrome.windows.update(tabs[0].windowId, { focused: true }); }
  else chrome.tabs.create({ url: APP() });
});
// A class reminder opens RecordNotes with that class picked; other notifications open the planner.
async function startNotes(id) {
  const courseId = id.split('|')[1].split(':')[0];
  const s = await load();
  const c = s.courses.find((x) => x.id === courseId);
  if (c) await launchFor(c);
}
chrome.notifications.onClicked.addListener((id) => {
  if (id.startsWith('class|')) startNotes(id); else chrome.tabs.create({ url: APP() });
  chrome.notifications.clear(id);
});
chrome.notifications.onButtonClicked.addListener((id, i) => {
  if (id.startsWith('class|') && i === 0) startNotes(id); else chrome.tabs.create({ url: APP() });
  chrome.notifications.clear(id);
});

// Share planner changes with RecordNotes a few seconds after they happen.
let shareT = null;
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local' || !ch.semesterPlanner) return;
  clearTimeout(shareT); shareT = setTimeout(() => exchange().catch(() => {}), 4000);
});

chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name === 'sync') { await runSync().catch(() => {}); await exchange().catch(() => {}); }
  if (a.name === 'bridge') await exchange().catch(() => {});
  if (a.name === 'remind') await remind().catch(() => {});
});

// RecordNotes notebook ↔ RecordNotes app. Only the notebook page may use it, and only for these requests.
// Your notebook's artifact id(s), from rn-config.json (./setup.sh writes it).
let rnIds = null;
async function rnNotebookIds() {
  if (rnIds) return rnIds;
  const ids = await fetch(chrome.runtime.getURL('rn-config.json')).then((r) => r.json()).then((j) => j.notebookIds || []).catch(() => []);
  if (ids.length) rnIds = ids;
  return ids;
}
function rnIsNotebook(url, ids) {
  const m = /^https:\/\/claude\.ai\/(?:desktop\/)?artifact\/([A-Za-z0-9-]+)(?:[/?#]|$)/.exec(url || '');
  return !!m && ids.includes(m[1]);
}
const RN_OPS = new Set(['ping', 'get', 'putNotebook', 'takePending', 'open', 'reveal']);
let rnPullT = null;
function rnRelay(req, url, send) {
  rnNotebookIds().then((ids) => {
    if (rnIsNotebook(url, ids)) rnRelayChecked(req, send);
    else send({ ok: false, error: 'not the RecordNotes notebook' });
  });
  return true;
}
function rnRelayChecked(req, send) {
  if (!req || !RN_OPS.has(req.op)) { send({ ok: false, error: 'not allowed' }); return false; }
  if (req.op === 'get') req.want = (req.want || []).filter((w) => ['planner', 'notes', 'pending'].includes(w));
  chrome.runtime.sendNativeMessage('com.recordnotes.bridge', req, (res) => {
    if (chrome.runtime.lastError) { send({ ok: false, error: chrome.runtime.lastError.message, noHost: true }); return; }
    send(res);
    // New lecture to-dos: bring them into the planner soon instead of at the next 2-minute check.
    if (req.op === 'putNotebook' && res && res.ok) { clearTimeout(rnPullT); rnPullT = setTimeout(() => exchange().catch(() => {}), 5000); }
  });
  return true;
}

chrome.runtime.onMessage.addListener((msg, sender, send) => {
  // Messages from a web page's content script are only ever RecordNotes relay requests.
  if (sender.tab) return msg && msg.type === 'rnRelay' ? rnRelay(msg.req, sender.tab.url || '', send) : false;
  if (msg.type === 'sync') { runSync().then(send).catch((e) => send({ status: 'error', log: [String(e)] })); return true; }
  if (msg.type === 'reschedule') { setup().then(() => send(true)); return true; }
  if (msg.type === 'bridge') { exchange({ force: true }).then(send).catch((e) => send({ ok: false, error: String(e) })); return true; }
  if (msg.type === 'testNotify') { notify('test', 'Reminders are on', 'This is what a Semester Planner reminder looks like.'); send(true); }
  return false;
});

function notify(id, title, message, buttons) {
  chrome.notifications.create(id + ':' + Date.now(), { type: 'basic', iconUrl: 'icons/icon128.png', title, message, priority: 1, ...(buttons ? { buttons } : {}) });
}
function quiet(s, now) {
  const m = now.getHours() * 60 + now.getMinutes();
  const a = minutes(s.quietStart || '23:00'), b = minutes(s.quietEnd || '08:00');
  return a < b ? m >= a && m < b : m >= a || m < b;
}

async function remind() {
  const state = await load();
  const s = state.settings;
  const now = new Date();
  const sent = state.sentReminders;
  const sem = state.semesters.find((x) => x.id === state.currentSemester);
  let changed = false;
  const mark = (k) => { sent[k] = now.toISOString(); changed = true; };

  if (!quiet(s, now)) {
    const courses = Object.fromEntries(state.courses.map((c) => [c.id, c]));
    for (const it of state.items) {
      if (it.done || !it.due || !courses[it.courseId]) continue;
      const due = new Date(it.due);
      for (const lead of s.remind || []) {
        const k = `${it.id}:${lead}:${it.due}`;
        if (sent[k] || now < due - lead * 60000 || now >= due) continue;
        const left = lead >= 1440 ? `${Math.round(lead / 1440)} day` : `${Math.round(lead / 60)} hours`;
        notify(it.id, `${courses[it.courseId].code}: ${it.title}`, `Due ${fmtTime(due)} (${left} reminder)`);
        mark(k);
      }
    }
    // Look far enough ahead for the longest reminder on your own events (up to a day).
    const ahead = Math.max(40, ...(state.events || []).map((e) => (e.remind ?? 10) + 1));
    const upcoming = eventsBetween(state, sem, now, new Date(+now + ahead * 60000), { due: false, todos: false });
    // RecordNotes: open it as a linked class starts (if you turned that on), and point out classes with no notes.
    const rnOn = state.rn && state.rn.status === 'ok';
    const linked = new Set(rnOn ? Object.values(linkMap(state)).filter(Boolean) : []);
    if (rnOn && s.rnAutoOpen) {
      for (const ev of upcoming) {
        const k = `auto:${ev.courseId}:${ev.start.toISOString()}`;
        if (ev.kind !== 'class' || sent[k] || !linked.has(ev.courseId) || (ev.start - now) / 60000 > 6) continue;
        const c = state.courses.find((x) => x.id === ev.courseId);
        if (c) { await launchFor(c); mark(k); }
      }
    }
    if (rnOn && s.rnMissed) {
      for (const ev of missedClasses(state, new Date(+now - 90 * 60000), new Date(+now - 20 * 60000))) {
        const k = `missed:${ev.courseId}:${ymd(ev.start)}`;
        if (sent[k]) continue;
        notify('missed', `No notes for ${ev.title} today`, 'RecordNotes has no lecture for this class today. If you recorded it somewhere else, you can ignore this.');
        mark(k);
      }
    }
    for (const ev of upcoming) {
      const k = `${ev.kind}:${ev.title}:${ev.start.toISOString()}`;
      const lead = (ev.start - now) / 60000;
      if (sent[k]) continue;
      if (ev.kind === 'class' && s.remindClasses && lead <= 15) {
        const notes = rnOn && s.rnClassOpen && linked.has(ev.courseId);
        if (notes) notify(`class|${ev.courseId}`, `${ev.title} at ${fmtTime(ev.start)}`, `${ev.sub ? ev.sub + ' · ' : ''}Click to start notes in RecordNotes`, [{ title: 'Start notes' }, { title: 'Open planner' }]);
        else notify('class', `${ev.title} at ${fmtTime(ev.start)}`, ev.sub || 'Class soon');
        mark(k);
      }
      if (ev.kind === 'event' && !ev.allDay && ev.remind >= 0 && lead <= ev.remind && lead > -1) {
        const when = lead < 1 ? 'Now' : `At ${fmtTime(ev.start)}`;
        notify('event', ev.title, [when, ev.sub].filter(Boolean).join(' · ')); mark(k);
      }
      if (ev.kind === 'gym' && s.remindGym && lead <= 30) { notify('gym', `${ev.title} at ${fmtTime(ev.start)}`, (state.gym.templates[ev.title.replace('Gym · ', '')] || []).slice(0, 3).join(', ')); mark(k); }
    }
  }

  if (s.morningSummary) {
    const k = `morning:${ymd(now)}`;
    const m = now.getHours() * 60 + now.getMinutes();
    if (!sent[k] && m >= minutes(s.morningTime || '08:00') && m < minutes(s.morningTime || '08:00') + 120) {
      const today = eventsBetween(state, sem, startOfDay(now), addDays(startOfDay(now), 1));
      const due = today.filter((e) => e.kind === 'due' && !e.done).length;
      const cls = today.filter((e) => e.kind === 'class').map((e) => `${e.title} ${fmtTime(e.start)}`);
      const gym = today.find((e) => e.kind === 'gym');
      const mine = today.filter((e) => e.kind === 'event').map((e) => e.allDay ? e.title : `${e.title} ${fmtTime(e.start)}`);
      if (mine.length) cls.push(...mine);
      notify('morning', `Today: ${due} due, ${cls.length} class${cls.length === 1 ? '' : 'es'}`, [cls.join(', '), gym ? `${gym.title} ${fmtTime(gym.start)}` : ''].filter(Boolean).join(' · ') || 'Nothing scheduled');
      mark(k);
    }
  }
  if (changed) {
    const cutoff = Date.now() - 60 * 86400000;
    for (const [k, v] of Object.entries(sent)) if (new Date(v) < cutoff) delete sent[k];
    const fresh = await load(); fresh.sentReminders = sent; await save(fresh);
  }
}
