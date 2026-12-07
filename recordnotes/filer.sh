#!/bin/bash
# RecordNotes filer. Runs in the background while RecordNotes is open.
# Picks up the day's notes that RecordNotes saves to Downloads
# (RecordNotes__<Class>__<YYYY-MM-DD>.html), turns them into a PDF with Chrome,
# and files it as  ~/Desktop/School/<Class>/Notes/<Class> <YYYY-MM-DD>.pdf
# (replacing that day's earlier copy). Stops a minute after Chrome quits.
#
# Testing overrides: RN_DOWNLOADS, RN_SCHOOL, RN_ONCE=1 (process once and exit).

DL="${RN_DOWNLOADS:-$HOME/Downloads}"
SCHOOL="${RN_SCHOOL:-$HOME/Desktop/School}"
SUP="$HOME/Library/Application Support/RecordNotes"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
[ -x "$CHROME" ] || CHROME="$HOME/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
LOG="$SUP/filer.log"
HERE="$(cd "$(dirname "$0")" && pwd)"
LOCK="$SUP/filer.pid"
mkdir -p "$SUP"

if [ -z "$RN_ONCE" ]; then
  if [ -f "$LOCK" ] && kill -0 "$(cat "$LOCK")" 2>/dev/null; then exit 0; fi
  echo $$ > "$LOCK"
  trap 'rm -f "$LOCK"' EXIT
fi

log(){ echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >> "$LOG"; }
lower(){ printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

file_one(){
  local f="$1" name rest cls day ext dir out b open="" title from
  name="$(basename "$f")"
  # "__open" marks a save you clicked yourself: open the PDF in Preview when it's ready.
  case "$name" in *__open*) open=1 ;; esac
  rest="${name#RecordNotes__}"
  cls="${rest%%__*}"
  day="$(printf '%s' "$rest" | grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}' | head -1)"
  ext="${name##*.}"
  if [ -z "$cls" ] || [ -z "$day" ]; then return; fi
  # Which document: the day's study notes, the full explanation, or an exam guide over a date range.
  title="$day"
  case "$name" in
    *__full*) title="$day - Full explanation" ;;
    *__guide-*)
      from="$(printf '%s' "$name" | grep -oE '__guide-[0-9]{4}-[0-9]{2}-[0-9]{2}' | grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}')"
      if [ "$from" = "$day" ]; then title="Study guide $day"; else title="Study guide $from to $day"; fi ;;
  esac

  # Use an existing class folder in School when the name matches (ignoring case).
  dir=""
  for d in "$SCHOOL"/*/; do
    [ -d "$d" ] || continue
    b="$(basename "$d")"
    if [ "$(lower "$b")" = "$(lower "$cls")" ]; then dir="$SCHOOL/$b"; cls="$b"; break; fi
  done
  [ -n "$dir" ] || dir="$SCHOOL/$cls"
  out="$dir/Notes"
  mkdir -p "$out" || { log "can't create $out"; return; }

  if [ "$ext" = "html" ] && [ -x "$CHROME" ]; then
    local work="$SUP/work"
    rm -rf "$work"; mkdir -p "$work"
    cp "$f" "$work/notes.html"
    "$CHROME" --headless=new --disable-gpu --no-first-run --no-default-browser-check \
      --user-data-dir="$work/profile" --no-pdf-header-footer \
      --print-to-pdf="$work/notes.pdf" "file://$work/notes.html" >/dev/null 2>&1
    if [ -s "$work/notes.pdf" ]; then
      mv -f "$work/notes.pdf" "$out/$cls $title.pdf" && rm -f "$f"
      log "filed $out/$cls $title.pdf"
      # Compile the Rust code samples (needs Rust installed); leave a note next to the PDF if any don't build.
      check="$out/$cls $title - code check.txt"
      if [ -f "$HERE/codecheck.py" ] && command -v python3 >/dev/null 2>&1; then
        report="$(python3 -I "$HERE/codecheck.py" "$work/notes.html" 2>/dev/null)"
        if [ -n "$report" ]; then
          printf '%s\n' "$report" > "$check"; log "code check: problems, see $check"
          osascript -e "display notification \"Some code in $cls $title.pdf didn't compile. See the code check file next to it.\" with title \"RecordNotes\"" >/dev/null 2>&1
        else rm -f "$check"; fi
      fi
      if [ -n "$open" ]; then open -a Preview "$out/$cls $title.pdf"
      else osascript -e "display notification \"Saved $cls $title.pdf in School › $cls › Notes\" with title \"RecordNotes\"" >/dev/null 2>&1; fi
    else
      mv -f "$f" "$out/$cls $title.html"
      log "PDF failed; kept the page as $out/$cls $title.html"
    fi
    rm -rf "$work"
  else
    mv -f "$f" "$out/$cls $title.$ext"
    log "filed $out/$cls $title.$ext"
  fi
}

idle=0
warned=0
while true; do
  if ! ls "$DL" >/dev/null 2>&1; then
    [ "$warned" = 1 ] || log "can't read $DL (macOS privacy permission for RecordNotes?)"; warned=1
  fi
  # Oldest first, so a newer save of the same day wins.
  while IFS= read -r f; do
    [ -n "$f" ] && [ -f "$f" ] || continue
    case "$f" in *.crdownload|*.download|*.part) continue ;; esac
    file_one "$f"
  done < <(ls -1tr "$DL"/RecordNotes__* 2>/dev/null)

  [ -n "$RN_ONCE" ] && break
  if pgrep -x "Google Chrome" >/dev/null; then idle=0; else idle=$((idle + 3)); fi
  [ "$idle" -ge 60 ] && break
  sleep 3
done
