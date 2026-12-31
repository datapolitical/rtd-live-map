# Feature parity with the private map

The private map is `public/map.js` in the rtd-departures repository (about 2,300
lines). This page is its replacement, so every feature
of that file is listed here with where it stands.

Status: **kept** (works here the same way), **dropped** (Chris's choice),
**waiting on relay** (the relay, rtd-system-map's Live relay, has to send it first;
the page works without it and has a TODO at the spot).

## Vehicles and the map

| Feature | Status |
| --- | --- |
| Every vehicle live, drawn as a route badge with a solid triangular pointer, flush to the pill, toward the service direction (no direction, no pointer; nothing is drawn behind the pill) | kept, reshaped |
| Route colours | kept (the page's own table, `public/routes.mjs`; unknown route gets the default colour) |
| FreeRide shown as endpoint-coded dots (white for Union Station, black for Civic Center), offset to the side of the street | kept (which end comes from the headsign or the last few positions; waiting on relay for the relay's own FreeRide end) |
| Vehicles with no route drawn as small dim dots | kept |
| Position-age-unknown vehicles marked and worded plainly | kept |
| Buses RTD gives no route, with a guessed route: the normal badge with an orange ring, same in station listings; a guessed FreeRide is the FreeRide circle (or the plain unassigned marker until the relay names its end), ringed | kept (the guess and the end come from the relay) |
| One bar along the bottom, always in the same place: the stations in view, or the station, route or vehicle that was picked; its close button goes back one step | new |
| Tap a route badge in the stations' bar (Union Station, Civic Center, Decatur): opens the same vehicle card as tapping the vehicle on the map | new |
| Search, locate and settings: 44px buttons in the lower right, just above the bar | moved (were in the left column) |
| Zoom buttons: hidden on phones and tablets (pinch), shown with a mouse; a switch in the settings | changed |
| Zoom level and version (tap to copy debug info) | moved to the settings panel (were in the bottom status line) |
| Stations (Union Station, Civic Center, Decatur): side by side in the bar with a count and the first few routes; a tap, there or on the map marker, shows the whole list | moved (were boxes at the top) |
| Status message | changed: shown at the top only while loading, reconnecting or showing old data; nothing is drawn while live |
| Map opens at once at the last view, or downtown the first time | kept |
| Blue location dot with accuracy circle, live while the page is visible; locate button | kept (nothing waits on location) |
| Pan, zoom, double-tap zoom on touch, tap through a stack of overlapping badges | kept |
| Only vehicles near the view are drawn (the relay sends the whole network) | kept |
| Closes the socket after a minute hidden, reopens on return | kept |
| Map moves to keep a followed bus in view | kept |
| Magnifying-glass button, opening a search box along the top of the screen: type a route to show only that route (buses fitted, its line drawn in both directions, the bar showing the route, how many are out and how they are running, and a clear button), or a fleet number to jump to that bus and open its card; never remembered | new |
| Finding a stop by name or number, with no location needed: its next buses with their destinations, and minutes on those buses only | new |
| From a stop in a bus's list to everything coming there; the gate, track or street of each line at a station; the stop's photo | new |
| Saved stops: a star on a stop's card, the list in the search while nothing is typed; kept on that phone only | new |

## The card and the stops

| Feature | Status |
| --- | --- |
| Vehicle card: a slim bar along the bottom (route, destination, how late, next stop); one tap opens vehicle number, how full, how old the position is and every stop | changed (route name from the relay's route table when it sends one; the page's list is the fallback) |
| "Likely Route X to Y" and the evidence sentence for an inferred bus | kept |
| How late or early, near which stop | kept (delay comes from the relay) |
| Upcoming stops, all in one scrolling list in the opened card | changed (over the open socket, from the relay's trip request) |
| Stops drawn on the map, tap a stop (list or map) to focus it, "Back to bus" | kept |
| Route line drawn through the trip's stops | new |
| Lights up the route of the tapped bus; other routes fade | new (Chris's version of route focus) |
| Colour vehicles by delay (on time green, late red, early blue, unknown grey) | new, option |

## Stations, yards, options

| Feature | Status |
| --- | --- |
| Station strip for Union Station, Civic Center and Decatur-Federal with the vehicles at each, and a count marker on the map | kept |
| Departures in the box at Union Station and Civic Center while the person is there; a picked line puts minutes on its own vehicles only | new |
| Tap a station count marker (or its strip section) to draw every vehicle there as its own badge; tap again to fold back | added (per hub, resets on reload; counts stay the full set) |
| Dashed station outlines | kept |
| Garage checkbox ("Other vehicles parked at garages") | kept (which buses are parked comes from the relay) |
| Platte yard always folded into one count marker | kept (same) |
| "Combine overlapping badges" option | kept |
| Options remembered between visits | kept |

## Not carried over

| Feature | Status |
| --- | --- |
| Link out to a private status page | dropped (Chris's choice) |
| Push alerts ("Alert me before this stop") and the alert deep link | dropped (Chris's choice; may return later) |
| Board cards and the wall-display (kiosk) mode | dropped (Chris's choice) |
| Frequent-buses-bright mode | dropped (Chris's choice) |
| Service alerts | not now (Chris: must be very unobtrusive and must never show a wrong indication, such as a stop "closed" when the bus uses another station at the same stop) |
| Bunching flags, share a bus | not chosen |
| Polling a server for the viewport's vehicles; reload-when-a-new-version-ships helper | replaced by the relay's socket (the page has no polling and no server of its own) |

## The iPhone app, row by row

The native app (`ios/`, branch `ios/live-map`) is meant to match the live web map. This section goes through
every row above. **kept** means the app does what the web does; **changed** means it does the same job a
different way (the reason is given); **not matched** means the web does it and the app does not yet (the reason is
given). The rules the two share (finding, stop search, departures at a stop and at a station, minutes text,
choosing nearby stops, arrival minutes, which buses carry a minutes sign, delay bands and colours, whether the
rider is at a station, the box clock, saved stops, recovering missed updates) are checked by one set of examples
in `shared/fixtures/rules.json`, built from the web code by `node scripts/ios-rules.mjs --update` and run in
Node (`test/ios-rules.test.mjs`) and in Swift (`RulesTests.swift`), so a difference between them fails a test.

### Vehicles and the map

| Feature | iPhone |
| --- | --- |
| Badge with a solid pointer toward the service direction | kept (drawn in Core Graphics, no pointer when no direction) |
| Route colours | kept (`RouteColors.json`, made from `public/routes.mjs` by `scripts/ios-colors.mjs`) |
| Route name on a badge, a station's list and the cards | kept: the route's id, as the web's (`badgeStyle`: `label: route`), so the Free MetroRide says **FMR** and BOND says BOND, not the relay's short names ("MetroRide", "Bound"), which the search still matches |
| FreeRide endpoint-coded dots | kept (the end comes from the relay, else the headsign) |
| No-route vehicles as small dim dots | kept |
| Position age unknown, worded plainly | kept (a vehicle is "last known" by its own report: 120 s or older, or no report time) |
| Guessed route: orange ring; guessed FreeRide ringed | kept |
| One bar along the bottom (stations, route, stop or vehicle; close goes back a step) | changed: the bottom panel holds the vehicle card, the stop card, the departures card or the route bar, with the search field and the settings button; the station strip is an overlay under the status row at the top, because MapKit's map fills the screen and the strip must stay over it |
| Tap a line in a station's list to open its vehicle | kept |
| The picked stop's name and time above its ring ("Colfax & Logan · 5:05 AM") | kept: a marker of its own, drawn over every vehicle, as the web's tooltip is |
| Search, locate and settings buttons in the lower right | changed: locate is at the top right, the search field and the settings gear are in the bottom panel (thumb reach, iOS habit) |
| Zoom buttons hidden on phones | kept (the app has none; pinch only) |
| Zoom level and version, tap to copy debug info | changed: Settings has the version, a Debug information switch and a Copy button; the text holds the connection, vehicle count, feed age, revision, route shown, stop open, folded stations, whether the rider is at a station, metres per point and the settings |
| Stations in the bar with a count and the first few routes; tap for the whole list | kept (see the station rows below) |
| Status message only while not live | kept: the pill shows only while the map is not live (Reconnecting, Last known, Waiting for RTD, Connecting, Sample vehicles; live means a confirmed feed under 3 minutes old, as the web's old-data limit) and has a solid background with a border in the status colour, so the map's labels do not show through; a tap refreshes. The feed's age and a "Refresh vehicles now" button are in Settings under Debug information |
| Map opens at the last view | kept |
| Blue dot with accuracy circle, locate button | kept: the app asks for location when it opens, as the web page does (map.js getCurrentPosition at load, then a live watch), so the first launch shows the blue dot and the minutes on the buses coming to the nearby stops. The first reading moves the map once, to the rider and no farther out than zoom 15, unless the rider has already touched the map or something else (a vehicle, a stop, a route, a usual-trip banner) has framed it; later readings move the dot only. If permission is refused, nothing is said on open; the "Location unavailable" message stays for a tap on the arrow. The reading never leaves the phone |
| Pan, zoom, double-tap zoom, tap through a pile | kept |
| Only vehicles near the view are drawn | kept in effect: the app gives MapKit the whole set and MapKit draws the ones on screen |
| Closes the socket after a minute hidden, reopens on return | kept |
| Map keeps a followed bus in view | kept (a pan, pinch or double tap ends following) |
| Search: route (fit buses, line both directions, bar with count and how they are running, clear), fleet number, never remembered | kept (the line is drawn in both directions from the route's patterns in `stops.json`; the zoom to fit is never closer than zoom 14) |
| Find a stop by name or number, its next buses, minutes on those buses only | kept |
| From a stop in a bus's list to everything coming there; gate/track at a station; the stop photo | kept for "All arrivals here", gates and tracks, and the photo: on the stop card and, as on the web, a "Show me the stop" button next to "Back to bus" when the stop picked in a vehicle's list has one (fetched only on tap, with credit and licence links) |
| Saved stops | kept (a star on the stop card; listed in the search while nothing is typed; on that phone only) |

### The card and the stops

| Feature | iPhone |
| --- | --- |
| Slim vehicle bar, one tap opens the full card | kept |
| "Likely Route X to Y" with the evidence sentence | kept |
| How late or early, near which stop | kept |
| Upcoming stops in one scrolling list | kept (from the relay's trip request over the open socket) |
| Stops drawn on the map, tap to focus, Back to bus | kept |
| Route line through the trip's stops | kept |
| Lights up the tapped bus's route, fades the others | kept |
| Colour vehicles by delay (on time green, late red, early blue, unknown grey) | kept (Settings; the legend shows the four colours; the colours come from one table, `DelayBand.hex`, checked against the web's) |
| "Will I make my connection?": from a bus's card or the search, pick the bus to catch; the map then shows only those two, and one card says whether there is time; it goes on when the page is opened again | kept: the answers are the web's, since the rules (`Connection/ConnectionLogic.swift`) are a port of the pure functions of `public/connection.mjs` with its constants and words, and `ConnectionLogicTests.swift` runs every case of `test/connection.test.mjs` on the same numbers (ported by hand, not read from a shared file), plus the edges of each band (180, 179, 60, 59, -30, -31 seconds). The button is the ⇄ on a vehicle's card (VoiceOver: "I'm on this bus. Will I make my connection?") and one line at the top of the search while nothing is typed. With a position already known and exactly one bus beside the rider, that bus is taken ("Not your bus?" undoes it); with several there is a list; otherwise they tap their bus on the map. The app never asks for location for this. The list of what can be caught, the states of the card (coming, there, left, skipped, unknown, waiting dimmed, no live times for a while) and the words are the web's; the pair is kept on the phone only (`rtd-map-connection`, the web's shape, kept until 10 minutes past the later time) and deleted when the card is closed or it is over. Changed: a route is narrowed with its badge in the list, not by typing it in the search; the camera is the app's usual fit for a route (never closer than zoom 14, where the web goes to 16) and does not re-fit to a smaller area as the buses come together; a bus going the other way is not put last among those beside the rider, because the app has no heading to compare; the card is a native panel with Dynamic Type up to the accessibility sizes (rows stack instead of cutting text off), 44-point targets and the answer read first, and VoiceOver is told when the answer changes in kind, never on a new minute. While the phone is locked, the Lock Screen card below is what is kept true; opening the app goes straight to the two buses with the times last known until a fresh answer comes. A train keeps the same vehicle id from one trip to the next, so a followed bus is found by its trip and its id is only where to look first; riders are shown the plain number |
| "Will I make my connection?" on the Lock Screen and in the Dynamic Island | added, iPhone only (the web has no Lock Screen): a Live Activity starts by itself the moment the two buses are picked, with no setting and no extra tap. The Lock Screen says the answer and the time to spare first, large, then one line per bus with its badge, the stop and the clock time; the island shows the badge of the bus to catch and the minutes to spare, and both buses expanded. The words, bands and tones come from the same `verdictOf` and `ConnectionSay` the in-app card uses (both in `ios/Shared/ConnectionShared.swift`), and the tests compare them state by state. Tapping it opens the app on the two buses. One card at a time: following a vehicle ends this card (the pair is still followed in the app) and picking a pair ends a followed vehicle's card. Closing or changing the connection ends it at once; when the other bus has left it gets one last update ("The 15 has left") and iOS removes it about two minutes later. If the rider swipes it away the pair is still followed and the card is not started again for that pair. Kept true while the phone is locked the way a followed vehicle is (coarse background location started only from the foreground and only when location is already allowed, the two-hour limit, one light request for both stops every 30 seconds when either time is within 10 minutes, otherwise every minute, the phone's position never in a request). It says "Not updated" with the two last-known times and when from two minutes after the relay's last answer, and never keeps a yes nobody is updating. When the app can no longer update it (location not allowed, the time limit) it ends the card with that same "Not updated" content for iOS to remove. Location is never asked for; where it is not allowed the card goes to "Not updated" when the phone is locked, and one line under the card in the app says so. If Live Activities are off the connection still works and one line says so. A pair is its two trips, so a train that moves on to a new trip is another pair. Nothing on the card counts down by itself |

### Stations, yards, options

| Feature | iPhone |
| --- | --- |
| Station strip for Union Station, Civic Center, Decatur-Federal with a count marker on the map | kept (count and the first few routes; tap for the whole list; Decatur only when the web would show it). Every box starts as the slim line with the station's name; a tap opens it and it folds 15 s after the last touch; time, a map move or being off screen never opens it; at a station the departures open it by themselves and it stays open, and leaving folds it 15 s later (`BoxClock`, the port of `createBoxClock` from branch `feat/boxes-start-condensed`) |
| Departures at Union Station and Civic Center while the rider is there; a picked line puts minutes on its own vehicles | kept (by route and destination with gate or track; falls back to the vehicle list when the trip file is older than RTD's schedule, as the web does) |
| Tap a count marker to draw every vehicle, tap again to fold | kept (per station, forgotten on relaunch) |
| Dashed station outlines | kept: drawn in screen points as the web's (orange, 4 wide, dashed 10 on 7 off, round ends, no fill, 90% opaque); the first build used the map's own polygon renderer, which drew them about twice as thick and with long blurred dashes |
| Garage option | kept (Settings; off by default) |
| Platte yard always one count | kept (a count marker whatever the setting says; not shown while a route is picked, as on the web) |
| Combine overlapping badges | changed: the combined badge shows the routes in it but not a minutes sign, and the selected bus is never combined |
| Options remembered | kept (the three switches and the debug switch, on the phone) |

### Minutes and the published files

| Feature | iPhone |
| --- | --- |
| Minutes on the buses at the rider's nearby stops, by the web's rules (close in only, own buses only, gold when the trip's own vehicle reports, gray for RTD's prediction only) | kept; overlapping signs slide apart and are drawn in the web's order by a port of `badge-slide.mjs` (`BadgeSlide.swift`), run against the same examples as the web (`shared/fixtures/rules.json`, sections `badgeSlide` and `stackOrder`); the vehicle's own place never moves, only the badge's view |
| Zoom levels (Leaflet zoom) | changed: MapKit has no zoom number, so the app converts metres per point (3.674 = zoom 15, the limit for the minutes); a found stop opens at zoom 16. The web opens at zoom 14 (7.35 m/pt) and a first reading takes it to zoom 15 or closer; the app opens at about 5 m/pt and a first reading or the arrow takes it to street level. MapKit fits the region it is asked for inside the map's margins and returned 3.85 to 3.95 m/pt for an ask of 3.674 (5 to 8 per cent wider, outside the limit), so the app asks for 3.31 (10 per cent closer, `Framing.framedMetersPerPoint`) and keeps the limit at the web's 3.674; a unit test checks that a 10 per cent overshoot still shows the minutes |
| `stops.json`, `near-stops.json`, `station-trips.json`, `stop-photos.json` | kept: downloaded when first needed, cached, refreshed when changed (ETag), not bundled; a screen that needs one that cannot load says so plainly |
| Recovering missed updates on the same connection | kept: the app acknowledges only fully applied updates, asks for a sync on the same socket after a gap, a bad change or a mismatched tick, accepts the confirmation or a snapshot, and reconnects if the repair does not come in about five seconds or the relay ignores the request; the examples in `test/relay-ack.test.mjs` are run against the Swift code too |

### Not carried over

The rows dropped or not chosen for the web (status page link, push alerts, board cards and kiosk mode, frequent
buses bright, service alerts, bunching flags, polling helpers) are not in the app either. Live Activities,
notifications, My Rides and the Justride work are later steps in `docs/ios-plan.md`, built on another branch.

## Live Activity and following with the phone locked (rides branch)

| Web | iPhone app |
| --- | --- |
| No Lock Screen | new: Lock Screen and Dynamic Island card: badge, "to destination", the rider's stop, "5 min late · 3 stops away", a big "8 min" ("now" under a minute) with the predicted time. The stop is the one picked on the vehicle's card, else the closest stop near the rider (400 m) the trip has not reached, else the next stop, labelled "Next stop". Old data is worded as old, never as minutes |
| No background updates | new: while (and only while) a vehicle is followed, coarse background location keeps the app running with the phone locked (blue location indicator shown) and the light per-stop feed is read every 30-60 seconds; stops at the rider's stop (the card goes about 2 minutes later), on unfollow or dismissal, at the trip's end, when location is turned off and after 2 hours; the clock ends a card whose stop's time is more than 5 minutes past (10 for only the next stop) even when no answer comes. With no background following (location refused or off) the app ends the card as the phone is locked and gives iOS the removal time (2 minutes after the stop's time), then starts a new card when the app is opened before that. A card nobody can update says "Passed 8:06 AM" once its time has gone by. The position never leaves the phone. Not run on a phone yet |
