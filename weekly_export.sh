#!/bin/bash
#
# Erin and Jim's Excel copies, every Monday at 9am on Sarge's Mac (Sarge, 2026-12-29; monthly and by
# hand before). Builds ~/Downloads/BlackBear-data/<date>/ with export_workbooks.py, then
# updates the workbooks and photos in the shared "Black Bear data" Drive folder (drive_copy.py; needs the
# Google Drive app signed in to Sarge's Gmail). If Drive is not there, it opens the folder in Finder to
# drag in by hand, as before.
#
#   bash weekly_export.sh --install     put the job on this Mac (again after changing this file)
#   bash weekly_export.sh --uninstall   take it off
#   bash weekly_export.sh               build now
#
# Asleep at 9: it runs on wake. Off: it waits for the next Monday. The script's installed copy and its
# log live in ~/Library, because macOS keeps background jobs out of Downloads for those. It runs
# main's export_workbooks.py from a fresh copy, so an old or half-edited checkout never matters.
# The log holds counts only.

set -u
LABEL=com.sargentburns.blackbear.weekly-export
HOME_DIR="$HOME/Library/Application Support/BlackBear"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/blackbear-weekly-export.log"
REPO=https://github.com/burnssargent-eng/blackbear_dashboard.git
OUT="$HOME/Downloads/BlackBear-data"
export PATH="/opt/homebrew/bin:/opt/homebrew/Caskroom/miniconda/base/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export GIT_TERMINAL_PROMPT=0   # a lost GitHub sign-in fails, never waits for a password

notify() { osascript -e "display notification \"$1\" with title \"Black Bear weekly export\"" >/dev/null 2>&1; }

case "${1:-}" in
  --install)
    mkdir -p "$HOME_DIR" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
    cp "$0" "$HOME_DIR/weekly_export.sh"
    cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key><string>$LABEL</string>
    <key>ProgramArguments</key>
    <array>
        <string>/usr/bin/caffeinate</string><string>-is</string>
        <string>/bin/bash</string><string>$HOME_DIR/weekly_export.sh</string>
    </array>
    <key>StartCalendarInterval</key>
    <dict><key>Weekday</key><integer>1</integer><key>Hour</key><integer>9</integer><key>Minute</key><integer>0</integer></dict>
    <key>StandardOutPath</key><string>$LOG</string>
    <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PL
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null
    launchctl bootstrap "gui/$(id -u)" "$PLIST" && echo "Installed: Mondays at 9am. Log: $LOG"
    exit $? ;;
  --uninstall)
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null
    rm -f "$PLIST" "$HOME_DIR/weekly_export.sh"
    echo "Removed. The exported folders are untouched."
    exit 0 ;;
esac

echo "== $(date '+%Y-%m-%d %H:%M') weekly export"
PY=""
for p in $(which -a python3); do "$p" -c "import openpyxl" 2>/dev/null && { PY="$p"; break; }; done
TMP=$(mktemp -d) || exit 1
trap 'rm -rf "$TMP"' EXIT
if [ -z "$PY" ]; then echo "No python3 with openpyxl"; false
else git clone -q --depth 1 "$REPO" "$TMP/site" && "$PY" "$TMP/site/export_workbooks.py" --out "$OUT" > "$TMP/said"; fi
CODE=$?
cat "$TMP/said" 2>/dev/null
# The folder as the export names it: macOS lets Python into Downloads in a background job, not ls or find.
DIR=$(sed -n 's/^Wrote //p' "$TMP/said" 2>/dev/null | head -1)
if [ $CODE -ne 0 ] || [ -z "$DIR" ]; then
  notify "It failed. Ask Claude to read the weekly export log."
  echo "FAILED"; exit 1
fi
echo "ok: $DIR"
pgrep -xq "Google Drive" || { open -ga "Google Drive" 2>/dev/null && sleep 20; }   # it does the uploading
"$PY" "$TMP/site/drive_copy.py" "$DIR"
DRIVE=$?
if [ $DRIVE -eq 0 ]; then
  notify "The Black Bear data folder in Drive is up to date."
  exit 0
fi
notify "Drive was not updated. Drag $(basename "$DIR") into the Black Bear data folder yourself."
open -R "$DIR" || echo "(could not open Finder)"
echo "DRIVE NOT UPDATED"
exit $DRIVE
