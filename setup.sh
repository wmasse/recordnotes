#!/bin/bash
# One-time setup on a Mac: saves your notebook's link, then builds RecordNotes and installs it in /Applications.
#   ./setup.sh https://claude.ai/artifact/XXXXXXXX  [the same notebook's other link or id, if it has one]
# Run it again after `git pull` to rebuild with the newest code.
set -euo pipefail
cd "$(dirname "$0")"

if [ $# -lt 1 ]; then
  if [ -f recordnotes/notebook-url.txt ]; then set -- $(cat recordnotes/notebook-url.txt)   # rebuild with the saved link
  else sed -n '2,4p' "$0"; exit 1; fi
fi

ids=()
for a in "$@"; do
  id="${a##*/artifact/}"; id="${id%%[/?#]*}"
  if ! [[ "$id" =~ ^[A-Za-z0-9-]{8,}$ ]]; then echo "That doesn't look like a claude.ai artifact link: $a" >&2; exit 1; fi
  ids+=("$id")
done

if [ ! -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ] && [ ! -x "$HOME/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]; then
  echo "Install Google Chrome first: https://www.google.com/chrome/" >&2; exit 1
fi
if ! command -v swiftc >/dev/null 2>&1; then
  echo "Install Apple's command line tools first (run: xcode-select --install), then run this again." >&2; exit 1
fi

list=$(printf '"%s", ' "${ids[@]}"); json="{\"notebookIds\": [${list%, }]}"
echo "https://claude.ai/artifact/${ids[0]}" > recordnotes/notebook-url.txt
echo "$json" > recordnotes/bridge/extension/rn-config.json
echo "$json" > semester-planner/rn-config.json
echo "Notebook: https://claude.ai/artifact/${ids[0]}"

./recordnotes/build-app.sh

cat <<EOF

RecordNotes is installed. Next:
  1. Open RecordNotes (it's in the Dock), sign in to claude.ai in its window, and allow the microphone.
  2. For the planner: load the semester-planner folder in Chrome (chrome://extensions > Load unpacked),
     then quit and reopen RecordNotes and choose "Link with Semester Planner…" from its Dock menu.
If you loaded Semester Planner before running this, reload it on chrome://extensions so it reads your notebook link.
EOF
