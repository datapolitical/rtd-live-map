# RTD Live Map for iPhone

The question at the curb is “Where is the bus that was due a minute ago?” On open, show the map where the rider left it. Make it easy to pick a vehicle by route or fleet number and tell how recently **that vehicle** actually reported.

## 1. Start with the existing feed

- Keep the SwiftUI app and its own Xcode project in `ios/` in this repository. Keep the relay in RTD System Map. Target iPhone on iOS 17 or newer for the first pass.
- Start the HTTP snapshot and secure WebSocket together on launch and foreground. Neither waits for location permission, map tiles or a search index. Draw a recent saved fleet only with a last-known label. Expire it by the source timestamp.
- Apply schema 2 snapshots, changed rows, report times and removals atomically. Only a socket snapshot seeds that socket's deltas. Check the sequence on heartbeats too. Replace a broken stream, ignore late work, and keep a newer HTTP result on screen if the socket is behind.
- Keep the last connection event, newest source time and individual vehicle fix times separate. Show uncertainty, inferred routes and stale fixes explicitly. Test the identical message examples with the existing web decoder and the iPhone decoder.

## 2. Make the first native trip useful

- Use MapKit with reusable route markers, route colors from the web client and a compact card. Support route and vehicle search, locate me on request, and recentering on a selected bus or train. A missing vehicle should disappear from the map and leave a clear explanation on its card.
- Request upcoming stops for a selected trip only. Distinguish a prediction from a scheduled time. Use Denver time. Avoid covering the map with controls.
- Provide an offline Xcode preview with clearly labeled examples and a repeatable simulator build and test command. Keep web and iOS builds independent. Run existing web tests on shared contracts.

## 3. Verify speed and recovery before release

On an iPhone compare the installed PWA and native build side by side on the same networks. Record launch or foreground to first local drawing, first displayed current fleet, age of the selected vehicle, and time to recover after a gap. Separate cold phone, warm phone and first viewer after the relay has been idle. Report median and 95th percentile with counts, failures and build IDs. Aim for current vehicles within one second on a warm relay and healthy connection. This is a target, not a measurement.

Exercise background overnight, airplane mode, Wi-Fi to cellular, malformed patches, a missed removal, a fresh heartbeat over old positions, a relay restart, permission denial, large text, VoiceOver and a busy downtown map. Check that the app stops streaming in the background. Use the same cases on a small phone and a large one.

## 4. Improve the shared service with measurements

- Measure the cost and age of a lightweight prepared vehicle snapshot during idle periods. Separate expensive trip and inference work before considering an always-on poll. Keep existing clients compatible.
- Negotiate a new protocol in the relay and both clients. On resume send the stream generation and last **fully applied** revision only if the matching state is still present. Confirm current state, send a patch against a matching base, or send the newest complete snapshot. A fresh install gets a snapshot.
- Acknowledge after a complete apply. Bound in-flight work, allow time for acknowledgments, and resync on the same healthy connection after a gap. Store revision numbers per socket and one shared fleet. A generation change invalidates previous bases. Benchmark absolute positions before changing encoding. Continue using secure WebSockets.
- Roll out behind opt-in negotiation, compare recovery and bytes per session, then expand. No new server behavior is required by the first iPhone build.

## 5. Expand after the first ride

Bring over saved stops, nearby arrivals, station gates and stop photos. Check PWA parity against [the existing feature list](parity.md). Then add a rider-started Live Activity for one trip with explicit expiry, and evaluate a favorite-stop widget. Verify app identity, signing, accessibility, battery use and privacy on device before TestFlight. Keep web deployment, relay deployment and App Store releases separate.
