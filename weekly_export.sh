#!/bin/bash
#
# Erin and Jim's Excel copies, every Monday at 9am on Sarge's Mac (Sarge, 2026-12-29; monthly and by
# hand before): builds them with export_workbooks.py and updates the shared "Black Bear data" Drive folder
# (drive_copy.py; needs the Google Drive app signed in to Sarge's Gmail). Nothing is left in Downloads,
# unless Drive cannot be updated: then the folder is built there and opened in Finder to drag in by hand.
#
# Only what is new moves (Sarge, 2026-12-29): the private backup is kept in ~/Library and each week
# fetches just its changes, and only new photos go to Drive. Every FRESH_DAYS it is copied again from scratch.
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
REPO="${BB_REPO:-https://github.com/burnssargent-eng/blackbear_dashboard.git}"   # BB_REPO: to test a branch
BACKUP_REPO=https://github.com/burnssargent-eng/blackbear-backup.git
KEPT="$HOME_DIR/backup"            # PRIVATE: addresses and phones, like the export itself
STAMP="$HOME_DIR/backup-copied"    # its date is the last full copy
FRESH_DAYS=60
OUT="$HOME/Downloads/BlackBear-data"
export PATH="/opt/homebrew/bin:/opt/homebrew/Caskroom/miniconda/base/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export GIT_TERMINAL_PROMPT=0   # a lost GitHub sign-in fails, never waits for a password

notify() { osascript -e "display notification \"$1\" with title \"Black Bear weekly export\"" >/dev/null 2>&1; }

# The kept copy of the backup, brought up to date: its changes only, or a full copy when it is missing,
# FRESH_DAYS old, or will not update. A failed full copy leaves the old one alone and fails the run.
refresh_backup() {
  if [ -d "$KEPT/.git" ] && [ -n "$(find "$STAMP" -mtime -"$FRESH_DAYS" 2>/dev/null)" ]; then
    if git -C "$KEPT" fetch -q --depth 1 origin && git -C "$KEPT" reset -q --hard FETCH_HEAD \
       && git -C "$KEPT" clean -qfd; then
      git -C "$KEPT" reflog expire --expire=now --all; git -C "$KEPT" gc -q --prune=now
      echo "Backup: changes only"; return 0
    fi
    echo "Backup: the kept copy would not update"
  fi
  rm -rf "$KEPT.new"
  git clone -q --depth 1 "$BACKUP_REPO" "$KEPT.new" || return 1
  rm -rf "$KEPT" && mv "$KEPT.new" "$KEPT" && chmod 700 "$KEPT" && touch "$STAMP" && echo "Backup: full copy"
}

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
    rm -rf "$KEPT" "$STAMP"
    echo "Removed, with the kept copy of the backup. Exported folders and Drive are untouched."
    exit 0 ;;
esac

echo "== $(date '+%Y-%m-%d %H:%M') weekly export"
PY=""
for p in $(which -a python3); do "$p" -c "import openpyxl" 2>/dev/null && { PY="$p"; break; }; done
TMP=$(mktemp -d) || exit 1
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$HOME_DIR"
failed() { notify "It failed. Ask Claude to read the weekly export log."; echo "FAILED: $1"; exit 1; }
[ -n "$PY" ] || failed "no python3 with openpyxl"
refresh_backup || failed "could not copy the backup"
git clone -q --depth 1 "$REPO" "$TMP/site" || failed "could not copy the dashboard"

# Builds into $1; DIR is the folder as the export names it (macOS keeps ls and find out of Downloads here).
export_to() {
  "$PY" "$TMP/site/export_workbooks.py" --backup "$KEPT" --out "$1" > "$TMP/said" || return 1
  DIR=$(sed -n 's/^Wrote //p' "$TMP/said" | head -1)
  [ -n "$DIR" ]
}

export_to "$TMP/out" || failed "the export"
grep -v '^Wrote ' "$TMP/said"
pgrep -xq "Google Drive" || { open -ga "Google Drive" 2>/dev/null && sleep 20; }   # it does the uploading
"$PY" "$TMP/site/drive_copy.py" "$DIR"
DRIVE=$?
if [ $DRIVE -eq 0 ]; then
  notify "The Black Bear data folder in Drive is up to date."
  echo "ok"
  exit 0
fi
export_to "$OUT" || failed "the export into Downloads"
notify "Drive was not updated. Drag $(basename "$DIR") into the Black Bear data folder yourself."
open -R "$DIR" || echo "(could not open Finder)"
echo "DRIVE NOT UPDATED: $DIR"
exit $DRIVE
