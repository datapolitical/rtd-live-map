# RTD Live Map for iPhone

The question at the curb is “Where is the bus that was due a minute ago?” Open on the rider’s likely next trip when they have enabled predictions and the match is strong. Otherwise, restore the last map view. Show how recently **that vehicle** reported. The map must stay usable without a MyRide account, and loading ride history must never delay it.

## What works in the first build

The SwiftUI and MapKit app targets iOS 17 and later. The [simulator tests and unsigned iPhone build](https://github.com/datapolitical/rtd-live-map/actions/runs/52679538477) passed for [`77600b4`](https://github.com/datapolitical/rtd-live-map/commit/77600b4ad02b6f56cf953618ce3f93b2a8296226). It is now installed and running on a physical iPhone. The map is still worse than the web map, which step 2 addresses.

- On launch and foreground, the app requests an HTTPS snapshot and opens a secure WebSocket together. It labels recent cached positions as last known. A heartbeat cannot make an old vehicle report fresh. Only the socket’s own snapshot provides the starting point for its updates. Apply each update atomically and keep a newer HTTP result visible if the socket is behind.
- The map supports route and vehicle search, location on request, recentering, and a vehicle card with upcoming stops. It distinguishes predictions from schedules, flags uncertain routes and explains when a selected vehicle leaves the map.
- The iPhone and web clients share [relay examples](../shared/fixtures/fleet-v2.json). The [iPhone project](../ios/README.md) also has a preview with sample vehicles.

## Next, in priority order

### 1. Test the map on an iPhone

Compare the installed build with the installed web app on the same phone and network. Add a diagnostics view for launch and recovery. Measure time to the first map drawing, **first visible current vehicles**, age of the selected vehicle’s report, and time to recover after a gap. The existing log only measures when data is ready.

Aim for current vehicles within **one second** on a healthy connection with an active relay. Report median and 95th percentile, sample counts, failures and build IDs separately for cold launches, foreground returns and the first viewer after the relay has been idle.

Test overnight backgrounding, airplane mode, Wi-Fi to cellular, a relay restart, location denial and a crowded downtown map. Verify the connection closes about a minute after the app goes to the background, as the web map's does. Check large text and VoiceOver on small and large phones.

### 2. Match the web map

Chris set this as the priority on 2026-12-29, ahead of the My Rides work. On his iPhone the installed app is worse than the [live web map](https://live.chrisfnicholson.com) in how it draws vehicles, what tapping one does and what it leaves out. The web map is the reference, and [web feature parity](parity.md) lists what it has. The work goes in four batches, each checked before the next starts:

1. **The map and tapping a vehicle.** Every vehicle has its own badge. A solid pointer shows its direction of travel, taken from the relay's direction name. Badges use the route's colors, with an orange ring only for a guessed route, an endpoint-coded circle for FreeRide and a small dim dot where no route is known. Overlapping badges are not merged, and tapping the same spot again steps through the pile. Tapping a vehicle keeps the rider's zoom, moves the map only when the vehicle has left the screen, follows it until the rider moves the map, keeps its route lit and fades the rest, and draws its remaining stops and the line through them. A stop picked in the list or on the map has a way back to the bus. Coming back to the app does not dim every vehicle: a vehicle is last known only when its own position is two minutes old. Location errors that are not a denial no longer show "Location unavailable". This batch is built on the `ios/live-map` branch and checked with unit tests and simulator screenshots. It has not yet been tried on a phone.
2. **Stops.** Built, with the simulator tests and screenshots as the check. The search finds stops by name or number as well as routes and vehicles, in the web's order, and a stop's card lists its next arrivals with route, destination, minutes and gate or track (gold minutes when the trip's own vehicle reports, gray when only RTD predicts it). Tapping a line opens its bus; the stop is marked on the map; minutes appear on that stop's own buses only. "All arrivals here" opens from a stop in a vehicle's list. A star saves a stop on the phone and saved stops are listed in the search while nothing is typed. The stop photo, with its credit and licence links, is fetched only when tapped. With location allowed, minutes show on the buses at the rider's nearby stops by the web's rules. The files the website publishes (`stops.json`, `near-stops.json`, `station-trips.json`, `stop-photos.json`) are downloaded when first needed, cached and refreshed when they change; no schedule data is bundled, and a screen whose file cannot load says so.
3. **Stations.** Built. Union Station, Civic Center and Decatur-Federal show a count and the first few routes when in view, with the whole list on a tap, a count marker on the map, dashed outlines and a tap to draw the vehicles one by one and fold them back. A line in the list opens its vehicle. At Union Station and Civic Center while the rider is there, the departures card shows what leaves next by route and destination with gate or track, and falls back to the vehicle list when the trip file is older than RTD's schedule.
4. **The rest.** Built. Picking a route fits the vehicles, draws its line in both directions and shows how many are out and how they are running, with a clear button. Settings (kept on the phone) hold coloring by delay with a legend, parked vehicles (Platte's yard is always one count marker), combining overlapping badges, and the version and debug text with a copy button. Recovery on the same connection is in `RelaySession.swift`: the app acknowledges only fully applied updates, asks for a sync on the same socket after a gap, a bad change or a mismatched heartbeat, accepts the confirmation or a snapshot, and reconnects when no repair arrives in about five seconds or the relay ignores the request.

**How the web and the app are kept the same.** The rules both use (find order, stop search, departures at a stop and a station, minutes wording, which stops to use, arrival minutes, bubble choice, delay bands and colors, at-a-station, the box clock, saved stops, recovery) have example inputs and expected answers in `shared/fixtures/rules.json`, made from the web code by `node scripts/ios-rules.mjs --update`. Node (`test/ios-rules.test.mjs`) and Swift (`RulesTests.swift`) both run them, so a difference fails a test. [Web feature parity](parity.md) has a row-by-row section for the app with what is kept, changed and not matched.

**Recovery, still to measure.** [Relay support for it has merged](https://github.com/datapolitical/rtd-system-map/pull/1262) and the app asks for it. Keep it opt-in so older clients continue to work. Any future support for resuming across connections must verify both the stream generation and the exact saved revision. Compare recovery time and bytes per session with the old reconnect-on-gap client, measure snapshot age and idle polling costs before changing relay polling, and benchmark absolute positions before changing the encoding.

**Still different from the web.** The photo button on a stop inside a vehicle's list (the app has the photo on the stop's own card), the web's sliding apart of overlapping minute signs, a minutes sign on a combined badge, the station strip's placement (an overlay under the status row, not in the bottom bar), the always-visible status pill and the exact zoom levels (MapKit has none; the app converts from meters per point). None of this has been tried on a phone yet.

### 3. Verify Justride access for My Rides

**Status: not started.** Nothing in the app connects to Justride, MyRide, NextRide, RTD or Masabi, and nothing reads their apps or sites. The steps below are unchanged.

[Jack Rosenthal’s MyRide Explorer](https://github.com/jackrosenthal/myride-explorer/blob/818bbf7fa708515f5a4f212a73846b7cde21d44b/src/client/justride.ts) shows how a client requested RTD tap history by date. Ask [RTD](https://www.rtd-denver.com/fares-passes/myride) and [Masabi](https://api.justride.com/) how a rider can grant read-only access. Current access and the fields returned for each payment method are unverified.

- With the rider’s consent, compare results with their MyRide travel history. Check retention, pagination, time zones, reporting delay and which records represent accepted boardings. Test passes, MyRide cards, QR codes and linked contactless payments where available.
- Check timestamps, scan IDs, route and vehicle IDs, coordinates, validator identifiers and fare fields for missing or inconsistent values.
- Keep session tokens in the iPhone Keychain and history encrypted on the device. Keep personal records off the live relay and out of logs and analytics. Provide disconnect and delete controls.
- Until access is confirmed, develop against synthetic records. If direct access is unavailable, investigate a rider-provided export.

### 4. Build the My Rides calendar and daily history

Show a monthly calendar and a chronological view of each day in Denver time. Fetch changes incrementally, follow all pages and deduplicate scans. Keep declined taps, transfers and purchases distinct from confirmed boardings. Show when history last synced and flag incomplete periods.

### 5. Match boardings to routes, vehicles and stops

Match identifiers against the schedule in effect on the ride date and historical vehicle positions where available. Label inferred stops and leave ambiguous matches unresolved. A boarding tap alone cannot establish a destination, alighting time or distance traveled.

### 6. Anticipate the next trip and flag changes automatically

If a rider usually catches the 8:10 bus, opening the app at 8:00 should bring up that departure. If the 8:10 is delayed until 8:22 and the 8:16 will get them there sooner, tell them in time to choose.

**Learn recurring trips on the iPhone.** With permission, group past boardings by stop, route, direction, Denver service day and time window. Learn outbound, return and likely transfer patterns separately. Favor recent repetitions. Match the routine against today’s service, including holidays and schedule changes. Never count a prediction as a ride.

**Open on the likely trip.** For a strong match, automatically focus the map on the boarding stop and approaching vehicle, if known. Show the direction, departure and why it was chosen. Offer two choices if it’s a close call. With no clear match, restore the last view. Respect an explicit trip link or manual selection. Never move the map under a rider who has started using it.

**Use location when allowed.** Time-based predictions work without location. Use proximity on open with When In Use permission. Offer [Always access](https://developer.apple.com/documentation/corelocation/requesting-authorization-to-use-location-services) separately. Entering a usual boarding area or leaving a regular starting area can trigger a background check, even outside the usual time window. Cross-check direction, departure time and past rides to avoid alerting on a drive-by. Use region monitoring and significant changes to limit battery use. Stop monitoring on revocation and clear learned routines when history is deleted.

**Start Live Activities and send notifications automatically.** Let riders opt in separately to each, once. No per-trip start button is required.

- Before departure, show the stop, route, direction, countdown, scheduled and predicted times, and data age on the Lock Screen and Dynamic Island where supported. Tapping the activity or notification opens that trip.
- Compare live and scheduled departures at the boarding stop. Preserve both times, stop ID and status in the iOS model. Flag delays that change when to leave, confirmed cancellations, missed-connection risks and better alternatives. Suggest the next useful option. Missing or stale data cannot establish a cancellation or an on-time trip.
- Respect quiet hours and suppress duplicate alerts. Offer **Not today**, **Choose another trip** and **Stop suggesting this trip**. Clear pending alerts and end the activity on dismissal, a conflicting choice or expiry. Stop departure warnings after boarding.

**Delivery and testing**

- Test [local notifications](https://developer.apple.com/documentation/usernotifications/scheduling-a-notification-locally-from-your-app) in the free build. On iOS 26 and later, test [scheduling Live Activities](https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities) in advance. On earlier versions, start them when the app opens. Label schedule-only times clearly. iOS can delay background checks even with Always access.
- For fresh server updates while the app sleeps, plan for [push-enabled signing](https://developer.apple.com/help/account/reference/supported-capabilities-ios/) and [ActivityKit pushes](https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications). Use opt-in, expiring subscriptions for specific departures. Keep raw locations, MyRide records and learned routines on the phone.
- Replay synthetic commutes, skipped days, changed schedules and false matches. Test a closed app, denied permissions, approximate location and stale feeds. Track correct selections, false alerts, warning time, battery use and launch speed. Check that **Not today** silences that occurrence only.

### 7. Add personal statistics and maps

Show boarding counts, riding days, distinct routes and vehicles, and a map of recorded boarding locations. Let riders select a date range and see past rides on a vehicle’s card. Show spending only from confirmed charges.

### 8. Offer to follow the bus or train the rider just boarded

Only suggest a vehicle if measured tap latency and matching accuracy make the suggestion useful. Ask the rider to confirm before following it. Keep manual selection available when a tap arrives late or matches several vehicles.

### 9. Extend trip tracking and add widgets

Let riders start a Live Activity manually for any trip, even with predictions disabled. After they choose to follow a vehicle, show upcoming stops and end tracking when the ride ends or the activity expires. Evaluate a favorite-stop widget for the Home Screen and Lock Screen.

## Built on the phone, without Justride (branch `ios/my-rides`)

Steps 4 to 9 above assume ride history from Justride. This branch builds what can be built without it. A ride is recorded only when the rider taps "I'm on this bus" on a vehicle's card, or says yes to the app's question "Are you on this bus?" after the phone has moved along with one vehicle. A guess is never a ride and a prediction is never a ride. Everything is off until the rider turns it on, and the app works fully, with the same first vehicles on screen, with every feature off and every permission refused.

**Where the code is.** `ios/RTDLiveMap/Rides/` holds the rides, learning, prediction, alert and Live Activity code. `ios/Shared/` holds the Denver calendar and the Live Activity views, compiled into both the app and the widget extension. `ios/RTDLiveMapWidgets/` is the extension: the Live Activity and a stop widget. `ios/screenshots-rides.sh` takes the screenshots in CI. The decisions (matching, prediction, learning, alerts, statistics, calendar) are plain functions tested with made-up rides on Linux and in `ios/RTDLiveMapTests`.

| Piece | What it does | How it was checked |
| --- | --- | --- |
| Live Activity the rider starts | Lock Screen and Dynamic Island. Layout: route badge, "to destination", the rider's stop on one line, "5 min late · 3 stops away", and a big "8 min" ("now" under a minute, never m:ss) with the predicted time under it. The stop is the one picked on the vehicle's card; else the closest stop to the rider (within 400 m, the map's near distance) that the trip has not reached, kept for the trip; else the vehicle's next stop, labelled "Next stop". A stop picked later replaces it; "I'm on this bus" without a pick uses the next stop and the card offers to pick where to get off. No "Updated ... ago" line: age is shown only when data is old ("Last known", "Not updated · 6 min ago", after 2 minutes). Timetable-only trips say "Scheduled", never minutes. From iOS 18 the system counts the minutes down by itself (`SystemFormatStyle.Timer` at minute precision); on iOS 17 the app sends an update each time the minute changes while it runs. Tapping opens the trip; ends with "Arrived 8:06 AM" when the vehicle reaches the rider's stop, on dismissal, or on expiry; no push updates | Compiled in CI; wording, stop choice and stale rules unit tested; views looked at in simulator screenshots (light and dark); not run on a phone |
| Updates while the phone is locked | While (and only while) a vehicle is followed and location is allowed ("While Using" is enough), the app asks Core Location for coarse background location (`UIBackgroundModes` `location`, `allowsBackgroundLocationUpdates`, a `CLBackgroundActivitySession`, started with the app open), which is what keeps it running with the phone locked; iOS shows its blue location indicator. While hidden, the app does not use the whole-fleet stream: every 60 seconds (every 30 in the last 10 minutes before the rider's stop) it opens the relay's light per-stop feed for the rider's stop and reads this trip's predicted and scheduled times (a few kilobytes per request, at most about 120 requests an hour; not measured on a phone). It stops when the vehicle reaches the rider's stop (the Live Activity ends with "Arrived"), when the rider stops following or dismisses the activity, when the trip ends, when location is turned off, and after 2 hours at most. Without location permission following still works and the card says updates stop when the phone is locked. The location never leaves the phone and is never part of a request. No push, no App Groups, no new entitlements: installs with a free Apple account. Start, stop and the reason are in the diagnostics screen | Compiled in CI; start and stop rules unit tested; not run on a phone |
| Rides on the phone | Calendar, a day in Denver time, statistics with a map of boarding places and a date range, past rides on a vehicle's card, edit, delete one, delete all; inferred stops are labelled | Logic unit tested; screens looked at in screenshots |
| Predicted trips | Opens on the likely trip when strong, offers two when close, otherwise leaves the map alone. The banner leads with today's departure: minutes away, predicted and scheduled time (or "Scheduled" and "No live position yet" when that is all there is), late or early, and how long ago the vehicle last reported; one more line when another departure of the same route leaves sooner, or the next one when this one is due, gone or canceled. Old data says "Not updated" and a canceled trip says "Canceled", with the Live Activity's own wording. The "You took Route 15 ..." reason sits below, smaller and without the stop name the card already shows. The map is framed once on the boarding stop (ringed) and the matched vehicle, only while the rider has not touched the map. Not today, Choose another trip, Stop suggesting this trip; asks the relay's stop feed for public stop ids only, now and every 30 seconds while the banner is open | Unit tested: the banner's lines for on time, early, late, schedule only, old stop data, old vehicle report, no report time, canceled, due now and nothing found, and the map framing; the prediction with made-up weeks. Banner and map looked at in a sample screenshot, where a made-up stop answer goes through the same code. The live stop feed itself is only proven on a phone |
| Alerts and automatic Live Activities | Separate opt-ins, local notifications only, quiet hours, no duplicates; missing or old data is silence, never "canceled" or "on time"; background checks only with a separate Always permission | Decisions unit tested; notification delivery and region wake-ups not tested here |
| Favourite-stop widget | Home Screen and Lock Screen; the rider picks a stop; the widget asks the relay's stop feed itself and keeps its own copy of the stop list, so no App Group is needed | Compiled in CI; whether the widget can open its own connection on a phone is not tested |
| Diagnostics | Launch and recovery times, time to first current vehicles, the selected vehicle's report age, the build; copyable; no location and no rides | Compiled; screen in screenshots |

**Privacy.** Rides, learned trips and locations never leave the phone: no analytics, no logs of them. While a vehicle is followed the app also keeps coarse background location running on the phone, only to stay alive with the screen locked; it is not stored, not sent, and not part of any request (the light feed asks for a stop, never a position). The rides file uses complete file protection and is left out of backups. One deliberate exception: the alert plan (copies of the learned trips, and the alerts already sent) uses protection until first unlock, because iOS cannot open a "complete" file while the phone is locked and background wake-ups need to read it. It exists only while notifications, automatic Live Activities or background checks are on, and is erased when they are turned off or everything is deleted. It holds no ride list. `PrivacyInfo.xcprivacy` and the permission texts say this plainly.

**Free Apple account.** No App Groups, push, associated domains or time-sensitive notifications. The CI package job checks that the unsigned IPA holds the extension under the app's own bundle id, with the right extension point and no provisioning profile of its own.

**Left for later or only provable on a phone.**
- Justride, MyRide and NextRide: not started (see step 3). There is a small place where imported rides could enter later (`RideOrigin.imported` and `RideBook.merge(imported:)`), and nothing uses it.
- The banner offers an earlier departure of the same route, not a faster one: the stop feed has no arrival times at the destination, so "faster" cannot be worked out from it.
- Restore the last map view when no trip is predicted: not built. The map's camera belongs to the parity work on `ios/live-map`, and the app currently opens as it always did.
- Live Activities start on their own only while the app is open. On iOS 26 and later a start can be scheduled from the open app; that path is behind an availability check and has not run here. A closed app only sends notifications.
- Live Activity on the Lock Screen and Dynamic Island (including the minutes counting down by themselves, and updates continuing with the phone locked for a followed vehicle), notification delivery, Always-location wake-ups, the stop widget's connection, and re-signing with a free account must be tried on a real iPhone.

## Before distribution

Verify app identity, signing, privacy, accessibility and battery use on a physical device before TestFlight. Keep web deployment, relay deployment and iPhone releases independent.
