#!/bin/bash
# The Lock Screen check. Builds the Debug app and a UI test, starts a real Live Activity on an iPhone simulator from
# made-up data, locks the simulator, wakes the Lock Screen and takes a screenshot of it. It reads the words in the
# screenshots and fails when the card is blank or its minutes are wrong. The app's own sample gallery draws the same views
# inside the app, which can look right when the Lock Screen does not; this is the check that looks at the Lock Screen.
#   cards    dark and light; a short and a long destination; late, "Last known", "Scheduled" and a card the app handed to
#            iOS (a clock time, no minutes); the Dynamic Island
#   connection  the card of "Will I make my connection?": plenty of time, in doubt, the other bus has left and
#            "You're there"; dark and light
#   minutes  the screen is turned off for 45 and 150 seconds at a time (and once after the app sent an update), woken,
#            photographed, and the minutes in the picture are compared with the clock. The minutes are plain text: the
#            probe app sends the card again whenever its minute changes, as the app does while it follows in the background
#   silent   the connection card of a made-up pair that the app follows with its own code, with a relay feed that stops
#            answering: the screen goes off and, about three and a half minutes after the card started, the card must say
#            "Not updated" because the app's own code sent it (the probe never sends the card); dark and light
#   dead-connection, dead-ride
#            what the connection card and the followed ride's card say after the app that started them was closed (the
#            card started with a stale date 130 seconds ahead, nothing sends it again), photographed at about 1, 3, 5 and
#            8 minutes; the card must still be current at the first picture and must say it is old at 5 and 8 minutes
#            (five tests in a row, so that an XCTest "the app crashed" that ends one of them does not take the later pictures)
#   all      cards, connection, minutes and silent (the default)
# They are separate jobs in CI because some of them spend most of their time waiting for the screen to be off.
# Nothing here reads a real ride: the rides are made up in RTDLiveMap/Rides/DebugLockCard.swift.
# Usage: ios/lock-screen.sh OUTPUT_FOLDER [cards|connection|minutes|silent|dead-connection|dead-ride|all]
set -uo pipefail
cd "$(dirname "$0")"
out="${1:?Give a folder for the screenshots and the report}"
mode="${2:-all}"
case "$mode" in cards|connection|minutes|silent|dead-connection|dead-ride|all) ;;
  *) echo "mode must be cards, connection, minutes, silent, dead-connection, dead-ride or all"; exit 2;; esac
mkdir -p "$out"
out="$(cd "$out" && pwd)"
export PREFER_NAME="${PREFER_NAME:-iPhone 17 Pro}"
udid="$(bash ./pick-simulator.sh)" || exit 1
work="$(mktemp -d "${TMPDIR:-/tmp}/lock-screen.XXXXXXXX")"
project=(-project RTDLiveMap.xcodeproj -scheme RTDLiveMapLockScreen -configuration Debug
         -destination "platform=iOS Simulator,id=$udid" -derivedDataPath "$work/build")

{
  date
  sw_vers
  xcodebuild -version
  echo "simulator $udid"
  xcrun simctl list devices available | grep -F "$udid"
  xcrun simctl list runtimes
} > "$out/env.txt" 2>&1
cat "$out/env.txt"

xcrun simctl boot "$udid" 2>/dev/null || true
xcrun simctl bootstatus "$udid" -b > /dev/null

# The probe keeps itself running with the screen off the way the app does while it follows a vehicle: coarse background
# location. The simulator gets the permission and a place (the middle of a city, made up) beforehand.
{
  xcrun simctl privacy "$udid" grant location com.chrisfnicholson.RTDLiveMap
  xcrun simctl location "$udid" set 39.7392,-104.9903
} > "$out/privacy.log" 2>&1 || true
cat "$out/privacy.log"

echo "== build"
if ! xcodebuild "${project[@]}" CODE_SIGNING_ALLOWED=NO build-for-testing > "$out/build.log" 2>&1; then
  tail -80 "$out/build.log"
  echo "The app or the tests did not build."
  exit 1
fi

# The tests write their screenshots and notes here (xcodebuild passes TEST_RUNNER_ variables to the test process).
export TEST_RUNNER_LOCKCARD_OUT="$out"

layout_status=0
if [[ "$mode" == cards || "$mode" == all ]]; then
  echo "== layout tests"
  xcodebuild "${project[@]}" -parallel-testing-enabled NO -only-testing:RTDLiveMapTests/LockScreenLayoutTests \
    -resultBundlePath "$out/layout.xcresult" CODE_SIGNING_ALLOWED=NO test-without-building > "$out/layout-test.log" 2>&1
  layout_status=$?
  grep -E "Test Case .*(passed|failed)|error:|XCTAssert" "$out/layout-test.log" | head -40
  echo "layout tests exit status $layout_status"
fi

echo "== lock screen tests"
only=()
if [[ "$mode" == cards || "$mode" == all ]]; then
  only+=(-only-testing:RTDLiveMapLockScreenUITests/LockScreenUITests/testDark
         -only-testing:RTDLiveMapLockScreenUITests/LockScreenUITests/testLight
         -only-testing:RTDLiveMapLockScreenUITests/LockScreenUITests/testIsland)
fi
if [[ "$mode" == connection || "$mode" == all ]]; then
  only+=(-only-testing:RTDLiveMapLockScreenUITests/LockScreenUITests/testConnectionDark
         -only-testing:RTDLiveMapLockScreenUITests/LockScreenUITests/testConnectionLight)
fi
if [[ "$mode" == minutes || "$mode" == all ]]; then
  only+=(-only-testing:RTDLiveMapLockScreenUITests/LockScreenUITests/testMinutesAfterScreenOff)
fi
if [[ "$mode" == silent || "$mode" == all ]]; then
  only+=(-only-testing:RTDLiveMapLockScreenUITests/LockScreenUITests/testConnectionNotUpdatedDark
         -only-testing:RTDLiveMapLockScreenUITests/LockScreenUITests/testConnectionNotUpdatedLight)
fi
# The dead-app checks are five tests each, run in name order (see LockScreenUITests.swift): an XCTest message that the app
# "crashed" ends the test it lands in, and the next one goes on with the pictures.
if [[ "$mode" == dead-connection ]]; then
  for part in 1Start 2Before300 3At300 4Before480 5At480; do
    only+=(-only-testing:RTDLiveMapLockScreenUITests/LockScreenUITests/testDeadAppConnection$part)
  done
fi
if [[ "$mode" == dead-ride ]]; then
  for part in 1Start 2Before300 3At300 4Before480 5At480; do
    only+=(-only-testing:RTDLiveMapLockScreenUITests/LockScreenUITests/testDeadAppRide$part)
  done
fi
touch "$work/marker"
sleep 1
xcodebuild "${project[@]}" -parallel-testing-enabled NO "${only[@]}" \
  -test-timeouts-enabled YES -default-test-execution-time-allowance 900 -maximum-test-execution-time-allowance 1200 \
  -resultBundlePath "$out/ui.xcresult" CODE_SIGNING_ALLOWED=NO test-without-building > "$out/ui-test.log" 2>&1
ui_status=$?
grep -E "Test Case .*(passed|failed)|error:|XCTAssert" "$out/ui-test.log" | head -60
echo "lock screen tests exit status $ui_status"
xcrun simctl io "$udid" screenshot "$out/host-final.png" > /dev/null 2>&1 || true

echo "== what the system kept"
data="$HOME/Library/Developer/CoreSimulator/Devices/$udid/data"
find "$data" -type f -newer "$work/marker" 2>/dev/null | sed "s#^$data/##" | head -5000 > "$out/sim-new-files.txt"
find "$data" -type f \( -iname '*archive*' -o -ipath '*chronod*' \) 2>/dev/null | sed "s#^$data/##" | head -2000 > "$out/sim-chronod-files.txt"
wc -l "$out/sim-new-files.txt" "$out/sim-chronod-files.txt"
# The drawn copies of the Live Activity the system keeps ("activity archives"). The file names carry the card's size and
# contain colons, which an upload refuses, so the copies get plain names.
count=0
while IFS= read -r archive; do
  [[ -n "$archive" ]] || continue
  count=$((count + 1))
  [[ $count -le 40 ]] || break
  safe="$(basename "$archive" | tr -c 'A-Za-z0-9._=+-' '_' | tr ':' '=')"
  cp "$data/$archive" "$out/archive-final-$count-$safe" 2>/dev/null || true
done < <(grep -E '\.activity-archive$' "$out/sim-chronod-files.txt")
echo "copied $count activity archive(s) from the simulator"
xcrun simctl spawn "$udid" log show --last 45m --style compact --info --debug \
  --predicate 'process == "chronod" OR process BEGINSWITH "RTDLiveMapWidgets" OR subsystem == "com.apple.SwiftUI" OR subsystem CONTAINS "ChronoServices" OR subsystem CONTAINS "ActivityKit"' \
  2>&1 | head -40000 > "$out/log-chronod.txt" || true

# Whatever the system wrote about the app's processes, kept whether the checks passed or failed: XCTest has said "the app crashed"
# for an app the test itself had closed minutes before, and with no crash report kept nobody could say what ended the process.
# evidence/ holds: the crash reports on the host and in the simulator (and what the folders held), the reports XCTest put in
# the result bundle, and the system's own lines about the app: its process, who started and ended it, anything that says
# crash, jetsam or termination. All of it is made up of the probe app on a simulator; nothing in it is a real rider's.
echo "== evidence"
evidence="$out/evidence"
mkdir -p "$evidence/host-reports" "$evidence/simulator-reports"
for folder in "$HOME/Library/Logs/DiagnosticReports" "/Library/Logs/DiagnosticReports"; do
  {
    echo "== $folder"
    ls -laR "$folder" 2>&1 | head -400
  } >> "$evidence/host-reports-list.txt"
  find "$folder" -type f \( -iname '*.ips' -o -iname '*.crash' -o -iname '*.diag' -o -iname '*.spin' -o -iname '*.hang' \) \
    \( -newer "$work/marker" -o -iname '*RTDLiveMap*' -o -iname '*ReportCrash*' \) 2>/dev/null | head -60 | while IFS= read -r report; do
    cp "$report" "$evidence/host-reports/$(basename "$report" | tr -c 'A-Za-z0-9._=+-' '_')" 2>/dev/null || true
  done
done
find "$data/Library/Logs" -type f 2>/dev/null | sed "s#^$data/##" | head -400 > "$evidence/simulator-reports-list.txt"
find "$data" -type f \( -iname '*.ips' -o -iname '*.crash' -o -ipath '*CrashReporter*' -o -ipath '*DiagnosticReports*' \) \
  -not -ipath '*/Containers/Bundle/*' 2>/dev/null | head -60 | while IFS= read -r report; do
  echo "${report#$data/}" >> "$evidence/simulator-reports-list.txt"
  cp "$report" "$evidence/simulator-reports/$(basename "$report" | tr -c 'A-Za-z0-9._=+-' '_')" 2>/dev/null || true
done
# What CoreSimulator itself said about this device (who started the app's process, who ended it).
logs="$HOME/Library/Logs/CoreSimulator"
{
  echo "== $logs"
  ls -laR "$logs/$udid" 2>&1 | head -100
} > "$evidence/coresimulator-list.txt"
for file in "$logs/CoreSimulator.log" "$logs/$udid"/*; do
  [[ -f "$file" ]] && tail -n 6000 "$file" > "$evidence/coresimulator-$(basename "$file" | tr -c 'A-Za-z0-9._=+-' '_').txt" 2>/dev/null
done
# The reports XCTest itself attached to the failed test, and what it says about each test.
if [[ -d "$out/ui.xcresult" ]]; then
  xcrun xcresulttool export diagnostics --path "$out/ui.xcresult" --output-path "$evidence/xcresult-diagnostics" \
    > "$evidence/xcresult-export.log" 2>&1 || true
  xcrun xcresulttool get test-results tests --path "$out/ui.xcresult" > "$evidence/xcresult-tests.json" 2> "$evidence/xcresult-tests.err" || true
  xcrun xcresulttool get test-results summary --path "$out/ui.xcresult" > "$evidence/xcresult-summary.json" 2> "$evidence/xcresult-summary.err" || true
fi
sim_log() {    # name predicate
  xcrun simctl spawn "$udid" log show --last 60m --style compact --info --debug --predicate "$2" 2>&1 | head -30000 > "$evidence/$1" || true
}
# The app's own process (its pid in ui-test.log is on the "Terminate com.chrisfnicholson.RTDLiveMap:PID" line).
sim_log log-app.txt 'process == "RTDLiveMap"'
# What other processes said about the app (who launched it, who ended it and why), not chronod, whose lines are in log-chronod.txt.
sim_log log-launch.txt '(eventMessage CONTAINS "com.chrisfnicholson.RTDLiveMap" OR eventMessage CONTAINS "RTDLiveMap[") AND process != "chronod" AND process != "RTDLiveMap" AND process != "RTDLiveMapWidgets"'
sim_log log-crash-words.txt '(eventMessage CONTAINS[c] "crash" OR eventMessage CONTAINS[c] "jetsam" OR eventMessage CONTAINS[c] "SIGKILL" OR eventMessage CONTAINS[c] "SIGABRT" OR eventMessage CONTAINS[c] "termination reason" OR eventMessage CONTAINS[c] "exited with" OR eventMessage CONTAINS[c] "exit status" OR process == "ReportCrash") AND process != "chronod"'
# The same on the host (ReportCrash and XCTest's own side live there).
log show --last 60m --style compact --info --debug \
  --predicate 'process == "ReportCrash" OR (eventMessage CONTAINS "RTDLiveMap" AND (eventMessage CONTAINS[c] "crash" OR eventMessage CONTAINS[c] "terminat" OR eventMessage CONTAINS[c] "exit" OR eventMessage CONTAINS[c] "signal"))' \
  2>&1 | head -30000 > "$evidence/log-host.txt" || true
# Nothing bigger than 20 MB is kept (the artifact upload has to stay small).
find "$evidence" -type f -size +20M -exec sh -c 'echo "dropped (over 20 MB): $1" >> "$2/dropped.txt"; rm -f "$1"' sh {} "$evidence" \;
echo "evidence: $(find "$evidence" -type f | wc -l | tr -d ' ') file(s); host reports $(ls "$evidence/host-reports" | wc -l | tr -d ' '), simulator reports $(ls "$evidence/simulator-reports" | wc -l | tr -d ' ')"

echo "== read the screenshots"
check_status=1
if swiftc -O lock-screen-ocr.swift -o "$work/ocr" > "$out/ocr-build.log" 2>&1; then
  shopt -s nullglob
  "$work/ocr" "$out"/*.png > "$out/ocr.jsonl" 2> "$out/ocr-errors.log"
  python3 -I lock-screen-check.py "$out" "$mode" | tee "$out/report.txt"
  check_status=${PIPESTATUS[0]}
else
  tail -30 "$out/ocr-build.log"
  echo "FAIL the screenshot reader did not build"
fi

# The result bundles hold the same screenshots again and weigh over a hundred megabytes: not kept.
rm -rf "$out/layout.xcresult" "$out/ui.xcresult"

echo "== summary: layout tests $layout_status, lock screen tests $ui_status, screenshot check $check_status"
if [[ $layout_status -ne 0 || $ui_status -ne 0 || $check_status -ne 0 ]]; then exit 1; fi
