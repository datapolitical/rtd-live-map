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

## The card and the stops

| Feature | Status |
| --- | --- |
| Vehicle card: a slim bar along the bottom (route, destination, how late, next stop); one tap opens vehicle number, how full, how old the position is and every stop | changed (route name from the relay's route table when it sends one; the page's list is the fallback) |
| "Likely Route X to Y" and the evidence sentence for an inferred bus | kept |
| How late or early, near which stop | kept (delay comes from the relay once it sends one; until then a bus whose stops are loaded gets it from them) |
| Upcoming stops, all in one scrolling list in the opened card | changed (over the open socket, from the relay's trip request) |
| Stops drawn on the map, tap a stop (list or map) to focus it, "Back to bus" | kept |
| Route line drawn through the trip's stops | new |
| Lights up the route of the tapped bus; other routes fade | new (Chris's version of route focus) |
| Colour vehicles by delay (on time green, late red, early blue, unknown grey) | new, option (works for every bus once the relay sends delay per vehicle; until then only for buses whose stops are loaded) |

## Stations, yards, options

| Feature | Status |
| --- | --- |
| Station strip for Union Station, Civic Center and Decatur-Federal with the vehicles at each, and a count marker on the map | kept |
| Departures in the box at Union Station and Civic Center while the person is there; a picked line puts minutes on its own vehicles only | new |
| Tap a station count marker (or its strip section) to draw every vehicle there as its own badge; tap again to fold back | added (per hub, resets on reload; counts stay the full set) |
| Dashed station outlines | kept |
| Garage checkbox ("Other vehicles parked at garages") | kept (which buses are parked comes from the relay's garage flag once it sends one; until then the page checks the yard outlines) |
| Platte yard always folded into one count marker | kept (same note) |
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

## Waiting on the relay

These come from the relay change in rtd-system-map PR #1031 (worker rtd-system-map-923), open
when this was written. The page already reads its columns and route table (`public/relay.mjs`,
the only place that knows the wire format) and falls back to working them out itself while the
relay doesn't send them; those fallbacks carry a TODO and go when #1031 is deployed:

- trips known from RTD's feeds, shown as known rather than guessed
- the guess sent in the first snapshot
- garage flags
- the FreeRide end
- delay per vehicle
- the route table (short name, long name, mode, aliases, Loop Extra divisions)
