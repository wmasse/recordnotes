# Semester Planner link

Lets the RecordNotes notebook and the Semester Planner extension share data.

```
Semester Planner (everyday Chrome) ─┐                         ┌─ RecordNotes Bridge extension ─ notebook page
                                    ├─ rn-bridge (native host) ┤   (RecordNotes' own Chrome)    (claude.ai artifact)
                                    │   ~/Library/Application Support/RecordNotes/bridge/*.json
                                    │   + lists PDFs in ~/Desktop/School/<Class>/Notes
```

- `RNBridgeHost.swift` → `RecordNotes.app/Contents/MacOS/rn-bridge`. Native messaging host `com.recordnotes.bridge`.
  RecordNotes registers it at every launch (for the planner's id and the bridge extension's id) in both
  Chrome's own NativeMessagingHosts folder and the one inside RecordNotes' Chrome profile.
- `extension/` → the RecordNotes Bridge extension (fixed id `mimhnpomnofpmncjdodbbmdjdghglpek` from its `key`).
  Loaded once in RecordNotes' window: Dock menu → Link with Semester Planner…. It only answers the RecordNotes notebook.
- `notebook-edits.py` → the changes made to `lecture-notebook.html` for this (also what was sent to the live artifact).

Data: `planner.json` (semester, courses, class times, deadlines, class↔course links), `notebook.json`
(per lecture: title, summary, to-dos, exam mentions, dated tasks; whether you're recording), `pending.json`
(a class a planner reminder asked to start notes for).
