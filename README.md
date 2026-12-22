# RTD Live Map

Every Denver RTD bus and train, live on a map. Short name on a phone's home
screen: **Live**.

Tap a bus to see its route, how full it is, how late it is and its upcoming stops,
drawn on the map. The tapped bus's route lights up and the other routes fade. Buses
RTD's feeds give no trip for show their likely route with a question mark ("15?")
and a dashed outline, and the card says why the guess was made. An option colours
every vehicle by delay.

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

It is built to be quick. The map draws at once at the last place you looked, or
downtown. A tiny script in the page head opens the socket before anything else
loads, and the first frame from the relay draws the vehicles. Nothing waits on your
location or on a fetch. The targets are the first vehicle on screen within 1.5
seconds of a cold open and a tapped bus's stops within 1 second; the WebKit check
in CI measures both at 375, 402 and 430 pixels wide.

There is no build step. `public/` is the site, `functions/live/stream.js` hands the
page's WebSocket to the relay, and the Leaflet map library and the font are in
`public/vendor/`.

- `public/relay.mjs` decodes the relay's messages (the only place that knows the wire format)
- `public/display.mjs` is what the page says about a vehicle: badge, card text, delay bands, route lighting
- `public/map.js` is the map itself
- `docs/parity.md` lists every feature of the older private map and where it stands here

## The relay contract

The relay is documented in the "Live data" section of `DESIGN.md` in
[datapolitical/rtd-system-map](https://github.com/datapolitical/rtd-system-map). The
relay is the source of truth: when it changes, the page follows. Where the page
still works something out itself because the relay doesn't send it yet, the spot
carries a `TODO(relay PR #1031)` comment and `docs/parity.md` lists it.

## Tests

    node --test

They cover the relay's messages, the card text, inferred buses, delay colours, route
lighting, the Cloudflare function, and a check that nothing private has crept into
the tree. No dependencies, no browser.

`scripts/webkit-check.mjs` is the speed check. It needs Playwright and a deployed
page: `PREVIEW_URL=https://... node scripts/webkit-check.mjs`.

## Deploying

The site is a Cloudflare Pages project named `rtd-live-map`, with the Durable Object
`LIVE_ROOM` bound to the relay worker `rtd-system-map-live` (see `wrangler.jsonc`).

GitHub Actions (`.github/workflows/ci.yml`) runs the tests on every push and pull
request. With the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`
set, a pull request deploys a preview and the WebKit check runs against it (numbers and
screenshots are uploaded as an artifact), and a push to `main` deploys production.
Without the secrets those jobs say so and end green.

To deploy by hand: `npx wrangler pages deploy public --project-name rtd-live-map`
(that serves the page without map tiles; the CI deploy adds them).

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
  render tiles. On pull requests that touch `tiles/`, the workflow only draws a few dozen
  tiles beside OpenStreetMap's for a look at the style (artifact `compare`).
- `/styles.html` lets you pick a base map (OSM, ours light, ours dark) and times its first
  screen on the device, cold and warm.

The custom domain (live.chrisfnicholson.com) is added in the Cloudflare dashboard.

## Data and credits

Vehicle and stop data are RTD's. Map tiles and the yard outlines are
OpenStreetMap contributors'. Route colours are from RTD's published GTFS.

## Dark map tuner

`/dark-tuner` (a test page, not linked from the map) draws the dark map live in the browser with MapLibre, from a small
extract of central Denver, using the very style code that draws the tiles (`tiles/style.mjs`; the build copies it, with
`tiles/tuner.mjs`, to `/tile-style/`). Sliders and presets change the palette at once; the live vehicles sit on top. The
extract, MapLibre's CSP build and the fonts' glyph files are made by the `tuner-data` workflow into the release asset
`tuner-data.tar`, which `scripts/fetch-tiles.sh` puts under `/tuner-data/` in the deploy; only this page loads them.
