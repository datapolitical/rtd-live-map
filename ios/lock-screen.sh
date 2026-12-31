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
if [[ "$mode" == dead-connection ]]; then
  only+=(-only-testing:RTDLiveMapLockScreenUITests/LockScreenUITests/testDeadAppConnection)
fi
if [[ "$mode" == dead-ride ]]; then
  only+=(-only-testing:RTDLiveMapLockScreenUITests/LockScreenUITests/testDeadAppRide)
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
