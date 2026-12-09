# Semester Planner

A Chrome extension that keeps your semester in one place. It pulls assignments from Moodle and your course websites, fills in your class schedule and gym plan, and has a to-do list, grades and reminders.

## Install (about one minute)

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose this `semester-planner` folder.
4. Pin the extension and click its icon to open the planner.

You need to be signed in to Moodle in Chrome; the extension uses that sign-in. It never sees or stores your password.

## What it does

| Page | What's there |
|---|---|
| Dashboard | Course cards, today's classes, gym and deadlines, a month calendar, grade still ahead, to-dos |
| Calendar | Week and month views with classes, gym sessions and deadlines filled in automatically |
| Assignments | Everything due, grouped by urgency, with steps, notes and each course's AI rules, and a **Make guide** button on each one |
| To-do | Your own tasks, with optional dates and courses |
| Classes | Meeting times (looked up on WesMaps), semester dates and breaks, and an export to Google or Apple Calendar |
| Gym | Weekly plan, a "fit around my classes" button, a workout log with templates, streaks and personal records |
| Grades | Posted grades, plus how each course grade is weighted |
| Settings | Sources, sync frequency, Claude (your subscription), semesters and their summaries, reminders, appearance, backup |

## Syncing

- **Moodle.** Checked every hour while Chrome is open, or right away with **Sync now**. New assignments are added, items you submit are marked done, grades are pulled in, and typo dates (like a due date in the wrong year) are flagged.
- **Course websites.** Courses that aren't on Moodle are read from their website. Claude reads each page and pulls out due dates and steps, on your Claude subscription (Settings → Claude; only pages that changed are re-read). If Claude is off or can't be reached, the page is scanned for dates and you approve each find.
- **Sign-up sheets.** The app checks whether your name is on each Google sign-up sheet.

## RecordNotes link

If you take lecture notes with the RecordNotes Mac app, the two share data through a small helper inside RecordNotes.app (set up the first time you open RecordNotes):

- **In RecordNotes:** the class that's on now is picked for you, a "Coming up" panel shows that course's deadlines, exam guides cover the lectures since your last exam, and Claude knows your assignment names while it writes notes.
- **In the planner:** deadlines the professor mentions in class land in your review list on the Assignments page; the dashboard shows this week's lectures with their summaries and PDFs; calendar classes show "Notes ✓"; each class lists its lectures and everything said to be on the exam; and you're told when a class ended with no notes.
- **Reminders:** clicking a class reminder opens RecordNotes with that class picked. You can also have RecordNotes open by itself as class starts (Settings → RecordNotes).

Which notebook class goes with which course is matched by name; change it in Settings → RecordNotes. The Web Store build leaves this out.

## Assignment guides

Click **Make guide** next to any assignment (or in its details) and Claude writes a step-by-step guide for it, in a page of its own. It runs on your Claude subscription through Claude Code on your Mac: no API key, nothing extra to pay (see **Claude** below).

- **It follows the handout.** The planner reads the assignment's Moodle or course page and picks up the handout files linked there. If it can't find one, add it yourself: upload the PDF (or a text file or screenshot), or paste the text. You can also add a handout later with **Rebuild or add handout**.
- **Every step says** what you're doing, why, exactly how (commands you can copy), what you should see, common mistakes, and when it's done. Steps are grouped by the handout's parts, with their grade weights.
- **Your work.** Link the file you're working in and Claude reads the version you last saved: **Check my progress** ticks off the steps that look done, and each step has an **Ask** box for questions and error messages.
- **Also included:** the plain-words summary, the full assignment text, a hand-in checklist, words to know, and things worth asking the professor. Your lecture notes from RecordNotes are used when they help.
- Guides respect the course's AI rules: they explain and walk you through the work, but don't write graded answers.

The button shows your progress (for example "Guide 4/12") once a guide exists.

## Claude (your subscription, no API key)

Guides, semester summaries and reading course websites use your Claude plan, not a paid API key. The planner asks the RecordNotes helper on your Mac, which runs Claude Code (`claude -p`) signed in with your Claude account, and streams the answer back. Same model (Claude Opus 5.5), same prompts and files; it counts toward your plan's usage limits.

Setup, once: RecordNotes' `setup.sh` offers to install Claude Code and sign it in for you. If you skipped that, the
dashboard shows a card with the one command to paste in Terminal and a **Check again** button:
1. Install Claude Code: `curl -fsSL https://claude.ai/install.sh | bash` (or see [claude.com/claude-code](https://claude.com/claude-code)).
2. Sign in with your Claude account: `claude auth login --claudeai`.
3. Have RecordNotes installed (it provides the helper). Settings → Claude → **Check** should say Connected.

If you hit your plan's usage limit, the planner says so; try again after it resets. Course sites fall back to the date scan meanwhile.

## End-of-semester summary

When you start a new semester, the planner first records everything about the old one, per class: lecture notes from RecordNotes (summaries, sections, what the professor said would be on the exam), every assignment and exam with due dates and status, posted grades and the grade breakdown, notes PDFs, guides and to-dos. A summary page opens in a new tab and Claude writes, for each class, an overview, the topics in the order they were taught, each exam and what it covered, the work, how it went, and what's worth keeping for later, plus a write-up of the semester as a whole.

Summaries live under Settings → Semesters (**Summary**, or **Make summary** for any semester), and on the banner when you look at a past semester. Download one as Markdown or print it to PDF. Without an API key, the full record is still saved and Claude can write it up later.

## New semester

Settings → Semesters → **Start new semester…** writes the summary above and moves the old semester to Past. It then finds your new Moodle courses, lets you add courses that aren't on Moodle, and looks up class times on WesMaps. Your to-dos and gym plan carry over.

## Adding your classes to Google Calendar

On the Classes page, click **Add classes to my calendar** to download an `.ics` file. Then, in Google Calendar, open Settings → Import & export → Import. On a Mac, double-clicking the file opens it in Apple Calendar instead. Classes repeat weekly and skip breaks.

## Privacy

All data is stored in Chrome's local extension storage on this computer. The extension only connects to Moodle, your course sites, Google Sheets, the public WesMaps catalog, and, for Claude features, Claude Code on your Mac (through RecordNotes), which talks to Anthropic with your own Claude account.
