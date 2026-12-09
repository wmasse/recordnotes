// The end-of-semester summary page: summary.html?sem=<id>[&write=1]
import { load } from './src/store.js';
import { getArchive, onLibraryChange } from './src/library.js';
import { writeSummary, recordSemester } from './src/archive.js';
import { fmt, esc, claudeReady, subscriptionStatus, setupCard, setupNeeded } from './src/ai.js';
import { openFile } from './src/bridge.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const q = new URLSearchParams(location.search);
const semId = q.get('sem');
let S = null, A = null, progress = null, busy = false, cst = null;   // cst: Claude setup state (your subscription through Claude Code)

const fmtDay = (d) => d ? new Date(d.length === 10 ? d + 'T12:00' : d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
const fmtShort = (d) => d ? new Date(d.length === 10 ? d + 'T12:00' : d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
const typeLabel = (t) => ({ post: 'Forum post', signup: 'Sign-up' }[t] || (t ? t[0].toUpperCase() + t.slice(1) : 'Task'));
const tag = (c) => `<span class="tag" style="color:color-mix(in srgb, ${c.color} 82%, var(--ink));background:color-mix(in srgb, ${c.color} 14%, transparent)">${esc(c.code)}</span>`;
const list = (arr) => arr && arr.length ? `<ul>${arr.map((x) => `<li>${fmt(x).replace(/^<p>|<\/p>$/g, '')}</li>`).join('')}</ul>` : '';
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 3600); }

function applyTheme() {
  const r = document.documentElement, t = S.settings.theme;
  r.dataset.theme = t === 'system' ? '' : t;
  r.classList.toggle('auto-dark', t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  r.style.setProperty('--accent', S.settings.accent || '#2B59C3');
}

function statusBar() {
  const total = A.courses.length, written = A.courses.filter((c) => c.ai).length;
  if (busy && progress) return `<div class="status"><div class="spin" aria-hidden="true"></div><div class="grow"><b>Claude is writing your summary</b> (using your Claude subscription). ${progress[0]} of ${progress[1]} parts done. Classes appear below as they finish; you can leave this tab open and keep working.<div class="bar lg" style="margin-top:8px"><i style="width:${(progress[0] / progress[1]) * 100}%;background:var(--accent)"></i></div></div></div>`;
  if (written < total && setupNeeded(cst)) return `<div class="card-sub" style="margin-bottom:8px"><b>The record of every class is below.</b> For Claude to also write each class’s summary, finish this one step:</div>${setupCard(cst)}`;
  if (!claudeReady() && written < total) return `<div class="status warn"><div class="grow"><b>The record of every class is below.</b> To have Claude also write a detailed summary of each class (topics in order, exams, how you did, what to keep), check Settings → Claude, then come back and click Write summary.</div><a class="btn sm" href="app.html#settings" target="_blank">Open Settings</a><button class="btn sm primary" data-act="write">Write summary</button></div>`;
  if (A.status === 'error') return `<div class="status bad"><div class="grow"><b>The summary stopped partway (${written} of ${total} classes written).</b> ${esc(A.error)}</div><button class="btn sm primary" data-act="write">Continue writing</button></div>`;
  if (written < total) return `<div class="status"><div class="grow">${written} of ${total} classes have a written summary.</div><button class="btn sm primary" data-act="write">${written ? 'Continue writing' : 'Write summary'}</button></div>`;
  return '';
}

function courseSection(c) {
  const ai = c.ai;
  const due = (i) => i.due ? fmtShort(i.due) : '—';
  const st = (i) => i.done ? (i.submitted ? 'Submitted' : 'Done') : 'Not done';
  const exams = c.items.filter((i) => ['exam', 'quiz'].includes(i.type));
  return `<section class="card doc-sec" id="c-${c.id}" aria-labelledby="h-${c.id}">
    <div class="card-head"><div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">${tag(c)}<h2 id="h-${c.id}">${esc(c.title)}</h2></div>${c.average != null ? `<span class="mono big-num">${c.average}%</span>` : ''}</div>
    <div class="card-sub">${[c.prof, c.meetings.join('; '), `${c.items.length} assignments and exams`, `${c.lectures.length} lectures recorded`, c.average != null ? 'average of posted grades (not weighted)' : 'no grades posted'].filter(Boolean).map(esc).join(' · ')}</div>
    ${ai ? `
      <div class="prose">${fmt(ai.overview)}</div>
      ${ai.topics.length ? `<h3>What you covered</h3><ol class="timeline">${ai.topics.map((t) => `<li><div class="tl-when mono">${esc(t.when)}</div><div><b>${esc(t.name)}</b><div class="prose">${fmt(t.summary)}</div>${list(t.keyIdeas)}</div></li>`).join('')}</ol>` : ''}
      ${ai.exams.length ? `<h3>Exams and quizzes</h3><div class="exam-grid">${ai.exams.map((e) => `<div class="exam"><div class="exam-h"><b>${esc(e.name)}</b><span class="mono">${esc(e.date)}</span></div>${list(e.covered)}<div class="meta">Result: ${esc(e.result)}</div></div>`).join('')}</div>` : ''}
      <h3>The work</h3><div class="prose">${fmt(ai.work.summary)}</div>${list(ai.work.highlights)}
      <h3>How it went</h3><div class="prose">${fmt(ai.performance.summary)}</div>
      <div class="two">${ai.performance.strengths.length ? `<div><h4>Strengths</h4>${list(ai.performance.strengths)}</div>` : ''}${ai.performance.weakSpots.length ? `<div><h4>Weak spots</h4>${list(ai.performance.weakSpots)}</div>` : ''}</div>
      ${ai.keepForLater.length ? `<h3>Worth keeping for later</h3>${list(ai.keepForLater)}` : ''}
      ${ai.openEnds.length ? `<h3>Loose ends</h3>${list(ai.openEnds)}` : ''}
    ` : busy ? '<div class="empty">Claude is writing this class’s summary…</div>' : ''}
    <details class="rec" ${ai ? '' : 'open'}><summary>Everything recorded for ${esc(c.code)}</summary>
      <h4>Assignments, exams and other work (${c.items.length})</h4>
      ${c.items.length ? `<table class="tbl"><thead><tr><th>Due</th><th>Title</th><th>Type</th><th>Status</th><th>Weight</th><th>Grade</th></tr></thead><tbody>${c.items.map((i) => `<tr><td class="mono">${esc(due(i))}</td><td>${i.url ? `<a href="${esc(i.url)}" target="_blank" rel="noopener">${esc(i.title)}</a>` : esc(i.title)}${i.guide ? ` · <a href="guide.html?item=${encodeURIComponent(i.id)}" target="_blank">guide</a>` : ''}</td><td>${esc(typeLabel(i.type))}</td><td>${esc(st(i))}</td><td class="mono">${i.weight ? i.weight + '%' : ''}</td><td class="mono">${i.grade != null ? esc(i.grade) : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">None recorded.</div>'}
      ${c.grades.length ? `<h4>Posted grades</h4><table class="tbl"><tbody>${c.grades.map((g) => `<tr><td style="width:100%">${esc(g.name)}${g.note ? ` <span class="meta">· ${esc(g.note)}</span>` : ''}</td><td class="mono"><b>${esc(g.score)}</b></td></tr>`).join('')}</tbody></table>` : ''}
      ${c.weights.length ? `<h4>How the grade was made up</h4><p class="meta">${c.weights.map((w) => `${esc(w.name)} ${w.pct}%`).join(' · ')}</p>` : ''}
      ${exams.length || c.examSaid.length ? `<h4>On the exams, as the professor said in class</h4>${c.examSaid.length ? list(c.examSaid) : '<p class="meta">Nothing recorded.</p>'}` : ''}
      <h4>Lectures (${c.lectures.length})</h4>
      ${c.lectures.length ? `<div class="list">${c.lectures.map((l) => `<details class="lec"><summary><span class="mono meta" style="width:84px;display:inline-block">${esc(fmtShort(l.date))}</span> ${esc(l.title || l.sections[0] || 'Lecture')}${l.minutes ? ` <span class="meta">· ${l.minutes} min</span>` : ''}</summary>${l.tldr ? `<div class="prose">${fmt(l.tldr)}</div>` : ''}${l.sections.length ? `<p class="meta">${l.sections.map(esc).join(' · ')}</p>` : ''}${l.exam.length ? `<div class="meta"><b>On the exam:</b></div>${list(l.exam)}` : ''}</details>`).join('')}</div>` : '<p class="meta">No lecture notes for this class.</p>'}
      ${c.notesPdfs.length ? `<h4>Notes PDFs (${c.notesPdfs.length})</h4><div class="pdfs">${c.notesPdfs.map((p) => `<button class="btn sm" data-act="pdf" data-path="${esc(p.path)}" title="${esc(p.path)}">${esc(p.date ? fmtShort(p.date) + ' · ' : '')}${esc(p.kind === 'guide' ? 'Study guide' : p.kind === 'full' ? 'Full explanation' : 'Notes')}</button>`).join('')}</div>` : ''}
      ${c.todos.length ? `<h4>Your to-dos</h4>${list(c.todos.map((t) => `${t.text}${t.done ? ' (done)' : ''}`))}` : ''}
    </details>
  </section>`;
}

function render() {
  document.title = `${A ? A.name + ' summary' : 'Semester summary'} · Semester Planner`;
  if (!A) { $('#view').innerHTML = `<div class="empty">There’s no summary for this semester yet. Open Settings → Semesters in the planner and click Make summary.</div>`; return; }
  $('#topTitle').textContent = `${A.name} summary`;
  const s = A.stats, ai = A.ai;
  $('#view').innerHTML = `
    <div class="page-head"><div><div class="eyebrow">${esc(fmtDay(A.start))} to ${esc(fmtDay(A.end))} · recorded ${esc(fmtDay(A.made))}</div><h1>${esc(A.name)}</h1></div>
      <div style="display:flex;gap:8px"><button class="btn" data-act="rerecord" title="Take a fresh record from the planner and write the summary again">Redo summary</button></div></div>
    ${statusBar()}
    <div class="stats doc-stats">${[[s.courses, 'classes'], [s.items, 'assignments and exams'], [s.done, 'marked done'], [s.lectures, 'lectures recorded'], [Math.round(s.lectureMinutes / 60), 'hours of lectures'], [s.guides, 'guides made']].map(([v, l]) => `<div class="stat"><div class="v mono">${v}</div><div class="l">${l}</div></div>`).join('')}</div>
    ${ai ? `<section class="card doc-sec"><div class="card-head"><h2>The semester</h2></div><p class="lead">${esc(ai.headline)}</p><div class="prose">${fmt(ai.overview)}</div>
      <div class="two">${ai.acrossClasses.length ? `<div><h4>Across your classes</h4>${list(ai.acrossClasses)}</div>` : ''}${ai.nextTime.length ? `<div><h4>For next semester</h4>${list(ai.nextTime)}</div>` : ''}</div></section>` : ''}
    <nav class="toc" aria-label="Classes">${A.courses.map((c) => `<a href="#c-${c.id}">${tag(c)} ${esc(c.title)}${c.ai ? '' : ' <span class="pill muted">record only</span>'}</a>`).join('')}</nav>
    ${A.courses.map(courseSection).join('') || '<div class="empty">This semester had no classes in the planner.</div>'}`;
}

async function write() {
  if (busy) return;
  S = await load();
  if (!claudeReady()) { toast('Claude isn’t reachable: see Settings → Claude.'); return; }
  cst = await subscriptionStatus(); if (setupNeeded(cst)) { render(); toast('Claude isn’t set up yet: follow the step shown.'); return; }
  busy = true; progress = [A.courses.filter((c) => c.ai).length, A.courses.length + 1]; render();
  try { await writeSummary(semId, async (n, t) => { progress = [n, t]; A = await getArchive(semId); render(); }); toast('Summary written'); }
  catch (e) { toast('The summary stopped: ' + e.message); }
  busy = false; A = await getArchive(semId); render();
}

function markdown() {
  const L = [`# ${A.name}`, `${fmtDay(A.start)} to ${fmtDay(A.end)}`, ''];
  if (A.ai) L.push(`**${A.ai.headline}**`, '', A.ai.overview, '', '## Across your classes', ...A.ai.acrossClasses.map((x) => `- ${x}`), '', '## For next semester', ...A.ai.nextTime.map((x) => `- ${x}`), '');
  for (const c of A.courses) {
    L.push(`## ${c.code} · ${c.title}`, [c.prof, c.meetings.join('; '), c.average != null ? `average ${c.average}%` : ''].filter(Boolean).join(' · '), '');
    const ai = c.ai;
    if (ai) {
      L.push(ai.overview, '', '### What you covered');
      for (const t of ai.topics) L.push(`- **${t.name}** (${t.when}): ${t.summary}`, ...t.keyIdeas.map((k) => `  - ${k}`));
      if (ai.exams.length) { L.push('', '### Exams and quizzes'); for (const e of ai.exams) L.push(`- **${e.name}** (${e.date}): ${e.covered.join('; ')}. Result: ${e.result}`); }
      L.push('', '### The work', ai.work.summary, ...ai.work.highlights.map((x) => `- ${x}`), '', '### How it went', ai.performance.summary, ...ai.performance.strengths.map((x) => `- Strength: ${x}`), ...ai.performance.weakSpots.map((x) => `- Weak spot: ${x}`));
      if (ai.keepForLater.length) L.push('', '### Worth keeping for later', ...ai.keepForLater.map((x) => `- ${x}`));
      if (ai.openEnds.length) L.push('', '### Loose ends', ...ai.openEnds.map((x) => `- ${x}`));
    }
    L.push('', '### Assignments, exams and other work', '| Due | Title | Type | Status | Weight | Grade |', '|---|---|---|---|---|---|');
    for (const i of c.items) L.push(`| ${i.due ? i.due.slice(0, 10) : ''} | ${i.title.replace(/\|/g, '/')} | ${typeLabel(i.type)} | ${i.done ? 'Done' : 'Not done'} | ${i.weight ? i.weight + '%' : ''} | ${i.grade ?? ''} |`);
    if (c.lectures.length) { L.push('', '### Lectures'); for (const l of c.lectures) L.push(`- ${l.date} · ${l.title || 'Lecture'}${l.tldr ? ': ' + l.tldr : ''}`); }
    if (c.examSaid.length) L.push('', '### Said in class to be on the exam', ...c.examSaid.map((x) => `- ${x}`));
    L.push('');
  }
  return L.join('\n');
}

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const act = el.dataset.act;
  if (act === 'write') write();
  if (act === 'copyCmd') navigator.clipboard.writeText(el.dataset.cmd).then(() => toast('Copied. Paste it in Terminal.'), () => toast(el.dataset.cmd));
  if (act === 'checkClaude') { cst = await subscriptionStatus(); render(); toast(setupNeeded(cst) ? 'Not connected yet: follow the step shown.' : 'Claude is connected. Click Write summary.'); }
  if (act === 'pdf') { const r = await openFile(el.dataset.path); if (!r.ok) toast('Couldn’t open that PDF: ' + (r.error || 'RecordNotes isn’t reachable')); }
  if (act === 'rerecord') {
    if (busy) return;
    if (!confirm('Take a fresh record of this semester from the planner and have Claude write the summary again? The current summary is replaced.')) return;
    S = await load(); A = await recordSemester(S, semId); render(); if (claudeReady()) write();
  }
});
$('#printBtn').addEventListener('click', () => { $$('details').forEach((d) => { d.open = true; }); window.print(); });
$('#mdBtn').addEventListener('click', () => {
  if (!A) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([markdown()], { type: 'text/markdown' }));
  a.download = `${A.name.replace(/\s+/g, '-')}-summary.md`; document.body.appendChild(a); a.click(); a.remove();
});
onLibraryChange(async () => { if (!busy) { A = await getArchive(semId); render(); } });

(async () => {
  S = await load(); applyTheme();
  A = semId ? await getArchive(semId) : null;
  render();
  if (claudeReady()) { cst = await subscriptionStatus(); render(); }
  if (A && q.get('write') === '1' && claudeReady() && !setupNeeded(cst) && A.courses.some((c) => !c.ai)) {
    history.replaceState(null, '', `?sem=${encodeURIComponent(semId)}`);
    write();
  }
})();
