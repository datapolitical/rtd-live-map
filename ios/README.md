# RTD Live Map on iPhone

This is the first native client. It targets iOS 17 and newer. The existing web app and the iPhone app share a relay and examples of its messages. The app uses SwiftUI, MapKit, Core Location, URLSession and the system zlib library. It needs no RTD credentials or package install.

## Try it in Xcode

1. Keep `ios/` and `shared/` together in the same parent folder. Open `ios/RTDLiveMap.xcodeproj` in Xcode 16 or newer and choose the RTDLiveMap scheme and an iPhone simulator.
2. Run for the actual RTD feed. To use example vehicles, open the canvas in `RTDLiveMapApp.swift` or add `-SampleFleet` under Run → Arguments in a Debug build. The label says “Sample vehicles”. MapKit still needs a network connection for uncached streets.
3. Search for **6142** in the sample, tap the vehicle and expand the next stop. Try the orange-ringed likely route and the older train. Close the card to return to the full map. The location arrow requests permission only when tapped.
4. To use a physical iPhone, choose your development team and an available bundle identifier in Signing & Capabilities. The repository uses a provisional identifier and contains no signing credentials.

## Verify

From the repository root on a Mac, run `bash ios/test.sh` or press Command-U in Xcode. The script chooses an available iPhone simulator on iOS 17 or newer. Set `SIMULATOR_UDID` to override it. The test bundle reads the same synthetic [fleet examples](../shared/fixtures/fleet-v2.json) as the web contract tests. The two consecutive revisions and the skipped revision were encoded with RTD System Map's schema 2 message functions. No real rider or location data is needed for the tests.

From a checkout with Node 22, run `node --test` for the web tests, including the shared examples. Run `node scripts/check-live-ios.mjs` for a read-only check of the public compressed endpoints. That check uses Node and requires a changing fleet. It cannot measure iPhone startup. Refresh the bundled colors with `node scripts/ios-colors.mjs` when the web route palette changes.

## Freshness and data use

The app races HTTPS and a secure WebSocket on each open and foreground return. A saved fleet can appear as last known for up to ten minutes from its source time. It cannot seed stream changes. Each new connection must send its own snapshot. A missing revision, mismatched heartbeat, failed decode or 30 seconds of silence replaces that connection. Version mismatches stop automatic retries. Individual fixes over 120 seconds old or with unknown times are muted. A fleet older than 180 seconds cannot be accepted as current.

The app saves the last viewed map region in its own preferences and a recent fleet in its cache. It sends trip IDs to the existing relay for selected trips. Location is optional and stays out of relay requests. The app stops the live connection in the background. The simulator console records the duration to the first cached or current **model** and the age of the source data. Measure actual visible positions separately on a device.

## Remaining work

Run the build and tests on macOS, compare actual device performance with the PWA and review the location, accessibility, map density and reconnection cases in [the plan](../docs/ios-plan.md). The iPhone workflow tests the app independently and has no release step. The existing web workflow runs on all main pushes. Its check that the deployed commit is still the latest on main needs to account for iOS-only merges before adding path exclusions.

The first build leaves stop search, saved stops, station details, photos, route traces, widgets and Live Activities for later. It needs a release app icon, final identity, privacy review and device testing before distribution.
