# RTD Live Map for iPhone

The question at the curb is “Where is the bus that was due a minute ago?” Open where the rider left the map. Show how recently **that vehicle** reported. The map must stay usable without a MyRide account, and loading ride history must never delay it.

## What works in the first build

The SwiftUI and MapKit app targets iOS 17 and later. The [simulator tests and unsigned iPhone build](https://github.com/datapolitical/rtd-live-map/actions/runs/52679538477) passed for [`77600b4`](https://github.com/datapolitical/rtd-live-map/commit/77600b4ad02b6f56cf953618ce3f93b2a8296226). Installation and a first ride on a physical iPhone still need verification.

- On launch and foreground, the app requests an HTTPS snapshot and opens a secure WebSocket together. It labels recent cached positions as last known. A heartbeat cannot make an old vehicle report fresh. Only the socket’s own snapshot provides the starting point for its updates. Apply each update atomically and keep a newer HTTP result visible if the socket is behind.
- The map supports route and vehicle search, location on request, recentering, and a vehicle card with upcoming stops. It distinguishes predictions from schedules, flags uncertain routes and explains when a selected vehicle leaves the map.
- The iPhone and web clients share [relay examples](../shared/fixtures/fleet-v2.json). The [iPhone project](../ios/README.md) also has a preview with sample vehicles.

## Next, in priority order

### 1. Test the map on an iPhone

Install the build and compare it with the installed web app on the same phone and network. Add a diagnostics view for launch and recovery. Measure time to the first map drawing, **first visible current vehicles**, age of the selected vehicle’s report, and time to recover after a gap. The existing log only measures when data is ready.

Aim for current vehicles within **one second** on a healthy connection with an active relay. Report median and 95th percentile, sample counts, failures and build IDs separately for cold launches, foreground returns and the first viewer after the relay has been idle.

Test overnight backgrounding, airplane mode, Wi-Fi to cellular, a relay restart, location denial and a crowded downtown map. Verify streaming stops in the background. Check large text and VoiceOver on small and large phones.

### 2. Recover missed updates on the existing connection

[Relay support has merged](https://github.com/datapolitical/rtd-system-map/pull/1262). The iPhone client still reconnects after a gap. Start each new socket with a snapshot. Acknowledge only fully applied revisions. On a gap, malformed change or mismatched heartbeat, request a sync on the same socket. Accept confirmation or replace the fleet with a complete snapshot. Reconnect if recovery times out.

Test a missed removal and a fresh heartbeat over stale positions. Keep the new behavior opt-in so older clients continue to work. Any future support for resuming across connections must verify both the stream generation and the exact saved revision. Compare recovery time and bytes per session with the current client. Measure snapshot age and idle polling costs before changing relay polling, and benchmark absolute positions before changing the encoding.

### 3. Verify Justride access for My Rides

[Jack Rosenthal’s MyRide Explorer](https://github.com/jackrosenthal/myride-explorer/blob/818bbf7fa708515f5a4f212a73846b7cde21d44b/src/client/justride.ts) shows how a client requested RTD tap history by date. Ask [RTD](https://www.rtd-denver.com/fares-passes/myride) and [Masabi](https://api.justride.com/) how a rider can grant read-only access. Current access and the fields returned for each payment method are unverified.

- With the rider’s consent, compare results with their MyRide travel history. Check retention, pagination, time zones, reporting delay and which records represent accepted boardings. Test passes, MyRide cards, QR codes and linked contactless payments where available.
- Check timestamps, scan IDs, route and vehicle IDs, coordinates, validator identifiers and fare fields for missing or inconsistent values.
- Keep session tokens in the iPhone Keychain and history encrypted on the device. Keep personal records off the live relay and out of logs and analytics. Provide disconnect and delete controls.
- Until access is confirmed, develop against synthetic records. If direct access is unavailable, investigate a rider-provided export.

### 4. Build the My Rides calendar and daily history

Show a monthly calendar and a chronological view of each day in Denver time. Fetch changes incrementally, follow all pages and deduplicate scans. Keep declined taps, transfers and purchases distinct from confirmed boardings. Show when history last synced and flag incomplete periods.

### 5. Match boardings to routes, vehicles and stops

Match identifiers against the schedule in effect on the ride date and historical vehicle positions where available. Label inferred stops and leave ambiguous matches unresolved. A boarding tap alone cannot establish a destination, alighting time or distance traveled.

### 6. Add personal statistics and maps

Show boarding counts, riding days, distinct routes and vehicles, and a map of recorded boarding locations. Let riders select a date range and see past rides on a vehicle’s card. Show spending only from confirmed charges.

### 7. Add saved stops and nearby departures

Bring over stop search, favorites, nearby arrivals, station gates and stop photos. Check [web feature parity](parity.md).

### 8. Offer to follow the bus or train the rider just boarded

Only suggest a vehicle if measured tap latency and matching accuracy make the suggestion useful. Ask the rider to confirm before following it. Keep manual selection available when a tap arrives late or matches several vehicles.

### 9. Add Live Activities, Dynamic Island and widgets

Start with a rider-initiated Live Activity for one trip, with upcoming stops, visible freshness and an explicit end time. Support Dynamic Island on compatible phones. Then evaluate a favorite-stop widget for the Home Screen and Lock Screen.

## Before distribution

Verify app identity, signing, privacy, accessibility and battery use on a physical device before TestFlight. Keep web deployment, relay deployment and iPhone releases independent.
