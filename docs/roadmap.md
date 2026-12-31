# Roadmap

What is being worked on, what comes next, and what was decided against. Updated 2026-12-30.
[parity.md](parity.md) lists every feature the map has today.

## Added in December 2026

| Pull request | What riders or the site got |
| --- | --- |
| [#41](https://github.com/datapolitical/rtd-live-map/pull/41) | The monthly map-tile job works again (its map source keeps builds for about a week, and the pinned date had expired), and the deploy check no longer fails because of whichever buses happen to be running |
| [#43](https://github.com/datapolitical/rtd-live-map/pull/43) | Stop times on Denver's clock, a plain card for vehicles RTD gives no route, old relay fallbacks removed |
| [#42](https://github.com/datapolitical/rtd-live-map/pull/42) | Departures at Union Station and Civic Center: route, destination, gate and minutes |
| [#44](https://github.com/datapolitical/rtd-live-map/pull/44) | The stop and station files are made from RTD's current schedule at every deploy, and checked daily. Departures at a station show even when the phone's location arrives before the first bus |
| [#45](https://github.com/datapolitical/rtd-live-map/pull/45) | Find a stop by name or number: what comes next there, and minutes on those buses, with no location needed |
| [#47](https://github.com/datapolitical/rtd-live-map/pull/47) | From a stop in a bus's list to everything coming there, and the gate or track of each line at every station. The map goes to the stop picked last, also when it was still on its way to another |
| [#48](https://github.com/datapolitical/rtd-live-map/pull/48) | A "See photo" link on a stop's own card, for a stop that has a photo |
| [#49](https://github.com/datapolitical/rtd-live-map/pull/49) | Saved stops: a star on a stop's card, listed in the search while nothing is typed. A busy stop's card is shorter |
| [#50](https://github.com/datapolitical/rtd-live-map/pull/50) | The browser checks run in a ready-made image, so none of them waits on a stalled Ubuntu download. Nothing changed on the map |
| [#67](https://github.com/datapolitical/rtd-live-map/pull/67) | Will I make my connection? Pick the bus you are on and the one you want to catch; one card follows both and says whether there is time |
| [rtd-system-map #1255](https://github.com/datapolitical/rtd-system-map/pull/1255) | Fewer buses without a route: the relay keeps what it needs to work routes out after a spell with nobody watching, and buses parked at the Englewood and Longmont yards are recognized |

## Rule for new features

They must not overpower the map. A new feature goes where somebody already is (a card, the search) before it goes on the map, and
costs nothing to look at for somebody who does not use it.

## In the relay (rtd-system-map)

- **How right RTD's predictions are.** A table, kept on Cloudflare, of what RTD predicted for a stop and when the bus really got there. With it
  "Will I make my connection?" can say how likely it is; until then it says the minutes to spare and what that usually means.
- **Trip numbers with no route.** Some vehicles report a trip that RTD answers nothing about. The map says so on their cards (#43).

Merging a change there does not put it live. The relay is deployed by hand, from mini: see "Deploy the Live relay" in that
repository's `docs/upkeep.md`.

## Later

- **Tell me before my stop.** An alert ahead of a chosen stop. Dropped from the first version, with the door left open.
- **Service alerts.** Only if they stay out of the way and are never wrong, such as calling a stop closed when the bus uses
  another stop at the same station. Route-level alerts are the likely first step.

## Decided against

Bunching flags, sharing a bus, a wall-display mode, frequent-buses-bright mode, and remembering a search between visits
(saved stops, #49, are kept because somebody asked for them by tapping a star).

Also not worth doing: reading Union Station's and Civic Center's departures from `stops.json` and dropping `station-trips.json`.
It would be one file less to make, but someone at a station would download about 129 KB instead of 42 KB.
