#!/bin/zsh

# Keeps BetterTouchTool running only in the macOS account that's on screen. With fast user switching
# the account in the background keeps its BTT, whose keyboard tap still sees the keys typed in the
# account on screen and fires triggers for its own front app: with Claude in front there, the
# "Claude Enter swap" preset turned every Return typed in the other account into Shift+Return.
#
# Every second it checks which account owns the screen (/dev/console), with zsh builtins so nothing
# is spawned. When another account takes it, BTT quits; when this account is back, BTT starts.
# launchd runs it all the time (launchd/com.igorkrupenja.dotfiles.btt-session.plist), logging each
# quit and start to ~/Library/Logs/btt-session.log.

zmodload zsh/stat zsh/zselect

# As its account leaves the screen, BTT switches itself off for all apps and saves that, to switch
# back on when the account returns. Quit in between, it never sees the return and would start
# switched off. So the flag (disableBTT in the Global app's settings, in every preset) is cleared in
# BTT's database first. A BTT switched off by hand comes back on too.
start_btt() {
  local db on=0
  db="$HOME/Library/Application Support/BetterTouchTool/$(defaults read com.hegenberg.BetterTouchTool BTTLastSuccessfullyOpenedDataStore)"
  if [[ -f $db ]]; then
    on=$(sqlite3 "$db" "
      UPDATE ZBTTBASEENTITY SET ZDISABLEBTT1 = 0, Z_OPT = Z_OPT + 1
      WHERE ZDISABLEBTT1 = 1
        AND Z_ENT = (SELECT Z_ENT FROM Z_PRIMARYKEY WHERE Z_NAME = 'AppSpecificSettings')
        AND ZBELONGSTOAPP IN (SELECT Z_PK FROM ZBTTBASEENTITY WHERE ZBUNDLEIDENTIFIER = 'BT.G');
      SELECT changes()")
  fi
  open -gb com.hegenberg.BetterTouchTool
  if (( on )); then
    print -P "%D{%F %T} started BTT, switched back on for all apps"
  else
    print -P "%D{%F %T} started BTT"
  fi
}

# BTTRelaunch goes first, or it brings BTT back
quit_btt() {
  pkill -xu $UID BTTRelaunch
  if pkill -xu $UID BetterTouchTool; then
    print -P "%D{%F %T} quit BTT, uid $1 has the screen"
  fi
}

last=$UID
while true; do
  zselect -t 100
  zstat -A owner +uid /dev/console || continue
  if [[ ${owner[1]} == "$last" ]]; then continue; fi
  last=${owner[1]}
  if [[ $last == "$UID" ]]; then
    pgrep -qxu $UID BetterTouchTool || start_btt
  else
    quit_btt $last
  fi
done
