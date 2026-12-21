# Perf baseline

The tables below are the baseline (before any speed change); the "After" section follows them. Numbers are from CI runs on the preview of this branch
(GitHub-hosted runners, Chromium and WebKit from Playwright, viewport 402x800 at 2x, mobile emulation), 7 cold and 7 warm
loads per profile. "Cold" is a new browser context (empty cache); "warm" is a second load in the same context.
All times are milliseconds from navigation start. Median / worst of 7.

How to reproduce: open any page address with `?perf=1` (an overlay at the bottom shows the marks and every file's Resource
Timing; on a phone take a screenshot). `scripts/perf-run.mjs` and `scripts/perf-net.mjs` produce everything below; the CI job
`perf` uploads the artifact `perf-results` (results.json, results.md with every waterfall, a Chromium trace of a cold slow-4G
load, screenshots of the overlay).

Profiles: none; fast 4G = 9 Mbps down, 85 ms RTT; slow 4G = 1.6 Mbps down, 150 ms RTT, CPU 4x slower; WebKit unthrottled.

## Vehicles on screen (mark `first-vehicles`), cold

| profile | median | worst |
|---|---:|---:|
| Chromium, no throttle | 285 | 585 |
| Chromium, fast 4G | 450 | 618 |
| Chromium, slow 4G + CPU 4x | 1387 | 1427 |
| WebKit 402, no throttle | 245 | 683 |

Warm medians: 147 / 332 / 713 (slow 4G) / 141 ms. The map is not finished when the vehicles are: the last visible tile lands
(`tiles-loaded`) at 269 / 954 / 3882 / 232 ms.

## Milestones (cold, median / worst)

| milestone | none | fast 4G | slow 4G | WebKit |
|---|---|---|---|---|
| document response end | 58 / 121 | 102 / 273 | 176 / 207 | 78 / 286 |
| socket created (`ws-start`) | 100 / 193 | 225 / 399 | 509 / 547 | 135 / 490 |
| socket open | 209 / 283 | 322 / 547 | 678 / 717 | 234 / 611 |
| first message received | 209 / 283 | 397 / 605 | 1121 / 1159 | 234 / 624 |
| first message decoded | 274 / 575 | 439 / 608 | 1354 / 1391 | 237 / 674 |
| Leaflet ready | 241 / 563 | 426 / 595 | 1310 / 1347 | 200 / 625 |
| map created | 244 / 567 | 429 / 599 | 1323 / 1362 | 208 / 635 |
| first vehicles drawn | 285 / 585 | 450 / 618 | 1387 / 1427 | 245 / 683 |
| first tile | 262 / 587 | 875 / 1043 | 3447 / 3523 | 220 / 673 |
| all visible tiles | 269 / 595 | 954 / 1123 | 3882 / 3935 | 232 / 684 |
| font ready | 248 / 571 | 435 / 603 | 1340 / 1378 | 216 / 646 |

Own files transferred cold: 138 KB in 13 requests (document 1.7, map.js 27.5, leaflet.js 43.4, font 35.3, app.css 7.8,
leaflet.css 3.8, the other modules about 18), plus 12 OSM tiles of about 30 KB each (about 360 KB; the browser does not
expose cross-origin tile sizes, the 30 KB figure is from a direct fetch).

## Critical path to vehicles on screen (slow 4G, cold, median run)

1. The document arrives at 175 ms. Its head requests map.js, relay.mjs, display.mjs, two stylesheets and leaflet.js together.
2. leaflet.js (43 KB) takes 629 ms to download because it shares the 1.6 Mbps link with the other files; it ends at 1286 ms.
   Leaflet ready 1310, map created 1323. Nothing that draws can start before this.
3. The relay's first frame is already in the browser at 1121 ms (the socket was created at 509 ms), but the page code that
   decodes and draws it is not ready until 1310 ms. Decoded 1354, drawn 1387.
4. Tiles are requested only after the map exists (1338 ms) and take until 3441 ms (first) / 3882 ms (last).

Unthrottled and on fast 4G the gate is the same: map.js's own imports (map-core, facility, routes, freeride, facilities) are
discovered only after map.js arrives and are not preloaded, so they form a second request wave (starting at 102 ms
unthrottled, 255 ms on fast 4G, 605 ms on slow 4G).

## After (speed-1)

CI run 50749564235 on the preview of the `speed-1` branch, same profiles, **3 runs per profile** (the baseline above used 7;
the job was cut to 3 to fit the time left, so medians of 3 are noisier, and the runners that day were visibly slower: the
unthrottled socket open is 350 ms against 209 ms in the baseline). Median of 3, ms from navigation start. "Warm" is a second
open in the same browser context after the offline helper (service worker) had installed: the page, its files and the first
tiles come from the phone's cache, and the last relay snapshot is drawn at once. Baseline in brackets.

| | none cold | none warm | fast 4G cold | fast 4G warm | slow 4G cold | slow 4G warm | WebKit cold | WebKit warm |
|---|---|---|---|---|---|---|---|---|
| socket created (`ws-start`) | 206 [100] | 15 [53] | 112 [225] | 10 [190] | 199 [509] | 43 [359] | 72 [135] | 8 [50] |
| socket open | 350 [209] | 112 [142] | 248 [322] | 130 [303] | 461 [678] | 211 [581] | 263 [234] | 125 [134] |
| first message | 351 [209] | 114 [142] | 303 [397] | 147 [328] | 888 [1121] | 329 [697] | 263 [234] | 127 [135] |
| vehicles on screen | 528 [285] | 42 [147] | 541 [450] | 36 [332] | 1189 [1387] | 129 [713] | 329 [245] | 46 [141] |
| live vehicles on screen | 528 | 116 | 541 | 149 | 1190 | 340 | 329 | 131 |
| first tile | 322 [262] | 56 [95] | 879 [875] | 51 [291] | 3252 [3447] | 142 [581] | 272 [220] | 65 [110] |
| last visible tile | 330 [269] | 60 [96] | 950 [954] | 55 [291] | 3677 [3882] | 142 [583] | 273 [232] | 85 [117] |

What the numbers say:

- Socket first: the socket is created at 199 ms on slow 4G (509 before) and 112 ms on fast 4G (225): it no longer waits for the stylesheets.
- Warm opens: vehicles on screen at 129 ms on slow 4G (713 before) and 36 ms on fast 4G (332 before). These are the last-seen snapshot
  (marked "Last seen ... ago"); the live vehicles replace it at 340 ms on slow 4G (329 ms of which is the relay's first frame).
- Cold slow 4G: vehicles 1189 ms (1387 before), tiles requested at about 1170 ms (1338 before). The link is the limit: about 150 KB
  of own files plus 360 KB of tiles share 1.6 Mbps.
- Cold unthrottled and fast 4G: vehicles are not faster in this run (528 against 285; 541 against 450). The socket and first
  message are earlier or equal in the fast 4G case, so the difference is not the relay; the runners were slower in this run
  (socket open +140 ms unthrottled) and 3 runs cannot separate that from a real regression. Treat these two cells as unresolved.
- Font: the 35 KB font now starts after the first tiles are in (it competed with them on slow 4G).

The offline helper tags what it serves (`x-rtd-source: cache` or `network`); in WebKit a repeat load showed all 16 own files from
`cache` (the preview's webkit job, `coldCheck`). `?cold=1` (with `?perf=1`) skips the last-seen snapshot and asks the helper to
fetch with no-store; in WebKit the first file came from the network but the other 15 were still tagged `cache`, so that door is not
confirmed there (the worker's logic is covered by `test/sw.test.mjs`).

Socket upgrade through the Pages Function, `scripts/perf-net.mjs`, fresh connections: from Denver 111 ms to a 101 against
77 ms for a plain request (+35 ms); from the CI runner (IAD) 108 ms against 43 ms (+65 ms). The function hop to the Durable
Object costs 35 to 65 ms per open. Option, not changed here: route `/live/stream` straight to the relay Worker on the custom
domain with a Worker route, skipping the Pages Function.

## Biggest time sinks (slow 4G, cold)

| # | what | cost |
|---|---|---|
| 1 | leaflet.js download shares the link with five other files and gates the map | ends 1286 ms; 629 ms of download for 43 KB |
| 2 | Relay socket is created late: the inline script waits for the two stylesheets before it (`ws-start` 509 ms; stylesheets end at 431 and 505 ms; the document ended at 175 ms) | socket created about 330 ms after the HTML arrived; the first frame then waits 233 ms for the page code |
| 3 | Tiles: the map is blank until the first tile; 12 tiles share the link | first tile 3447 ms, last 3882 ms (2.1 to 2.5 s after the vehicles) |
| 4 | Two-wave module loading (map.js, then its imports) | second wave starts at 605 ms; each wave costs one RTT (150 ms) |
| 5 | No cache lifetime on own files: a warm load revalidates every file (HTTP 304, 0.3 KB each) | warm slow 4G: 36 requests, 12 own files revalidated, vehicles at 713 ms (cold 1387) |

Unthrottled there is no sink worth the name: 285 ms median, mostly request round trips. The CPU is not a sink (below).

## Relay (WebSocket)

Measured with `scripts/perf-net.mjs` from a Denver machine (page served by the DEN colo) and from CI runners (served by PDX
and ORD).

| | value |
|---|---|
| socket connect (fresh, incl. TLS) | 68 ms (DEN, warm DNS); 77 ms (ORD); 84 ms (PDX); 736 ms on the first ever connection from the Denver machine (DNS and TLS cold) |
| open to first frame | 0.4 to 4 ms: the relay sends its snapshot as soon as the socket is accepted |
| first frame (snapshot) | 14.8 to 15.2 KB gzipped, 74 to 77 KB decoded, about 300 to 320 vehicles, route table, alerts |
| second frame | arrived about 0.6 s later in the long local run: an update with 258 changed rows |
| steady updates | every 10.6 s; 3.6 to 4.2 KB gzipped (median 3.8 KB), 22 to 24 KB decoded |
| what an update carries | deltas, not the whole fleet: about 155 changed rows (full rows), about 130 `[id, time]` pairs for vehicles that only refreshed their timestamp, 0 to 2 removals. About half the fleet changes every update, so an update is about a quarter of a snapshot in bytes |
| ticks (nothing changed) | none seen in 2 minutes |
| page colo | DEN from Denver (cf-ray suffix); PDX and ORD from the two CI runs |
| plain request RTT to the page | 29 to 61 ms median from the runners, 40 to 90 ms from Denver |

The relay does not name where the Durable Object runs: the 101 response carries only cf-ray (the edge colo) and no other
header, and `/cdn-cgi/trace` describes the edge. The script compares fresh-connection medians for the socket upgrade against a
plain request (the upgrade also makes the edge call the object). From Denver the difference is not measurable (-25 ms; noise on
home internet). From the ORD runner the upgrade is 53 ms slower than a plain request (101 ms against 48 ms). With the first
frame arriving 0.4 ms after open, the object itself answers quickly. This is consistent with an object near Denver or the
central US rather than Oregon or Chicago, but it does not establish a location.

## OSM tiles

One z13 tile, 5 requests per host, from Denver and from CI. All four hosts answered from OSM's cache (`x-cache: HIT`, age
about 9 h) with the same 30 KB tile and `max-age=91645`.

| host | first request (DNS+TLS), Denver / CI | later median, Denver | later median, CI |
|---|---:|---:|---:|
| tile.openstreetmap.org | 109 / 42 ms | 37 ms | 12 ms |
| a.tile | 56 / 32 ms | 23 ms | 10 ms |
| b.tile | 64 / 38 ms | 18 ms | 11 ms |
| c.tile | 76 / 34 ms | 13 ms | 9 ms |

No host is meaningfully faster; the subdomains are not a cost. Under the throttled profiles tile time is bandwidth, not latency.

## Runtime per relay update (75 s per profile, 7 updates each)

| profile | process (median / worst) | decode (median) | long tasks | main-thread ms per update |
|---|---|---|---:|---|
| none | 1.7 / 1.8 ms | 0.5 ms | 0 | 9.2 |
| fast 4G | 1.4 / 1.7 ms | 0.6 ms | 0 | 8.8 |
| slow 4G + CPU 4x | 6.8 / 20 ms | 2.4 ms | 0 | 39 |
| WebKit | 2 / 4 ms | 1 ms | n/a | n/a |

"process" is the page's whole handling of one state (build vehicle objects, markers, station strip, badge layout), measured
inside the page; the very first one is the largest (19.5 ms on slow 4G). "Main-thread ms per update" is Chromium's total task
time in the window divided by the number of updates, so it includes everything else the page did in those 10 s (timers,
animation, the location ripple) and is an upper bound for the update. Marker DOM: 31 to 38 marker nodes (24 to 35 badges) for
about 310 vehicles, because only vehicles near the view are drawn; 264 to 304 DOM nodes in all. No long task (over 50 ms) at 4x CPU.

Chromium trace (cold slow 4G, artifact `trace-cold-slow4g.json`), main-thread time in inclusive ms: RunTask 332,
EvaluateScript 41, Layout 33, UpdateLayoutTree 16, Paint 12, ParseHTML 5.

## Not measured

- A real phone on cellular or Wi-Fi: open `?perf=1` on the phone and send a screenshot.
- Where the Durable Object runs, exactly (see above).
- WebKit CPU time and long tasks (not exposed), and WebKit under network throttling (Playwright WebKit has none).
- Cross-origin tile TTFB and size in the waterfall (OSM sends no Timing-Allow-Origin); tile rows show start and end only.
- Whether CDP throttling slows WebSocket frames: the first frame arrived 443 ms after the socket opened on slow 4G, which
  suggests the 15 KB frame shared the throttled link, but it was not isolated.
- Runner hardware and network are faster and steadier than a phone; the unthrottled numbers are a floor.

## Full generated tables and waterfalls

### Milestones, ms from navigation start (median / worst)

#### cold

| milestone | chromium-none | chromium-fast4g | chromium-slow4g | webkit-none |
|---|---|---|---|---|
| ws-start | 100 / 193 | 225 / 399 | 509 / 547 | 135 / 490 |
| ws-open | 209 / 283 | 322 / 547 | 678 / 717 | 234 / 611 |
| first-message | 209 / 283 | 397 / 605 | 1121 / 1159 | 234 / 624 |
| first-decoded | 274 / 575 | 439 / 608 | 1354 / 1391 | 237 / 674 |
| leaflet-ready | 241 / 563 | 426 / 595 | 1310 / 1347 | 200 / 625 |
| map-created | 244 / 567 | 429 / 599 | 1323 / 1362 | 208 / 635 |
| first-vehicles | 285 / 585 | 450 / 618 | 1387 / 1427 | 245 / 683 |
| first-tile | 262 / 587 | 875 / 1043 | 3447 / 3523 | 220 / 673 |
| tiles-loaded | 269 / 595 | 954 / 1123 | 3882 / 3935 | 232 / 684 |
| font-ready | 248 / 571 | 435 / 603 | 1340 / 1378 | 216 / 646 |
| responseEnd | 58 / 121 | 102 / 273 | 176 / 207 | 78 / 286 |
| domContentLoaded | 248 / 572 | 434 / 603 | 1340 / 1380 | 216 / 649 |
| load | 269 / 595 | 954 / 1123 | 3882 / 3935 | 232 / 684 |
| transferred KB | 138.2 (25 req) | 138.2 (25 req) | 138.2 (25 req) | 139.1 (26 req) |

#### warm

| milestone | chromium-none | chromium-fast4g | chromium-slow4g | webkit-none |
|---|---|---|---|---|
| ws-start | 53 / 69 | 190 / 192 | 359 / 373 | 50 / 231 |
| ws-open | 142 / 199 | 303 / 317 | 581 / 599 | 134 / 343 |
| first-message | 142 / 199 | 328 / 407 | 697 / 716 | 135 / 343 |
| first-decoded | 143 / 200 | 329 / 408 | 701 / 721 | 137 / 345 |
| leaflet-ready | 90 / 171 | 285 / 287 | 555 / 575 | 84 / 272 |
| map-created | 91 / 173 | 286 / 288 | 560 / 580 | 100 / 274 |
| first-vehicles | 147 / 204 | 332 / 411 | 713 / 735 | 141 / 350 |
| first-tile | 95 / 178 | 291 / 293 | 581 / 603 | 110 / 297 |
| tiles-loaded | 96 / 178 | 291 / 293 | 583 / 608 | 117 / 297 |
| font-ready | 94 / 176 | 291 / 368 | 577 / 594 | 110 / 279 |
| responseEnd | 13 / 31 | 88 / 91 | 156 / 161 | 29 / 43 |
| domContentLoaded | 95 / 176 | 290 / 291 | 573 / 596 | 105 / 279 |
| load | 96 / 178 | 291 / 366 | 583 / 608 | 117 / 297 |
| transferred KB | 3.8 (36 req) | 3.8 (36 req) | 3.8 (36 req) | 4.7 (27 req) |

### Waterfall: Chromium, no throttle, cold, median run (first vehicles at 285 ms)

| start | TTFB | download | end | size KB | file |
|---:|---:|---:|---:|---:|---|
| 0 | 71 | 0 | 71 | 1.7 | / (document) |
| 76 | 158 | 1 | 238 | 27.5 | /map.js |
| 76 | 25 | 1 | 105 | 5.0 | /relay.mjs |
| 76 | 55 | 0 | 135 | 4.7 | /display.mjs |
| 76 | 33 | 0 | 113 | 3.8 | /vendor/leaflet/leaflet.css |
| 77 | 52 | 0 | 132 | 7.7 | /app.css |
| 77 | 26 | 1 | 160 | 43.4 | /vendor/leaflet/leaflet.js |
| 135 | 44 | 1 | 182 | 35.3 | /vendor/fonts/NotoSans-latin.woff2 |
| 239 | 12 | 0 | 252 | 1.5 | /freeride.mjs |
| 239 | 13 | 0 | 253 | 1.7 | /facility.mjs |
| 239 | 16 | 0 | 256 | 1.7 | /map-core.mjs |
| 239 | 13 | 0 | 254 | 2.5 | /routes.mjs |
| 239 | 21 | 0 | 262 | 1.8 | /facilities.mjs |
| 269 | - | - | 288 | 0 | https://a.tile.openstreetmap.org/14/3413/6217.png |
| 269 | - | - | 280 | 0 | https://c.tile.openstreetmap.org/14/3412/6217.png |
| 269 | - | - | 287 | 0 | https://b.tile.openstreetmap.org/14/3413/6218.png |
| 269 | - | - | 281 | 0 | https://c.tile.openstreetmap.org/14/3414/6218.png |
| 269 | - | - | 286 | 0 | https://a.tile.openstreetmap.org/14/3412/6218.png |
| 269 | - | - | 286 | 0 | https://b.tile.openstreetmap.org/14/3414/6217.png |
| 270 | - | - | 282 | 0 | https://c.tile.openstreetmap.org/14/3413/6216.png |
| 270 | - | - | 282 | 0 | https://c.tile.openstreetmap.org/14/3413/6219.png |
| 270 | - | - | 287 | 0 | https://b.tile.openstreetmap.org/14/3412/6216.png |
| 270 | - | - | 287 | 0 | https://b.tile.openstreetmap.org/14/3412/6219.png |
| 270 | - | - | 289 | 0 | https://a.tile.openstreetmap.org/14/3414/6216.png |
| 270 | - | - | 290 | 0 | https://a.tile.openstreetmap.org/14/3414/6219.png |

Marks: ws-start 133, ws-open 223, first-message 224, first-decoded 274, leaflet-ready 262, map-created 266, first-vehicles 285, first-tile 286, tiles-loaded 294, font-ready 270

Warm median run (first vehicles at 147 ms): 36 requests, 0 from cache, 12 own-origin files revalidated over the network.

| start | TTFB | download | end | size KB | file |
|---:|---:|---:|---:|---:|---|
| 0 | 12 | 1 | 13 | 0.3 | / (document) |
| 17 | 8 | 0 | 26 | 0.3 | /display.mjs |
| 17 | 9 | 0 | 26 | 0.3 | /relay.mjs |
| 17 | 9 | 0 | 27 | 0.3 | /map.js |
| 17 | 34 | 0 | 52 | 0.3 | /vendor/leaflet/leaflet.css |
| 17 | 29 | 0 | 48 | 0.3 | /app.css |
| 17 | 9 | 0 | 57 | 0.3 | /vendor/leaflet/leaflet.js |
| 53 | 8 | 0 | 62 | 0.3 | /map-core.mjs |
| 53 | 10 | 0 | 64 | 0.3 | /facility.mjs |
| 53 | 8 | 0 | 62 | 0.3 | /freeride.mjs |
| 53 | 11 | 0 | 66 | 0.3 | /routes.mjs |
| 53 | 22 | 0 | 77 | 0.3 | /facilities.mjs |
| 54 | 8 | 0 | 63 | 0.3 | /vendor/fonts/NotoSans-latin.woff2 |

Critical path to vehicles on screen (the frame is decoded only after map.js adopts the socket, so the page code gates it): document ends 71; last script before the map code ran: /facilities.mjs ends 262; Leaflet ready 262, map created 266; first frame arrived 224, decoded 274; vehicles drawn 285. Gate: the page code (scripts downloaded and run, map created); from the gate to vehicles drawn 19 ms (decode + draw). Tiles start 269 ms and the last lands 294 ms.

Runtime over 75 s: 7 updates; process ms median 1.7 worst 1.8; decode ms median 0.5 worst 0.9; long tasks 0 (total 0 ms, worst -); main thread ms in window {"task":64.2,"script":2.2,"layout":5.4,"style":2.8}, per update 9.2; marker nodes 36, badges 29, DOM nodes 298.

### Waterfall: Chromium, fast 4G (9 Mbps, 85 ms RTT), cold, median run (first vehicles at 450 ms)

| start | TTFB | download | end | size KB | file |
|---:|---:|---:|---:|---:|---|
| 0 | 96 | 3 | 99 | 1.7 | / (document) |
| 103 | 85 | 48 | 240 | 27.5 | /map.js |
| 103 | 85 | 25 | 218 | 5.0 | /relay.mjs |
| 103 | 85 | 24 | 217 | 4.7 | /display.mjs |
| 104 | 85 | 20 | 212 | 3.8 | /vendor/leaflet/leaflet.css |
| 104 | 85 | 30 | 223 | 7.8 | /app.css |
| 104 | 85 | 110 | 418 | 43.4 | /vendor/leaflet/leaflet.js |
| 225 | 85 | 102 | 414 | 35.3 | /vendor/fonts/NotoSans-latin.woff2 |
| 241 | 85 | 15 | 342 | 1.7 | /map-core.mjs |
| 241 | 85 | 16 | 343 | 1.7 | /facility.mjs |
| 241 | 85 | 19 | 346 | 1.5 | /freeride.mjs |
| 241 | 85 | 20 | 347 | 1.8 | /facilities.mjs |
| 241 | 85 | 27 | 354 | 2.5 | /routes.mjs |
| 435 | - | - | 931 | 0 | https://a.tile.openstreetmap.org/14/3413/6217.png |
| 435 | - | - | 936 | 0 | https://b.tile.openstreetmap.org/14/3413/6218.png |
| 435 | - | - | 941 | 0 | https://c.tile.openstreetmap.org/14/3412/6217.png |
| 435 | - | - | 952 | 0 | https://b.tile.openstreetmap.org/14/3414/6217.png |
| 435 | - | - | 902 | 0 | https://a.tile.openstreetmap.org/14/3412/6218.png |
| 435 | - | - | 913 | 0 | https://c.tile.openstreetmap.org/14/3413/6219.png |
| 435 | - | - | 938 | 0 | https://c.tile.openstreetmap.org/14/3413/6216.png |
| 435 | - | - | 945 | 0 | https://c.tile.openstreetmap.org/14/3414/6218.png |
| 435 | - | - | 882 | 0 | https://b.tile.openstreetmap.org/14/3412/6219.png |
| 435 | - | - | 946 | 0 | https://a.tile.openstreetmap.org/14/3414/6216.png |
| 435 | - | - | 954 | 0 | https://b.tile.openstreetmap.org/14/3412/6216.png |
| 435 | - | - | 929 | 0 | https://a.tile.openstreetmap.org/14/3414/6219.png |

Marks: ws-start 223, ws-open 321, first-message 397, first-decoded 439, leaflet-ready 424, map-created 428, first-vehicles 450, first-tile 882, tiles-loaded 955, font-ready 435

Warm median run (first vehicles at 332 ms): 36 requests, 0 from cache, 12 own-origin files revalidated over the network.

| start | TTFB | download | end | size KB | file |
|---:|---:|---:|---:|---:|---|
| 0 | 86 | 2 | 88 | 0.3 | / (document) |
| 97 | 85 | 2 | 184 | 0.3 | /map.js |
| 97 | 85 | 3 | 186 | 0.3 | /relay.mjs |
| 97 | 85 | 6 | 189 | 0.3 | /display.mjs |
| 97 | 85 | 6 | 188 | 0.3 | /vendor/leaflet/leaflet.css |
| 97 | 85 | 4 | 187 | 0.3 | /app.css |
| 97 | 85 | 2 | 276 | 0.3 | /vendor/leaflet/leaflet.js |
| 189 | 85 | 7 | 282 | 0.3 | /map-core.mjs |
| 189 | 85 | 2 | 277 | 0.3 | /freeride.mjs |
| 189 | 85 | 4 | 280 | 0.3 | /facility.mjs |
| 189 | 85 | 6 | 281 | 0.3 | /routes.mjs |
| 189 | 85 | 3 | 278 | 0.3 | /facilities.mjs |
| 190 | 85 | 9 | 284 | 0.3 | /vendor/fonts/NotoSans-latin.woff2 |

Critical path to vehicles on screen (the frame is decoded only after map.js adopts the socket, so the page code gates it): document ends 99; last script before the map code ran: /vendor/leaflet/leaflet.js ends 418; Leaflet ready 424, map created 428; first frame arrived 397, decoded 439; vehicles drawn 450. Gate: the page code (scripts downloaded and run, map created); from the gate to vehicles drawn 22 ms (decode + draw). Tiles start 435 ms and the last lands 955 ms.

Runtime over 75 s: 7 updates; process ms median 1.4 worst 1.7; decode ms median 0.6 worst 0.6; long tasks 0 (total 0 ms, worst -); main thread ms in window {"task":61.5,"script":2.2,"layout":5.5,"style":2.9}, per update 8.8; marker nodes 38, badges 31, DOM nodes 304.

### Waterfall: Chromium, slow 4G (1.6 Mbps, 150 ms RTT, CPU 4x), cold, median run (first vehicles at 1387 ms)

| start | TTFB | download | end | size KB | file |
|---:|---:|---:|---:|---:|---|
| 0 | 163 | 12 | 175 | 1.7 | / (document) |
| 185 | 150 | 264 | 603 | 27.5 | /map.js |
| 185 | 150 | 129 | 468 | 4.7 | /display.mjs |
| 185 | 150 | 137 | 476 | 5.0 | /relay.mjs |
| 188 | 150 | 92 | 431 | 3.8 | /vendor/leaflet/leaflet.css |
| 188 | 150 | 167 | 505 | 7.8 | /app.css |
| 188 | 150 | 629 | 1286 | 43.4 | /vendor/leaflet/leaflet.js |
| 513 | 150 | 581 | 1256 | 35.3 | /vendor/fonts/NotoSans-latin.woff2 |
| 605 | 150 | 87 | 843 | 1.7 | /map-core.mjs |
| 605 | 150 | 118 | 873 | 1.7 | /facility.mjs |
| 605 | 150 | 102 | 858 | 1.5 | /freeride.mjs |
| 605 | 150 | 147 | 903 | 2.5 | /routes.mjs |
| 606 | 150 | 109 | 865 | 1.8 | /facilities.mjs |
| 1338 | - | - | 3761 | 0 | https://a.tile.openstreetmap.org/14/3413/6217.png |
| 1338 | - | - | 3775 | 0 | https://b.tile.openstreetmap.org/14/3413/6218.png |
| 1338 | - | - | 3851 | 0 | https://c.tile.openstreetmap.org/14/3412/6217.png |
| 1339 | - | - | 3610 | 0 | https://a.tile.openstreetmap.org/14/3412/6218.png |
| 1339 | - | - | 3903 | 0 | https://b.tile.openstreetmap.org/14/3414/6217.png |
| 1339 | - | - | 3843 | 0 | https://c.tile.openstreetmap.org/14/3413/6216.png |
| 1339 | - | - | 3888 | 0 | https://c.tile.openstreetmap.org/14/3414/6218.png |
| 1339 | - | - | 3438 | 0 | https://b.tile.openstreetmap.org/14/3412/6219.png |
| 1339 | - | - | 3738 | 0 | https://c.tile.openstreetmap.org/14/3413/6219.png |
| 1339 | - | - | 3880 | 0 | https://a.tile.openstreetmap.org/14/3414/6216.png |
| 1339 | - | - | 3918 | 0 | https://b.tile.openstreetmap.org/14/3412/6216.png |
| 1340 | - | - | 3783 | 0 | https://a.tile.openstreetmap.org/14/3414/6219.png |

Marks: ws-start 509, ws-open 678, first-message 1121, first-decoded 1354, leaflet-ready 1310, map-created 1323, first-vehicles 1387, first-tile 3441, tiles-loaded 3920, font-ready 1340

Warm median run (first vehicles at 713 ms): 36 requests, 0 from cache, 12 own-origin files revalidated over the network.

| start | TTFB | download | end | size KB | file |
|---:|---:|---:|---:|---:|---|
| 0 | 151 | 6 | 157 | 0.3 | / (document) |
| 173 | 150 | 14 | 338 | 0.3 | /map.js |
| 173 | 150 | 7 | 330 | 0.3 | /relay.mjs |
| 174 | 150 | 21 | 345 | 0.3 | /display.mjs |
| 174 | 150 | 28 | 352 | 0.3 | /app.css |
| 174 | 150 | 36 | 360 | 0.3 | /vendor/leaflet/leaflet.css |
| 174 | 150 | 6 | 510 | 0.3 | /vendor/leaflet/leaflet.js |
| 366 | 150 | 8 | 524 | 0.3 | /vendor/fonts/NotoSans-latin.woff2 |
| 369 | 150 | 12 | 532 | 0.3 | /map-core.mjs |
| 369 | 150 | 41 | 562 | 0.3 | /facility.mjs |
| 370 | 150 | 26 | 547 | 0.3 | /freeride.mjs |
| 370 | 150 | 19 | 539 | 0.3 | /routes.mjs |
| 370 | 150 | 34 | 554 | 0.3 | /facilities.mjs |

Critical path to vehicles on screen (the frame is decoded only after map.js adopts the socket, so the page code gates it): document ends 175; last script before the map code ran: /vendor/leaflet/leaflet.js ends 1286; Leaflet ready 1310, map created 1323; first frame arrived 1121, decoded 1354; vehicles drawn 1387. Gate: the page code (scripts downloaded and run, map created); from the gate to vehicles drawn 64 ms (decode + draw). Tiles start 1338 ms and the last lands 3920 ms.

Runtime over 75 s: 7 updates; process ms median 6.8 worst 20; decode ms median 2.4 worst 3.6; long tasks 0 (total 0 ms, worst -); main thread ms in window {"task":273.8,"script":3.4,"layout":29.7,"style":12.1}, per update 39.1; marker nodes 31, badges 25, DOM nodes 264.

### Waterfall: WebKit 402 wide, no throttle, cold, median run (first vehicles at 245 ms)

| start | TTFB | download | end | size KB | file |
|---:|---:|---:|---:|---:|---|
| 0 | 73 | 5 | 78 | 1.7 | / (document) |
| 81 | 17 | 1 | 100 | 27.6 | /map.js |
| 81 | 61 | 2 | 145 | 5.0 | /relay.mjs |
| 82 | 25 | 0 | 107 | 4.7 | /display.mjs |
| 82 | 42 | 0 | 125 | 7.7 | /app.css |
| 82 | 49 | 0 | 132 | 3.9 | /vendor/leaflet/leaflet.css |
| 83 | 22 | 2 | 107 | 43.4 | /vendor/leaflet/leaflet.js |
| 132 | 30 | 0 | 162 | 0.6 | /manifest.json |
| 145 | 12 | 1 | 158 | 1.7 | /facility.mjs |
| 145 | 18 | 0 | 163 | 1.8 | /facilities.mjs |
| 145 | 18 | 0 | 163 | 1.7 | /map-core.mjs |
| 145 | 24 | 0 | 169 | 2.5 | /routes.mjs |
| 145 | 27 | 0 | 172 | 35.3 | /vendor/fonts/NotoSans-latin.woff2 |
| 145 | 51 | 1 | 197 | 1.5 | /freeride.mjs |
| 212 | - | - | 216 | 0 | https://a.tile.openstreetmap.org/14/3413/6217.png |
| 212 | - | - | 220 | 0 | https://a.tile.openstreetmap.org/14/3412/6218.png |
| 212 | - | - | 225 | 0 | https://c.tile.openstreetmap.org/14/3412/6217.png |
| 212 | - | - | 226 | 0 | https://c.tile.openstreetmap.org/14/3413/6219.png |
| 212 | - | - | 227 | 0 | https://c.tile.openstreetmap.org/14/3414/6218.png |
| 212 | - | - | 227 | 0 | https://c.tile.openstreetmap.org/14/3413/6216.png |
| 212 | - | - | 229 | 0 | https://b.tile.openstreetmap.org/14/3412/6216.png |
| 212 | - | - | 230 | 0 | https://b.tile.openstreetmap.org/14/3414/6217.png |
| 212 | - | - | 231 | 0 | https://b.tile.openstreetmap.org/14/3413/6218.png |
| 213 | - | - | 220 | 0 | https://a.tile.openstreetmap.org/14/3414/6216.png |
| 213 | - | - | 220 | 0 | https://a.tile.openstreetmap.org/14/3414/6219.png |
| 213 | - | - | 231 | 0 | https://b.tile.openstreetmap.org/14/3412/6219.png |

Marks: ws-start 135, ws-open 234, first-message 234, first-decoded 237, leaflet-ready 200, map-created 208, first-vehicles 245, first-tile 220, tiles-loaded 232, font-ready 216

Warm median run (first vehicles at 141 ms): 27 requests, 0 from cache, 10 own-origin files revalidated over the network.

| start | TTFB | download | end | size KB | file |
|---:|---:|---:|---:|---:|---|
| 0 | 28 | 1 | 29 | 1.7 | / (document) |
| 32 | - | - | 32 | 0 | /map.js |
| 32 | - | - | 33 | 0 | /relay.mjs |
| 33 | - | - | 33 | 0 | /display.mjs |
| 34 | 7 | 1 | 42 | 0.3 | /manifest.json |
| 34 | 9 | 0 | 43 | 0.3 | /vendor/leaflet/leaflet.css |
| 34 | 9 | 1 | 44 | 0.3 | /app.css |
| 34 | 10 | 0 | 44 | 0.3 | /vendor/leaflet/leaflet.js |
| 46 | - | - | 46 | 0 | /vendor/leaflet/leaflet.js |
| 48 | 27 | 0 | 86 | 0.3 | /vendor/fonts/NotoSans-latin.woff2 |
| 49 | 22 | 0 | 81 | 0.3 | /facility.mjs |
| 49 | 23 | 0 | 82 | 0.3 | /freeride.mjs |
| 49 | 24 | 0 | 83 | 0.3 | /routes.mjs |
| 49 | 27 | 0 | 86 | 0.3 | /facilities.mjs |
| 49 | 47 | 0 | 106 | 0.3 | /map-core.mjs |

Critical path to vehicles on screen (the frame is decoded only after map.js adopts the socket, so the page code gates it): document ends 78; last script before the map code ran: /freeride.mjs ends 197; Leaflet ready 200, map created 208; first frame arrived 234, decoded 237; vehicles drawn 245. Gate: the relay's first frame arriving; from the gate to vehicles drawn 11 ms (decode + draw). Tiles start 212 ms and the last lands 232 ms.

Runtime over 75 s: 7 updates; process ms median 2 worst 4; decode ms median 1 worst 2; long tasks 0 (total 0 ms, worst -); main thread ms in window {"task":null,"script":null,"layout":null,"style":null}, per update null; marker nodes 31, badges 24, DOM nodes 268.

### Chromium trace, cold slow 4G: main-thread ms by event (inclusive)

{"RunTask":332,"ParseHTML":5,"EvaluateScript":41,"v8.compile":0,"v8.compileModule":0,"FunctionCall":12,"UpdateLayoutTree":16,"Layout":33,"PrePaint":8,"Paint":12,"Layerize":17,"Commit":18}

overlay-chromium: drew 41 lines

overlay-webkit: drew 42 lines

