#!/usr/bin/env python3
"""Make public/station-trips.json: which trips leave from Union Station and Civic Center Station, and from where.

    python3 scripts/make-station-trips.py <gtfs dir> <out.json>

No times: only who (trip id), which route and destination, and which gate or track. A trip that ends at the
station, or that cannot be boarded there (pickup_type 1), is left out. The page takes every time from the live
feed and uses this file only to name what the feed's trip ids are. `ends` lists the trips that only arrive (or cannot be boarded), so the page can tell "ends here" from "not in this file".
"""
import csv, json, re, sys, os

gtfs, out = sys.argv[1], sys.argv[2]
rd = lambda name: csv.DictReader(open(os.path.join(gtfs, name), encoding="utf-8-sig"))

stops = {r["stop_id"]: r for r in rd("stops.txt")}
STATIONS = {"union": ("33727", set()), "civic": ("33701", {"99829"})}
station_of = {}
for sid, r in stops.items():
    for key, (parent, extra) in STATIONS.items():
        if r.get("parent_station") == parent or sid in extra or sid == parent:
            station_of[sid] = key

def gate(r):
    name = r["stop_name"]
    m = re.search(r"Track\s+(\S+)", name)
    if m:
        return "Trk " + m.group(1)
    m = re.search(r"Gate\s+(\S+)", name)
    if m:
        g = m.group(1)
        return g if re.match(r"[A-Za-z]", g) else "Gate " + g
    return ""

routes = {r["route_id"]: r for r in rd("routes.txt")}
trips = {r["trip_id"]: r for r in rd("trips.txt")}
last = {}
at = {}
for r in rd("stop_times.txt"):
    t, seq = r["trip_id"], int(r["stop_sequence"])
    if seq > last.get(t, 0):
        last[t] = seq
    if r["stop_id"] in station_of:
        at.setdefault(t, []).append((seq, r["stop_id"], r.get("pickup_type", "")))

route_list, route_idx, heads, head_idx = [], {}, [], {}
def idx(table, lst, v):
    if v not in table:
        table[v] = len(lst)
        lst.append(v)
    return table[v]

rows = []
ends = set()
gates = {}
for t, visits in at.items():
    tr = trips.get(t)
    if not tr:
        continue
    for seq, sid, pickup in visits:
        if seq == last[t] or pickup == "1":
            ends.add(t)
            continue
        station = station_of[sid]
        gates[sid] = gate(stops[sid])
        rows.append([t, sid, idx(route_idx, route_list, tr["route_id"]), idx(head_idx, heads, (tr.get("trip_headsign") or "").strip())])
feed = next(rd("feed_info.txt")).get("feed_version", "")
doc = {"v": 1, "feed": feed, "routes": route_list, "heads": heads,
       "stations": {k: sorted(sid for sid in {r[1] for r in rows} if station_of[sid] == k) for k in STATIONS},
       "gates": {sid: g for sid, g in gates.items() if g}, "ends": sorted(ends - {r[0] for r in rows}), "trips": rows}
json.dump(doc, open(out, "w"), separators=(",", ":"))
print(len(rows), "boardings;", {k: len(v) for k, v in doc["stations"].items()}, "stop ids;", os.path.getsize(out), "bytes")
