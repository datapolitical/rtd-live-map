#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
# Use a booted iPhone if possible. SIMULATOR_UDID overrides automatic selection.
if [[ -z "${SIMULATOR_UDID:-}" ]]; then
  SIMULATOR_UDID="$(xcrun simctl list devices available --json | python3 -c '
import json, sys
runtimes = json.load(sys.stdin)["devices"]
choices = [(d["state"] == "Booted", tuple(map(int, os.split("iOS-")[-1].split("-"))), d["udid"])
           for os, devices in runtimes.items() if ".iOS-" in os and int(os.split("iOS-")[-1].split("-")[0]) >= 17
           for d in devices if d["name"].startswith("iPhone")]
if not choices:
    sys.exit("Install an iOS 17 or newer iPhone simulator in Xcode.")
print(max(choices)[2])
')"
fi
xcodebuild -project RTDLiveMap.xcodeproj -scheme RTDLiveMap -configuration Debug \
  -destination "platform=iOS Simulator,id=$SIMULATOR_UDID" \
  -parallel-testing-enabled NO CODE_SIGNING_ALLOWED=NO test
