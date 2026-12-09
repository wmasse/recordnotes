# RecordNotes + Semester Planner

Lecture notes that write themselves, and a semester planner that knows what's in them.

[![Watch the 80-second video](docs/cover.jpg)](https://wmasse.github.io/recordnotes/)

[Watch the video](https://wmasse.github.io/recordnotes/) · [Download it (MP4)](docs/recordnotes.mp4)

**RecordNotes** is a Mac app around a notebook page that runs on claude.ai. Press Start listening and Claude turns the
lecture into organized notes as it goes:
- class colors, shaded key terms, and a highlighter for anything the professor says is on the exam
- each lecture says which homework it helps with and jumps to the right section
- explain, diagram or correct any note (it remembers the fix), add a photo of the board, or ask what you missed
- after class you get a summary, a PDF in `~/Desktop/School/<Class>/Notes`, and exam study guides across lectures
- if listening stops, or the mic hears nothing, it alerts you on the Mac and texts you

**Semester Planner** is a Chrome extension. It pulls assignments from Moodle and course websites into one dashboard,
with your classes, to-dos, grades, a gym plan, reminders and calendar export. Open an assignment and the lecture notes
that help with it are right there.
- **Assignment guides:** click **Make guide** next to any assignment and Claude writes a simple step-by-step guide that
  follows the handout: what you're doing, why, exactly how (commands you can copy) and what you should see, step by step.
  It finds the handout on Moodle or the course site, or you upload or paste it. Link your work file and Claude checks
  your progress and answers questions on any step. Guides follow each course's AI rules and don't write graded answers.
- **End-of-semester summaries:** when you start a new semester, the planner records every class (lecture notes,
  assignments, exams, grades, guides) and Claude writes a detailed summary of each one: the topics in order, what each
  exam covered, how it went, and what's worth keeping. Download it as Markdown or save it as a PDF.

The two share data through a small helper inside RecordNotes.app: deadlines said in class reach the planner, a class
reminder starts your notes, and the planner shows which lectures have notes.

## Setting it up

You need:
- a Mac with Google Chrome
- Apple's command line tools (to build the app): run `xcode-select --install` in Terminal if you don't have them
- a Claude account (the notebook runs as your own artifact on claude.ai, and the planner's guides and summaries run
  through Claude Code; both use your Claude plan, with no API key or extra cost)

Setup takes about 15 minutes.

### 1. Get the code

```bash
git clone https://github.com/wmasse/recordnotes.git
```

```bash
cd recordnotes
```

### 2. Make your own copy of the notebook on claude.ai

The notebook page is `recordnotes/lecture-notebook.html`. It has to run as an artifact in your own Claude account, so
your notes are stored with you.

In the Claude desktop app (with Claude Code, which can publish artifacts), open this folder and ask:

> Publish recordnotes/lecture-notebook.html as a new artifact titled "RecordNotes", with the capabilities in
> recordnotes/notebook-capabilities.json, and give me its link.

The capabilities are: database (your notes), dictation (live listening), downloads (PDFs), Claude calls with images,
and your user id. Copy the link it gives you: it looks like `https://claude.ai/artifact/AbC123…`.

### 3. Build and install RecordNotes

```bash
./setup.sh https://claude.ai/artifact/YOUR-LINK
```

This saves your link, builds `RecordNotes.app`, installs it in `/Applications`, and adds it to the Dock. It then
offers to install [Claude Code](https://claude.com/claude-code) and sign it in to your Claude account (press Enter
twice; your browser opens to sign in). The planner's guides and summaries use it. If it's already set up, it just
says so.

### 4. Open RecordNotes

1. Click RecordNotes in the Dock. It opens the notebook in its own Chrome window, separate from your everyday Chrome.
2. Sign in to claude.ai in that window.
3. Allow what macOS asks for:
   - **Microphone**, for the page and for RecordNotes itself (it checks the level so it can tell you when it hears nothing)
   - **Messages**, only if you set up text alerts
   - **Downloads**, so the filer can turn each day's notes into a PDF
4. When it offers text alerts, enter your phone number (or your iMessage email). You get a test text.
5. Start listening for a few seconds. A mic icon with level bars appears in the menu bar; click it to see which mic is in use.

### 5. Add Semester Planner (optional)

1. In your everyday Chrome, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and choose
   the `semester-planner` folder.
2. Pin it and open it from the toolbar. Sign in to Moodle in Chrome, then click **Sync now**.
   Assignment guides, semester summaries and course-site reading run on your Claude subscription through Claude Code
   (set up by `setup.sh`). If anything is missing, the planner's dashboard shows a card with the one command to paste
   in Terminal and a **Check again** button.
3. Quit RecordNotes and open it again, so it allows the planner to talk to it.
4. Link the notebook: right-click RecordNotes in the Dock, choose **Link with Semester Planner…**, and follow the steps.
   Chrome only allows this by hand: with the RecordNotes window in front, Window → Extensions, turn on Developer mode,
   Load unpacked, and paste the folder path RecordNotes copied for you.

The planner's Moodle sync and class-time lookup are written for Wesleyan (wesmoodle and WesMaps). At another school,
change those addresses in `semester-planner/src/sync.js` and `semester-planner/manifest.json`; everything else works
as is.

### Updating

```bash
git pull
```

```bash
./setup.sh
```

With no link, `setup.sh` rebuilds with the one you saved. Then reload Semester Planner on `chrome://extensions`
(it also reloads itself the next time you open it after an update that changes its permissions).

### The Dock menu

Right-click RecordNotes in the Dock for: your microphone, text alerts, the planner link, **Open Semester Planner**,
**Assignments and Guides**, **Semester Summaries**, the voice memo inbox, and **Show Notes Backups**.

## Recorded class on your phone

No Mac in class? Record a voice memo on your phone, then either:
- **Paste the transcript.** In Voice Memos, open the recording, tap the transcript button, select all and copy. In the
  notebook (on your Mac, or claude.ai on your phone), click **Import recording**, paste it, pick the class and the day,
  and click **Make notes**. Caption files (.txt, .srt, .vtt) work too.
- **Send the audio.** In Voice Memos, Share › Save to Files › iCloud Drive › **RecordNotes Inbox**. While RecordNotes
  is open on your Mac, it transcribes the memo on the Mac itself (Apple's on-device speech model, nothing uploaded),
  then the notebook asks which class it was (guessing from your planner's class times) and makes that day's notes.
  Done memos move to RecordNotes Inbox › Imported. Dock menu › **Open Voice Memo Inbox** shows the folder.

Either way you get the same notes as recording live: written a few minutes at a time, then polished, summarized and
saved as that day's PDF.

## Recording with the lid closed

With the lid closed, a MacBook's built-in mic is switched off in hardware, so the Mac hears silence. To record anyway:
- keep the Mac awake with a closed lid (for example Amphetamine with closed-display mode), and
- pick another mic in System Settings → Sound → Input: your iPhone (Continuity), AirPods, or a wired or USB mic.

RecordNotes warns you if the lid is closed on the built-in mic, and texts you if the mic hears nothing for 2 minutes.

## Where your data lives

- Notes: in your notebook artifact's storage on claude.ai, under your account
- A full backup of your notes on your Mac, made each time you finish a lecture (when its PDF is saved): every lecture
  with its transcript, your classes and imported materials, in `~/Library/Application Support/RecordNotes/backups/`
  (Dock menu › **Show Notes Backups**). Only the newest copy is kept: an older one is deleted once a newer copy has
  every lecture it had.
- PDFs: `~/Desktop/School/<Class>/Notes`
- Shared planner and notebook data: `~/Library/Application Support/RecordNotes/bridge/`
- Planner data, guides and semester summaries: Chrome's local storage for the extension (Settings → Backup exports
  the planner data; each summary downloads as Markdown)
- Claude: no API key is stored. Guides, summaries and course-site reading go through Claude Code on your Mac, signed
  in with your own Claude account (they count toward your plan's usage)
- Your phone number for text alerts: `~/Library/Application Support/RecordNotes/config.json`

The bridge only answers your own notebook page (the link you gave `setup.sh`).

## Troubleshooting

- **"RecordNotes needs your notebook link"**: run `./setup.sh` with your notebook link.
- **The planner says it can't reach RecordNotes**: quit and reopen RecordNotes after loading the planner, then reload the
  planner on `chrome://extensions`.
- **"not the RecordNotes notebook"**: your notebook may open under a second link (for example a `claude.ai/desktop/artifact/…`
  address with a long id). Run `./setup.sh` with both: `./setup.sh LINK1 LINK2`.
- **No PDFs**: allow RecordNotes to read Downloads (System Settings → Privacy & Security → Files and Folders).
- **A guide or summary says Claude Code isn't signed in**: in Terminal, run `claude auth login --claudeai`, then
  planner Settings → Claude → **Check**.
- **"You've reached your Claude plan's usage limit"**: wait for it to reset, then click the button again; nothing is lost.
- **A guide says "No handout found"**: click **Add the handout** to upload the PDF, or paste its text, then make the guide.
- **The menu bar meter says "no mic access"**: allow RecordNotes in System Settings → Privacy & Security → Microphone.
  Each rebuild may ask again.

## What's in here

| Path | What it is |
|---|---|
| `recordnotes/RecordNotesApp.swift` | The Mac app: its own Chrome window, mic and level checks, alerts, the PDF filer, the planner link |
| `recordnotes/lecture-notebook.html` | The notebook page (your claude.ai artifact) |
| `recordnotes/RNTranscribe.swift` | Transcribes voice memos from RecordNotes Inbox on your Mac (on-device) |
| `recordnotes/bridge/` | The helper (native messaging host) and the small extension that connect the notebook and the planner |
| `recordnotes/filer.sh` | Turns each day's notes into PDFs in your class folders |
| `semester-planner/` | The Chrome extension (`guide.html`: assignment guides, `summary.html`: semester summaries) |
| `docs/` | The video page |
| `setup.sh` | Saves your notebook link and builds the app |
