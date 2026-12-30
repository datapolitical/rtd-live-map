#!/bin/bash
# Prints the id of an iPhone simulator running iOS 17 or newer. A booted one wins, then PREFER_NAME,
# then the newest iOS. SIMULATOR_UDID overrides automatic selection.
set -euo pipefail
if [[ -n "${SIMULATOR_UDID:-}" ]]; then
  echo "$SIMULATOR_UDID"
  exit 0
fi
xcrun simctl list devices available --json | PREFER_NAME="${PREFER_NAME:-}" python3 -c '
import json, os, sys
prefer = os.environ.get("PREFER_NAME", "")
runtimes = json.load(sys.stdin)["devices"]
choices = [(d["state"] == "Booted", d["name"] == prefer, tuple(map(int, runtime.split("iOS-")[-1].split("-"))), d["udid"])
           for runtime, devices in runtimes.items() if ".iOS-" in runtime and int(runtime.split("iOS-")[-1].split("-")[0]) >= 17
           for d in devices if d["name"].startswith("iPhone")]
if not choices:
    sys.exit("Install an iOS 17 or newer iPhone simulator in Xcode.")
print(max(choices)[3])
'
