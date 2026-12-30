#!/bin/bash
# Builds the Debug app, launches it on an iPhone simulator with made-up vehicles (-SampleFleet) and saves
# screenshots in light and dark. Usage: ios/screenshots.sh OUTPUT_FOLDER
set -euo pipefail
cd "$(dirname "$0")"
out="${1:?Give a folder for the screenshots}"
mkdir -p "$out"
export PREFER_NAME="${PREFER_NAME:-iPhone 17 Pro}"
udid="$(bash ./pick-simulator.sh)"
bundle=com.chrisfnicholson.RTDLiveMap
work="$(mktemp -d "${TMPDIR:-/tmp}/screenshots.XXXXXXXX")"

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

# shoot NAME MODE [launch arguments...]
shoot() {
  local name="$1" mode="$2"
  shift 2
  xcrun simctl ui "$udid" appearance "$mode"
  xcrun simctl terminate "$udid" "$bundle" 2>/dev/null || true
  xcrun simctl launch "$udid" "$bundle" -SampleFleet "$@" >/dev/null
  sleep "${SETTLE_SECONDS:-12}"   # the Apple Maps tiles need the network
  xcrun simctl io "$udid" screenshot "$out/$name-$mode.png"
}

for mode in light dark; do
  shoot 1-downtown "$mode"
  shoot 2-bus-selected "$mode" -SampleSelect 6142
  shoot 3-card-open "$mode" -SampleSelect 6142 -SampleCardOpen
  shoot 4-stop-picked "$mode" -SampleSelect 6142 -SamplePickStop 10
  shoot 5-find-stop "$mode" -SampleFind colfax
  shoot 6-stop-card "$mode" -SampleStop 10101
  shoot 7-union-station "$mode" -SampleRider union
  shoot 8-union-list "$mode" -SampleRider union -SampleExpand union
  shoot 9-route-picked "$mode" -SampleRoute 15
  shoot 10-colour-by-delay "$mode" -SampleColourByDelay
  shoot 11-settings "$mode" -SampleSettings -SampleColourByDelay
  shoot 12-minutes-on-buses "$mode" -SampleRider colfax -SampleStreet
  shoot 13-station-vehicles "$mode" -SampleExpand union
  # First open on a phone that has allowed location: the app asks on open, the dot and the minutes appear and the map
  # moves to the rider once. The simulator is given the permission and a position beforehand.
  xcrun simctl privacy "$udid" grant location "$bundle" || true
  xcrun simctl location "$udid" set 39.7406,-104.9970 || true
  shoot 14-first-open "$mode" -SampleAskOnOpen
  xcrun simctl location "$udid" clear || true
  xcrun simctl privacy "$udid" reset location "$bundle" || true
done
xcrun simctl terminate "$udid" "$bundle" 2>/dev/null || true
ls -l "$out"
