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
| Assignments | Everything due, grouped by urgency, with steps, notes and each course's AI rules |
| To-do | Your own tasks, with optional dates and courses |
| Classes | Meeting times (looked up on WesMaps), semester dates and breaks, and an export to Google or Apple Calendar |
| Gym | Weekly plan, a "fit around my classes" button, a workout log with templates, streaks and personal records |
| Grades | Posted grades, plus how each course grade is weighted |
| Settings | Sources, sync frequency, optional Claude API key, semesters, reminders, appearance, backup |

## Syncing

- **Moodle.** Checked every hour while Chrome is open, or right away with **Sync now**. New assignments are added, items you submit are marked done, grades are pulled in, and typo dates (like a due date in the wrong year) are flagged.
- **Course websites.** Courses that aren't on Moodle are read from their website. Without an API key the page is scanned for dates and you approve each find. With a Claude API key (Settings → AI reading), Claude extracts due dates and steps directly.
- **Sign-up sheets.** The app checks whether your name is on each Google sign-up sheet.

## RecordNotes link

If you take lecture notes with the RecordNotes Mac app, the two share data through a small helper inside RecordNotes.app (set up the first time you open RecordNotes):

- **In RecordNotes:** the class that's on now is picked for you, a "Coming up" panel shows that course's deadlines, exam guides cover the lectures since your last exam, and Claude knows your assignment names while it writes notes.
- **In the planner:** deadlines the professor mentions in class land in your review list on the Assignments page; the dashboard shows this week's lectures with their summaries and PDFs; calendar classes show "Notes ✓"; each class lists its lectures and everything said to be on the exam; and you're told when a class ended with no notes.
- **Reminders:** clicking a class reminder opens RecordNotes with that class picked. You can also have RecordNotes open by itself as class starts (Settings → RecordNotes).

Which notebook class goes with which course is matched by name; change it in Settings → RecordNotes. The Web Store build leaves this out.

## New semester

Settings → Semesters → **Start new semester…** moves the old semester to Past. It then finds your new Moodle courses, lets you add courses that aren't on Moodle, and looks up class times on WesMaps. Your to-dos and gym plan carry over.

## Adding your classes to Google Calendar

On the Classes page, click **Add classes to my calendar** to download an `.ics` file. Then, in Google Calendar, open Settings → Import & export → Import. On a Mac, double-clicking the file opens it in Apple Calendar instead. Classes repeat weekly and skip breaks.

## Privacy

All data is stored in Chrome's local extension storage on this computer. The extension only connects to Moodle, your course sites, Google Sheets, the public WesMaps catalog, and Anthropic (only if you add an API key).
