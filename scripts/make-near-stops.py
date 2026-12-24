"""The stops the map's arrival minutes are chosen from, from RTD's GTFS feed.
Usage: python3 scripts/make-near-stops.py <gtfs dir> <out.json> [sidecar.json]
Writes public/near-stops.json: {"v":1,"feed":"<feed version>","routes":[route ids],"groups":[[lat*1e5,lng*1e5,[stop ids],[route index*2+direction_id,...]],...]}.
 - only stops that have trips in the feed's stop_times (RTD lists stops no trip serves);
 - a station's gates and platforms are one place: stops sharing a parent_station, and stops with no parent that
   share a "... Station" name within 300 m of each other; every other stop is a place of its own;
 - a place sits at the middle of its stops, and lists the routes and directions its stops serve.
The optional sidecar (not part of the site) lists weekday 16:55-17:15 arrivals per stop, for judging clutter."""
import csv, json, sys, os, math, collections
d, out = sys.argv[1], sys.argv[2]
rows = lambda n: csv.DictReader(open(os.path.join(d, n), encoding="utf-8-sig", newline=""))
feed = next(rows("feed_info.txt"))["feed_version"]
served = set()
serves = collections.defaultdict(set)  # stop id -> {(route id, direction id)}
tinfo = {t["trip_id"]: (t["route_id"], t["direction_id"] or "0") for t in rows("trips.txt")}
side = collections.defaultdict(list)
if len(sys.argv) > 3:
    wk = {r["service_id"] for r in rows("calendar.txt") if r["monday"] == "1" and r["friday"] == "1"}
    trips = {t["trip_id"]: (t["route_id"], t["direction_id"]) for t in rows("trips.txt") if t["service_id"] in wk}
for st in rows("stop_times.txt"):
    served.add(st["stop_id"])
    if st["trip_id"] in tinfo:
        serves[st["stop_id"]].add(tinfo[st["trip_id"]])
    if len(sys.argv) > 3 and st["trip_id"] in trips:
        h, m, s = (int(x) for x in st["arrival_time"].split(":"))
        sec = h * 3600 + m * 60 + s
        if 16 * 3600 + 55 * 60 <= sec <= 17 * 3600 + 15 * 60:
            side[st["stop_id"]].append([st["trip_id"], trips[st["trip_id"]][0], trips[st["trip_id"]][1], sec])
stops = {s["stop_id"]: s for s in rows("stops.txt") if s["stop_id"] in served and s["stop_lat"] and s["location_type"] in ("", "0")}
metres = lambda a, b: math.hypot((float(a["stop_lat"]) - float(b["stop_lat"])) * 111320, (float(a["stop_lon"]) - float(b["stop_lon"])) * 111320 * math.cos(math.radians(39.7)))
buckets = collections.defaultdict(list)
for sid, s in stops.items():
    if s["parent_station"]:
        buckets["p:" + s["parent_station"]].append(sid)
    elif "Station" in s["stop_name"]:
        key = "n:" + s["stop_name"]
        # one name can be two places (a line's two ends); join only stops near the first one
        for k in (key, key + "#2", key + "#3"):
            if not buckets[k] or metres(stops[buckets[k][0]], s) <= 300:
                buckets[k].append(sid)
                break
    else:
        buckets["s:" + sid].append(sid)
groups = []
routes = {}
for ids in buckets.values():
    if not ids:
        continue
    lat = sum(float(stops[i]["stop_lat"]) for i in ids) / len(ids)
    lng = sum(float(stops[i]["stop_lon"]) for i in ids) / len(ids)
    codes = sorted({routes.setdefault(r, len(routes)) * 2 + int(dr) for i in ids for r, dr in sorted(serves[i])})  # sorted: the same feed always gives the same file
    groups.append([round(lat * 1e5), round(lng * 1e5), sorted(ids), codes])
groups.sort(key=lambda g: (g[0], g[1]))
json.dump({"v": 1, "feed": feed, "routes": sorted(routes, key=routes.get), "groups": groups}, open(out, "w"), separators=(",", ":"))
print(len(stops), "stops in", len(groups), "places;", os.path.getsize(out), "bytes")
if len(sys.argv) > 3:
    json.dump(side, open(sys.argv[3], "w"), separators=(",", ":"))
