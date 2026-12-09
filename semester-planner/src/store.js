// Storage: chrome.storage.local inside the extension, localStorage when previewed as a plain page.
import { seedState } from './seed.js';

const KEY = 'semesterPlanner';
const hasChrome = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
export const isExtension = !!hasChrome;

export const uid = () => Math.random().toString(36).slice(2, 10);

export async function load() {
  let s = null;
  if (hasChrome) s = (await chrome.storage.local.get(KEY))[KEY] || null;
  else { try { s = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { s = null; } }
  if (!s) { s = seedState(); await save(s); }
  return migrate(s);
}

export async function save(s) {
  if (hasChrome) await chrome.storage.local.set({ [KEY]: s });
  else { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode */ } }
}

export async function erase() {
  if (hasChrome) await chrome.storage.local.remove(KEY);
  else { try { localStorage.removeItem(KEY); } catch { /* ignore */ } }
}

export function onExternalChange(cb) {
  if (hasChrome) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[KEY]) cb(changes[KEY].newValue);
    });
  }
}

function migrate(s) {
  s.version ??= 1;
  s.todos ??= [];
  s.events ??= [];   // your own calendar events
  s.moved ??= {};    // one-time moves and skips of classes, gym sessions and events
  s.inbox ??= [];
  if (s.settings) { s.settings.claudeSites ??= true; delete s.settings.apiKey; }   // Claude runs on your subscription only now
  s.sentReminders ??= {};
  s.gym ??= { goalPerWeek: 4, plan: [], templates: {}, log: [] };
  s.sync ??= { last: null, status: 'never', log: [] };
  // RecordNotes link (see bridge.js)
  s.rn ??= { status: 'never', classes: [], lectures: [], notes: [], seen: {}, skipped: {} };
  s.rn.skipped ??= {};
  s.settings.rnLinks ??= {};
  s.settings.rnTasks ??= true;
  s.settings.rnMissed ??= true;
  s.settings.rnClassOpen ??= true;
  s.settings.rnAutoOpen ??= false;
  return s;
}
