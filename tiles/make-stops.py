"""Bus stops for the map tiles, from RTD's GTFS feed.
Usage: python3 make-stops.py <gtfs dir with stops/routes/trips/stop_times> <out.json>
Writes {"bus": [[lon, lat], ...], "rail": [[lon, lat], ...]}.
Rail = stops served by a tram, subway or rail route (route_type 0, 1, 2); a platform with a parent station is
reported as its parent, so a station is one point. Bus = every other stop that has no parent station and is not
itself served by rail."""
import csv, json, sys, os

d, out = sys.argv[1], sys.argv[2]
rows = lambda n: csv.DictReader(open(os.path.join(d, n), encoding="utf-8-sig", newline=""))

rail_routes = {r["route_id"] for r in rows("routes.txt") if r["route_type"] in ("0", "1", "2")}
rail_trips = {t["trip_id"] for t in rows("trips.txt") if t["route_id"] in rail_routes}
served_rail = set()
for st in rows("stop_times.txt"):
    if st["trip_id"] in rail_trips:
        served_rail.add(st["stop_id"])

stops = {s["stop_id"]: s for s in rows("stops.txt")}
rail_ids = set()
for sid in served_rail:
    s = stops.get(sid)
    if not s:
        continue
    rail_ids.add(s["parent_station"] or sid)
    rail_ids.add(sid)

pt = lambda s: [round(float(s["stop_lon"]), 6), round(float(s["stop_lat"]), 6)]
rail, bus = [], []
for sid, s in stops.items():
    if not s["stop_lat"] or not s["stop_lon"]:
        continue
    if s["location_type"] == "1" or s["parent_station"]:
        if s["location_type"] == "1" and sid in rail_ids:
            rail.append(pt(s))
        continue
    if sid in rail_ids:
        rail.append(pt(s))
    elif s["location_type"] in ("", "0"):
        bus.append(pt(s))
json.dump({"bus": bus, "rail": rail}, open(out, "w"), separators=(",", ":"))
print(f"bus stops: {len(bus)}, rail stations: {len(rail)}")
