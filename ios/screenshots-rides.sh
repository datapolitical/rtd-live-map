#!/bin/bash
# Builds the Debug app, launches it on an iPhone simulator with made-up rides and trips, and saves screenshots of the
# rides screens, the Live Activity views and a predicted trip on opening, in light and dark.
# Nothing here reads a real ride: the rides are made up in RTDLiveMap/Rides/DebugGallery.swift.
# Usage: ios/screenshots-rides.sh OUTPUT_FOLDER
set -euo pipefail
cd "$(dirname "$0")"
out="${1:?Give a folder for the screenshots}"
mkdir -p "$out"
export PREFER_NAME="${PREFER_NAME:-iPhone 17 Pro}"
udid="$(bash ./pick-simulator.sh)"
bundle=com.chrisfnicholson.RTDLiveMap
work="$(mktemp -d "${TMPDIR:-/tmp}/screenshots-rides.XXXXXXXX")"

xcodebuild -project RTDLiveMap.xcodeproj -scheme RTDLiveMap -configuration Debug \
  -destination "platform=iOS Simulator,id=$udid" -derivedDataPath "$work/build" \
  CODE_SIGNING_ALLOWED=NO build
app="$work/build/Build/Products/Debug-iphonesimulator/RTDLiveMap.app"
test -d "$app"

xcrun simctl boot "$udid" 2>/dev/null || true
xcrun simctl bootstatus "$udid" -b
xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100 \
  --cellularMode active --cellularBars 4 --wifiBars 3 || true
xcrun simctl uninstall "$udid" "$bundle" 2>/dev/null || true
xcrun simctl install "$udid" "$app"

# shoot NAME MODE SECONDS [launch arguments...]
shoot() {
  local name="$1" mode="$2" wait="$3"
  shift 3
  xcrun simctl ui "$udid" appearance "$mode"
  xcrun simctl terminate "$udid" "$bundle" 2>/dev/null || true
  xcrun simctl launch "$udid" "$bundle" "$@" >/dev/null
  sleep "$wait"
  xcrun simctl io "$udid" screenshot "$out/$name-$mode.png"
}

for mode in light dark; do
  # Screens that need no map tiles settle quickly.
  shoot 1-live-activity "$mode" 4 -SampleScreen liveactivity
  shoot 1b-live-activity-words "$mode" 4 -SampleScreen liveactivity2
  shoot 1c-live-activity-more "$mode" 4 -SampleScreen liveactivity3
  shoot 1d-live-activity-island "$mode" 4 -SampleScreen liveactivity4
  shoot 2-calendar "$mode" 4 -SampleScreen calendar
  shoot 3-day "$mode" 4 -SampleScreen day
  shoot 4-statistics "$mode" "${SETTLE_SECONDS:-10}" -SampleScreen stats
  shoot 5-alert-settings "$mode" 4 -SampleScreen alerts
  # The trips the app will check for alerts and when (three made-up trips, then none), the page opened on that list.
  shoot 5g-trip-alert-list "$mode" 5 -SampleScreen tripalerts
  shoot 5h-trip-alert-list-empty "$mode" 5 -SampleScreen tripalertsempty
  # Bringing in a ride list: what the file holds before anything is added, and a day of imported rides.
  shoot 5b-import-preview "$mode" 4 -SampleScreen import
  shoot 5c-import-day "$mode" 4 -SampleScreen importday
  # The Import ride history section on the Trip suggestions and alerts page (with rides imported), and the file format sheet.
  shoot 5d-import-settings "$mode" 4 -SampleScreen importsettings
  shoot 5e-import-format "$mode" 4 -SampleScreen importformat
  # The same section at a large text size, to see the label and the info button still fit.
  xcrun simctl ui "$udid" content_size accessibility-large
  shoot 5f-import-settings-large "$mode" 4 -SampleScreen importsettings
  xcrun simctl ui "$udid" content_size large
  # The map opening on a likely trip, and a vehicle's card with its ride row.
  shoot 6-predicted-trip "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleRides
  shoot 7-vehicle-card "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleRides -SampleSelect 6142 -SampleCardOpen
  shoot 8-vehicle-card-stop "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleRides -SampleSelect 6142 -SamplePickStop 10
  # "Will I make my connection?": the line in the search, which bus you are on, which one to catch, and the card that follows
  # both in each state (the map shows only the two buses and the stop). The made-up answers are in Connection/ConnectionSamples.swift.
  shoot 9-connection-search "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleFind " "
  shoot 9b-connection-mine "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleRider colfax -SampleConnection mine
  shoot 9c-connection-pick "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleConnection pick
  shoot 9d-connection-plenty "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleConnection plenty
  shoot 9e-connection-doubt "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleConnection doubt
  shoot 9f-connection-there "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleConnection there
  shoot 9g-connection-left "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleConnection left
  shoot 9j-connection-lock "$mode" 4 -SampleScreen connectionlock
  shoot 9k-connection-lock-more "$mode" 4 -SampleScreen connectionlock2
  shoot 9l-connection-island "$mode" 4 -SampleScreen connectionisland
  # The followed card at the largest text size the accessibility settings offer. The panel scrolls there; the sample lets it
  # take more of the screen (-SampleTallPanel) so that the buttons at its foot ("Next 20") are in the picture.
  xcrun simctl ui "$udid" content_size accessibility-extra-extra-extra-large
  shoot 9h-connection-plenty-largest "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleConnection plenty -SampleTallPanel
  shoot 9i-connection-doubt-largest "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleConnection doubt -SampleTallPanel
  # The same two scrolled to the foot of the panel (-SampleScrollToEnd), where the "Next 20" button is.
  shoot 9m-connection-plenty-largest-foot "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleConnection plenty -SampleTallPanel -SampleScrollToEnd
  shoot 9n-connection-doubt-largest-foot "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleConnection doubt -SampleTallPanel -SampleScrollToEnd
  xcrun simctl ui "$udid" content_size large
  # Calendar trips: the banner over the map (live, scheduled, can't make it in time), the trip detail and the settings screen
  # (on, and with calendar access refused). The made-up event and answers are in Meetings/MeetingSamples.swift.
  shoot 10-meeting-live "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleMeeting live
  shoot 10b-meeting-scheduled "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleMeeting scheduled
  shoot 10c-meeting-detail "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleMeeting detail
  shoot 10d-meeting-late "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleMeeting late
  shoot 10e-meeting-settings "$mode" 5 -SampleMeetingScreen settings
  shoot 10f-meeting-refused "$mode" 5 -SampleMeetingScreen refused
  xcrun simctl ui "$udid" content_size accessibility-extra-extra-extra-large
  shoot 10g-meeting-live-largest "$mode" "${SETTLE_SECONDS:-12}" -SampleFleet -SampleMeeting live
  shoot 10h-meeting-settings-largest "$mode" 5 -SampleMeetingScreen settings
  xcrun simctl ui "$udid" content_size large
done
xcrun simctl terminate "$udid" "$bundle" 2>/dev/null || true

# Calendar trips, background refresh, closed launch. The app is started with no one at it, and the refresh the system would run
# is run straight from launch, before any scene or view exists (-MeetingClosedLaunch; MeetingClosedLaunch in
# Meetings/MeetingSamples.swift). Two runs: one that finishes, and one whose time is "up" at once (-MeetingExpire). Each must
# complete its task exactly once, the app must still be running, and no new crash report for it may appear. What the system
# wrote is kept in closed-launch/ whether this passes or not, as the lock-screen checks keep theirs. A refresh started by iOS
# itself cannot be run on a simulator; that part is not covered here.
echo "== closed launch"
closed="$out/closed-launch"
mkdir -p "$closed/new-reports"
reports() {
  find "$HOME/Library/Logs/DiagnosticReports" /Library/Logs/DiagnosticReports -type f -iname 'RTDLiveMap*' 2>/dev/null | sort || true
}
reports > "$closed/reports-before.txt"
failed=0
for scenario in finish expire; do
  extra=()
  [[ "$scenario" == expire ]] && extra=(-MeetingExpire)
  xcrun simctl terminate "$udid" "$bundle" 2>/dev/null || true
  data="$(xcrun simctl get_app_container "$udid" "$bundle" data)"
  rm -f "$data/Library/Caches/meeting-closed-launch.json"
  xcrun simctl launch "$udid" "$bundle" -SampleFleet -MeetingClosedLaunch ${extra[@]+"${extra[@]}"} > "$closed/launch-$scenario.txt" 2>&1 || true
  for _ in $(seq 1 25); do
    [[ -f "$data/Library/Caches/meeting-closed-launch.json" ]] && break
    sleep 1
  done
  if [[ -f "$data/Library/Caches/meeting-closed-launch.json" ]]; then
    cp "$data/Library/Caches/meeting-closed-launch.json" "$closed/report-$scenario.json"
  else
    echo "closed launch ($scenario): the app wrote no report" | tee -a "$closed/failures.txt"
    failed=1
  fi
  xcrun simctl spawn "$udid" launchctl list 2>/dev/null | grep "UIKitApplication:$bundle" > "$closed/running-$scenario.txt" || true
  if [[ ! -s "$closed/running-$scenario.txt" ]]; then
    echo "closed launch ($scenario): the app is not running after the refresh" | tee -a "$closed/failures.txt"
    failed=1
  fi
  if [[ -f "$closed/report-$scenario.json" ]]; then
    python3 - "$closed/report-$scenario.json" "$scenario" <<'PY' || { echo "closed launch ($scenario): wrong report" | tee -a "$closed/failures.txt"; failed=1; }
import json, sys
report = json.load(open(sys.argv[1]))
expire = sys.argv[2] == "expire"
print(sys.argv[2], report)
assert report["completions"] == ([False] if expire else [True]), "the task must be completed exactly once"
assert report["expired"] == expire
assert report["workFinished"] is True, "the work must run to its end even after time is up (it is only cancelled)"
assert report["reschedules"] == 1, "the next refresh must be asked for once"
assert report["alertsScheduled"] >= 1, "the plan and its alert must have been made"
PY
  fi
done
sleep 3
reports > "$closed/reports-after.txt"
comm -13 "$closed/reports-before.txt" "$closed/reports-after.txt" > "$closed/reports-new.txt" || true
if [[ -s "$closed/reports-new.txt" ]]; then
  while read -r report; do cp "$report" "$closed/new-reports/" 2>/dev/null || true; done < "$closed/reports-new.txt"
  echo "closed launch: new crash report(s) for the app:" | tee -a "$closed/failures.txt"
  cat "$closed/reports-new.txt" | tee -a "$closed/failures.txt"
  failed=1
fi
xcrun simctl spawn "$udid" log show --last 15m --style compact --info --debug \
  --predicate 'process == "RTDLiveMap" OR process == "ReportCrash"' 2>&1 | head -5000 > "$closed/log.txt" || true
xcrun simctl terminate "$udid" "$bundle" 2>/dev/null || true
if [[ "$failed" != 0 ]]; then
  echo "closed launch: FAILED (see $closed)"
  ls -l "$out" "$closed"
  exit 1
fi
echo "closed launch: passed"
ls -l "$out"
