// Assignment guides and semester summaries. Kept apart from the planner's main data (they're large and the
// planner saves often), each under its own storage key.
const hasChrome = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
const GUIDE = (id) => `spGuide:${id}`;
const ARCH = (id) => `spArchive:${id}`;

async function get(k) {
  if (hasChrome) return (await chrome.storage.local.get(k))[k] || null;
  try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; }
}
async function set(k, v) {
  if (hasChrome) await chrome.storage.local.set({ [k]: v });
  else localStorage.setItem(k, JSON.stringify(v));
}
async function del(k) {
  if (hasChrome) await chrome.storage.local.remove(k);
  else localStorage.removeItem(k);
}
async function index(prefix) {
  if (hasChrome) { const all = await chrome.storage.local.get(null); return Object.keys(all).filter((k) => k.startsWith(prefix)).map((k) => all[k]); }
  return Object.keys(localStorage).filter((k) => k.startsWith(prefix)).map((k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }).filter(Boolean);
}

export const getGuide = (itemId) => get(GUIDE(itemId));
export const putGuide = (g) => set(GUIDE(g.itemId), { ...g, updated: new Date().toISOString() });
export const delGuide = (itemId) => del(GUIDE(itemId));
/** itemId → { steps, done, built } for the planner's lists, without loading every guide's text into the page. */
export async function guideIndex() {
  const out = {};
  for (const g of await index('spGuide:')) if (g && g.itemId) {
    const steps = (g.data?.zones || []).flatMap((z) => z.steps || []);
    out[g.itemId] = { steps: steps.length, done: steps.filter((s) => g.done?.[s.id]).length, built: !!g.data, building: !!g.building };
  }
  return out;
}

export const getArchive = (semId) => get(ARCH(semId));
export const putArchive = (a) => set(ARCH(a.semId), { ...a, updated: new Date().toISOString() });
export const delArchive = (semId) => del(ARCH(semId));
export async function archiveIndex() {
  const out = {};
  for (const a of await index('spArchive:')) if (a && a.semId) out[a.semId] = { status: a.status, made: a.made, courses: (a.courses || []).length, written: (a.courses || []).filter((c) => c.ai).length };
  return out;
}

/** Library changes made in another tab (a guide finished building, a summary was written). */
export function onLibraryChange(cb) {
  if (hasChrome) chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && Object.keys(ch).some((k) => k.startsWith('spGuide:') || k.startsWith('spArchive:'))) cb(ch); });
}
