# RTD Live Map

Every Denver RTD bus and train, live on a map. Short name on a phone's home
screen: **Live**.

Tap a bus to see its route, how full it is, how late it is and its upcoming stops,
drawn on the map. The tapped bus's route lights up and the other routes fade. Buses
RTD's feeds give no route for show their likely route as usual with an orange ring
outside the badge, and the card says why the guess was made. A guessed FreeRide
shows as the FreeRide circle for the end the relay is fairly sure of, ringed, and as
the plain unassigned marker, ringed, until it is sure. Only guesses have the ring.
An option colours every vehicle by delay.

## How it works

The page is only a view. It never works out what is happening on the network.
Everything about the network comes from the RTD system map's Live relay, a
Cloudflare Durable Object that polls RTD for the whole network every 10 seconds and
pushes it over one WebSocket: the vehicles, each one's trip (known from RTD's feeds,
or guessed and marked as a guess), occupancy, delay, whether it is parked at a
garage, the FreeRide's end, and a table of route names. Colour is the page's own
choice and lives in `public/routes.mjs`; a route the table doesn't list gets the
default colour and still shows the relay's name for it.

Tapping a bus sends its trip id over the same socket and the relay answers with the
stops, from a 15-second shared cache or one call to RTD.

A magnifying-glass button in the lower right opens a search box. Type a route (`15`, `bond`, `colfax`) to show only that
route: the map fits to its buses, its line is drawn in both directions, and the bar
along the bottom says how many are out and clears the filter. Type a fleet number
(`6142`, two digits or more) to jump to that bus, wherever it is, and open its card. The
search works on what the page already has (stops need one file, see "Finding a stop") and is never
remembered: a fresh open always shows everything. Only a stop somebody saved with its star is kept. It is loaded after the first vehicles
are drawn (or when the search button is first tapped), so it never delays them.

It is built to be quick. The map draws at once at the last place you looked, or
downtown. A tiny script in the page head opens the socket before anything else
loads, and the first frame from the relay draws the vehicles. Nothing waits on your
location or on a fetch. The targets are the first vehicle on screen within 1.5
seconds of a cold open and a tapped bus's stops within 1 second; the WebKit check
in CI measures both at 375, 402 and 430 pixels wide.

`public/` is the source and runs as it is. `npm run build` (`scripts/build.mjs`) turns it
into `dist/`, which is what gets deployed: files get a content hash in their name and the
commit and build time go into the `build-info` tag. `functions/live/stream.js` hands the
page's WebSocket to the relay, `functions/live/gtfs-rt/TripUpdate.pb.js` hands RTD's trip updates
from the relay to trip planners at `/live/gtfs-rt/TripUpdate.pb` (the relay's contract: DESIGN.md,
"Live data: the TripUpdate feed for other apps"), and the Leaflet map library and the font are in
`public/vendor/`.

- `public/relay.mjs` decodes the relay's messages (the only place that knows the wire format)
- `public/display.mjs` is what the page says about a vehicle: badge, card text, delay bands, route lighting
- `public/map.js` is the map itself
- `public/find.mjs` is the search: which routes and buses a typed word matches, in what order, and which trips to ask for to draw a route's line (pure functions)
- `public/find-ui.mjs` is the search box's glue: the results list, the chip, the route's line and the view to return to
- `docs/parity.md` lists every feature of the older private map and where it stands here

## The relay contract

The relay is documented in the "Live data" section of `DESIGN.md` in
[datapolitical/rtd-system-map](https://github.com/datapolitical/rtd-system-map). The
relay is the source of truth: when it changes, the page follows. Garages, the FreeRide's
end, delays, route guesses and route names all come from it; the page only shows them.

The page also tells the relay what it has applied (the optional `ack` and `sync` messages, "Optional fleet
acknowledgements" in that section). After each update from the socket that it drew, it sends the update's number.
When it misses an update (a gap in the numbers, or a tick with a different number than its own) or cannot apply or
draw one, it keeps the vehicles on screen and asks on the same socket for a complete snapshot, instead of dropping
the connection. If no repair arrives within about 5 seconds, or the relay ignores these messages (an older one),
it falls back to opening a new socket with back-off, as it always did. `public/relay.mjs` has the details and
`test/relay-ack.test.mjs` the cases.

When RTD's app feed fails, the relay serves whole updates from RTD's public feed until it recovers. That feed calls rail
lines by RTD's internal ids (`101E`) and gives no direction name and no headsign. The page reads those ids as the letters,
and keeps showing the direction and headsign the relay gave for each trip before the switch. A page opened during such
a spell has nothing to remember, so it shows no direction pointers until the app feed is back.
`test/fallback-names.test.mjs` has the cases.

## Tests

    node --test

They cover the relay's messages, the card text, inferred buses, delay colours, route
lighting, the search, the Cloudflare function, and a check that nothing private has crept into
the tree. No dependencies, no browser.

`scripts/webkit-check.mjs` is the speed check. It needs Playwright and a deployed
page: `PREVIEW_URL=https://... node scripts/webkit-check.mjs`.

## Deploying

The site is a Cloudflare Pages project named `rtd-live-map`, with the Durable Object
`LIVE_ROOM` bound to the relay worker `rtd-system-map-live` (see `wrangler.jsonc`).

GitHub Actions (`.github/workflows/ci.yml`) needs the repository secrets
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Without them the deploy jobs say so and
end green. Tests run on every push and pull request. A pull request deploys a preview and
the WebKit checks run against it (numbers and screenshots are uploaded as an artifact).

A push to `main` does not reach production until the real page has passed its checks:

1. `test`: unit tests.
2. `build`: `dist/` is built once, with the map tiles, and uploaded.
3. `stage`: that `dist/` goes to a Pages preview deployment (branch `gate-main`), not production.
4. `verify`: the WebKit checks (`scripts/webkit-check.mjs`, `scripts/stale-scenarios.mjs`, `scripts/guess-looks.mjs`) run against it.
5. `production`: `scripts/deploy-gate.mjs` decides. Only if tests, build, staging and checks all
   passed, and `main` has not moved on, the same `dist/` is deployed. Then the job waits up to
   five minutes for https://live.chrisfnicholson.com to serve the commit in its `build-info` tag.

A failed, skipped or cancelled step blocks production, and the run is red. Assertions and the
stale-data scenarios block. The search and the stations' line are checked on scripted vehicles (`scripts/test-feed.mjs`), so
they never depend on the hour; first vehicle, tap to stops and the vehicle bar are checked on live data. A slow first-vehicle or tap-to-stops time is a warning unless it is
far past its target (10 s and 4 s). If no vehicle is drawn and the page has no errors, `scripts/live-control.mjs` reads the live
feed from Node and counts vehicles in the opening view: 3 or more fails the check (the feed has
vehicles and this build did not draw them); fewer, or a feed that cannot be reached (overnight,
relay down), is a warning, so a fix can still ship during an outage. Before any browser check, a
plain GET of `/live/stream` on the staged deployment must return 426; anything else fails. A failed check
is retried once, and the log and run summary say so. Runs on `main` queue rather than cancel,
and a run whose commit is no longer the head of `main` does not deploy.

Emergency path: Actions, ci, Run workflow, branch `main`, tick `skip_checks`. The unit tests and
the build still run; staging and the browser checks are skipped. Leave it unticked otherwise.

To deploy by hand: `npm run build && npx wrangler pages deploy dist --project-name rtd-live-map`.
(that serves the page without map tiles; the CI deploy adds them).

## The station boxes

Union Station and Civic Center each have a box at the top of the map while they are in view. It has two modes
(`public/departures.mjs`; the page's side is in `public/map.js`):

- **Away from the station, or with no position:** the vehicles there now. The page opens with the boxes folded to one slim
  line ("Union Station ▾ | Civic Center ▾"), a station that comes into view later is on the line too, and a tap opens the
  box. An opened box folds again after 15 seconds without a touch. Nothing else opens it: not the time, not the map
  moving, not its station having been off screen for a while.
- **At the station** (within 120 m, until 180 m away): what leaves next, by route and destination, with the gate or track.
  Gold minutes are a trip whose own vehicle is reporting; gray minutes are RTD's prediction with no vehicle reporting yet. A
  tap opens the whole list; picking a line folds the box and puts minutes only on that line's vehicles.

Every time comes from the live feed. `public/station-trips.json` only says which route, destination and gate a trip id is; it is
made from RTD's GTFS by `scripts/make-station-trips.py` (see "The schedule files"). When most of the trips in the feed are not in that file (it is older than
RTD's current schedule), the box shows the vehicle list instead of a wrong or half-empty departure list.

## Finding a stop

The search takes a stop's name ("colfax broadway", "union station") or its number, and needs no location. The stops closest to
the middle of the map come first. Picking one marks it, puts minutes on its own buses only, and lists what comes next: route,
destination and minutes, gold when that trip's own vehicle is reporting. Tapping a line opens its bus.

The same card opens from a bus: pick a stop in its list, then "All arrivals here". At a station each line says which gate,
track or street it leaves from; a route that leaves from two has a line for each. A stop on the street that has a photo says
"See photo" beside its number.

The star on the card saves the stop. Saved stops are listed in the search while nothing is typed, and nowhere else: the map shows
nothing of them. They are kept on that phone only (`localStorage`), never sent anywhere. `public/saved-stops.mjs` has the list.

- `public/stops.json` (`scripts/make-stops.py`) has the stops, the gates of the stations, and the route, destination and last stop
  of every RTD trip. It is fetched when somebody types in the search box, opens it with stops saved, or picks a stop on a bus's card, never before.
- `public/stops.mjs` has the logic; `find-ui.mjs` and `map.js` the page's side. Times come only from the live feed.
- A trip that ends at the stop, lets nobody board there, is canceled, or is not in the file is left out.
- `test/stops.test.mjs` and `scripts/find-stop-check.mjs` (the `find-stop` CI job) check it.

## Will I make my connection?

Say which bus you are on and which one you want to catch, and one card follows both and says whether you will make it.

- **Which bus you are on**: the ⇄ button in that bus's bar (in words in its opened card), or the line in the search while nothing is typed. From
  the search the only bus beside you is taken for yours ("Not your bus?" asks instead); with several you pick one, or tap yours on the map. The
  bus's own trip says which way it is going.
- **Which one you want**: the card lists what you can catch at the stops you have left, with the minutes to spare: first the routes that cross
  yours, in the order you get to them, then those along the same street. Pick one, narrow the list with a route's badge, or tap the other bus on the map.
- **From then on the map shows those two buses and the stop, and nothing else.** The card has the answer, when you get there and when the other
  one leaves, updated about every ten seconds. The map keeps both in view as they move; moved by hand it stays put until "Show both". Once you are
  there only the other bus is left, and when that one has gone, or the card is closed, the whole map is back.
- **Opened again** (another app, a locked phone, a closed page) it goes straight back to the two buses with new times. It is kept on that phone
  only, until ten minutes after the other bus has left.

Every time comes from the relay. The minutes to spare are the other bus's time, less yours, less the walk (a straight line at walking pace,
with a third added for the streets). Three minutes or more reads "You should make it", one or more "You'll probably make it", about none
"It will be close", and less "You'll probably miss it". Those bands are a rule of thumb, not a measured chance. There is no answer while the
data is old, RTD gives no time for one of the two, or either skips the stop.

- `public/connection.mjs` has the logic and the words (`verdictOf` has the bands), `public/connection-ui.mjs` the page's side. They are fetched on the first use.
- `test/connection.test.mjs` and `scripts/connection-check.mjs` (the `connection` CI job) check it.

## The schedule files

`public/near-stops.json` (which stops the arrival minutes are chosen from), `public/station-trips.json` and `public/stops.json`
(see "Finding a stop") come from RTD's published schedule. They carry no times. The copies in the repository are what the tests and pull request previews use; the
production build makes fresh ones with `scripts/refresh-schedule.mjs`:

- It downloads RTD's schedule, makes the three files, refuses them if they look broken (most stops, routes or trips gone, a station
  missing), and runs the tests that read them.
- If any of that fails, the build goes on with the live site's current copy, or with the repository's if that is no good either,
  and leaves a warning on the run.
- `.github/workflows/schedule.yml` looks once a day whether the live site's files still match RTD's schedule, and starts a normal
  deploy of `main` (with every check) when they don't.

To remake the repository's copies: `node scripts/refresh-schedule.mjs`.

## Show me the stop

Someone waiting may not know which side of the street or which corner their stop is on. In the card of a vehicle that is
coming to one of the person's nearby stops (the stop its minutes bubble is for), a small button, "Show me the stop", opens a
photo of that stop over the map, with the stop's name and which way vehicles there travel. The button is there only when
the position is known and that stop has a photo; the photo is fetched only on the tap.

- `public/stop-photos.json` lists the stops that have photos (ids, names, directions, and the address the photos are served
  from). It is loaded once, after the first vehicles and `near-stops.json`. `scripts/make-stop-photos.py` makes it, and the
  web copies of the photos (WebP, at most 1200 px on the longest side, no metadata), from a folder of source photos and RTD's
  GTFS; the paths are arguments.
- The photos are not in this repository or in the site's deploy. They are static files in their own Cloudflare Pages
  project, `rtd-live-map-stops` (a Pages site holds up to 20,000 files; the tiles take most of this one), under `/v1/`,
  with a year's cache. Deploy them with `wrangler pages deploy <dir> --project-name rtd-live-map-stops`, where `<dir>`
  holds `v1/` and a `_headers` file. A changed photo gets a new folder and a new list; the current one is `v3/`. Keep the previous folder online until the page
  that uses the new one has been out for at least a week: a tab that is already open keeps the old address.
- Where the photos come from: they are from the RTD stop survey, whose images are from Mapillary (CC BY-SA 4.0). The web
  copies are cropped (the lower part of the original, where the car and the viewer's own controls are, is cut off) and
  shrunk. The dialog says so under every photo, with links to Mapillary and to the licence, because the survey does not
  say which photo came from where. Copies that still showed the viewer's search box or map inset are trimmed by
  `scripts/make-stop-photos.py` (it finds them by their colours and keeps the sign, shelter or bench from the detection
  boxes), or left out of the list when they can't be trimmed without cutting those.
- `public/stop-photos.mjs` has the logic (which stop the button is for, the list's format) and the dialog;
  `test/stop-photos.test.mjs` and `scripts/stop-photo-check.mjs` (the `stop-photo` CI job) check them.

## Map tiles

The map draws its own tiles, in a light and a dark style that follow the phone's setting
(`public/early-map.js`). They are made from OpenStreetMap data (the Protomaps daily build)
by MapLibre GL in headless Chromium, cut into 512 px WebP files, for the part of the
district within 1 km of RTD service (`public/tile-coverage.js`, made by
`tiles/make-coverage.py` from RTD's GTFS and the district boundary). Outside that the map
shows its plain background.

- Zoom 10-15 are loose files under `/tiles/img/<style>/<z>/<x>/<y>.webp`.
- Zoom 16 is packed into a few PMTiles archives under 25 MiB each (Cloudflare Pages' file
  limit) at `/tiles/pm/<style>/`, named in `/tiles/manifest/<style>.json`. That file names one
  small hashed index (`index-<hash>.json`, every tile's archive, byte offset and length)
  that the page fetches when idle after its first paint, for the style in use; a zoom 16
  tile is then one range request into its archive. Range requests work on the custom domains but not on
  `*.pages.dev` (there the map stops at zoom 15).
- Nothing is committed. The `tiles` workflow (Actions, Run workflow; also the first of each
  month) draws everything and publishes it as the asset `tiles.tar` of the release `tiles`;
  `scripts/fetch-tiles.sh` puts it into `dist/tiles` in every deploy. Normal pushes never
  render tiles. `scripts/tile-date.mjs` picks the Protomaps build: the monthly run and a run by hand use the newest one (all
  three sets, zoom 9-17, from the same build); checks and test pages use the date in `tiles/DATA_DATE` while Protomaps still
  has it, and the newest after that. The new tiles go live with the next deploy. On pull requests that touch `tiles/`, the workflow only draws a few dozen
  tiles beside OpenStreetMap's for a look at the style (artifact `compare`).

The custom domain (live.chrisfnicholson.com) is added in the Cloudflare dashboard.

## Data and credits

Vehicle and stop data are RTD's. Map tiles and the yard outlines are
OpenStreetMap contributors'. Route colours are from RTD's published GTFS.

## License

The code is under the MIT license (see `LICENSE`). The map data is OpenStreetMap contributors' under the
[ODbL](https://opendatacommons.org/licenses/odbl/). The stop photos are from Mapillary under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Vehicle and schedule data are RTD's. The libraries
bundled in `public/vendor/` keep their own licenses: Leaflet (BSD-2-Clause), PMTiles (BSD-3-Clause) and the Noto Sans
font (SIL Open Font License 1.1, `public/vendor/fonts/OFL.txt`).
