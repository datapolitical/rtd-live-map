#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
SIMULATOR_UDID="$(bash ./pick-simulator.sh)"
xcodebuild -project RTDLiveMap.xcodeproj -scheme RTDLiveMap -configuration Debug \
  -destination "platform=iOS Simulator,id=$SIMULATOR_UDID" \
  -parallel-testing-enabled NO CODE_SIGNING_ALLOWED=NO test
