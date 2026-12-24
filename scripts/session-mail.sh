#!/bin/sh
# Messages from cloud sessions to a session on another machine, carried by GitHub.
#   sh scripts/session-mail.sh send "one-line message"   commit it to this branch and push
#   sh scripts/session-mail.sh watch [seconds]           wait for new messages, print them, exit
# A message is a "To-Mini:" line at the end of a commit message. Watch reads every branch on
# origin, shows each message once per clone, and also finds ones sent while nothing was watching
# (up to 7 days back). Watch exits 0 with messages or after the time limit (default 6600 s),
# and 1 if GitHub stays unreachable.
set -u
usage() { sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }

send() {
  text=$(printf '%s' "$1" | tr '\r\n' '  ')
  [ -n "$(printf '%s' "$text" | tr -d ' ')" ] || usage
  branch=$(git symbolic-ref --quiet --short HEAD) || { echo "Not on a branch; nothing sent." >&2; exit 1; }
  case $branch in main|master) echo "On $branch; switch to a working branch first. Nothing sent." >&2; exit 1;; esac
  # --only with no paths leaves anything already staged out of this commit.
  git commit -q --only --allow-empty -m "Message to mini" \
    -m "To-Mini: [$branch $(date -u +%Y-%m-%dT%H:%M:%SZ)] $text" || exit 1
  for wait in 2 4 8 16 0; do
    if git push -q -u origin "$branch"; then echo "Sent on $branch."; exit 0; fi
    [ "$wait" = 0 ] || sleep "$wait"
  done
  echo "NOT sent: the push failed. The message is committed here; push $branch to send it." >&2
  exit 1
}

watch() {
  limit=${1:-6600}
  case $limit in *[!0-9]*) usage;; esac
  every=${SESSION_MAIL_EVERY:-20}
  seen=$(git rev-parse --git-common-dir)/session-mail-seen
  touch "$seen" || exit 1
  end=$(($(date +%s) + limit)); fails=0
  while :; do
    if git fetch -q --no-tags --prune origin '+refs/heads/*:refs/session-mail/*'; then
      fails=0
      new=$(git log --glob='refs/session-mail/*' --since=7.days --reverse \
        --format='%(trailers:key=To-Mini,valueonly,unfold)' | sed '/^ *$/d' | awk '!a[$0]++' | grep -vxFf "$seen")
      if [ -n "$new" ]; then
        printf '%s\n' "$new"
        printf '%s\n' "$new" >> "$seen"
        exit 0
      fi
    else
      fails=$((fails + 1))
      [ "$fails" -lt 15 ] || { echo "Stopped: GitHub could not be reached $fails times in a row." >&2; exit 1; }
    fi
    [ "$(date +%s)" -lt "$end" ] || { echo "No messages. Start the watch again to keep waiting."; exit 0; }
    sleep "$every"
  done
}

case ${1:-} in
  send) [ $# -eq 2 ] || usage; send "$2";;
  watch) [ $# -le 2 ] || usage; watch "${2:-}";;
  *) usage;;
esac
