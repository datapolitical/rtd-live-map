"""Every stop a rider can board at, by name and number, and what every trip is: for finding a stop and listing what comes next.
Usage: python3 scripts/make-stops.py <gtfs dir> <near-stops.json> <out.json>
Writes public/stops.json (public/stops.mjs reads it; it is fetched only when somebody searches):
  {"v":1,"feed":..., "routes":[...], "heads":[...], "names":[...], "dirs":["","eastbound",...],
   "places":[[name, dir, lat*1e5, lng*1e5, [stop ids], [route, ...], [where, ...]], ...],
   "patterns":[[route, head, last stop id, [stops where nobody may board]], ...],
   "trips":[gap, count, pattern, ...]}
 - names, dirs, routes, heads and patterns are given by their place in their list;
 - places are the ones near-stops.json has (a station's gates and platforms are one place), less the stops where every trip
   ends or lets nobody board; a place of one stop also says which way its buses travel;
 - where: for a place of several stops, what tells each of them apart ("Gate B", "Track 2", "S Broadway & W Alameda Ave"), in the
   order of the ids; "" when RTD gives nothing but the station's own name. Left out when all are "";
 - trips: RTD numbers its trips, and those of one route and destination mostly run in sequence. Each three numbers are a run:
   how far its first trip is past the end of the run before, how many trips follow each other, and their pattern.
   A number in no run is a trip this file does not know."""
import collections, csv, json, os, re, sys

gtfs, near_file, out = sys.argv[1:4]
rows = lambda name: csv.DictReader(open(os.path.join(gtfs, name), encoding="utf-8-sig", newline=""))
feed = next(rows("feed_info.txt"))["feed_version"]
stops = {r["stop_id"]: r for r in rows("stops.txt")}
trips = {r["trip_id"]: r for r in rows("trips.txt")}
near = json.load(open(near_file, encoding="utf-8"))
if near["feed"] != feed:
    sys.exit(f"{near_file} is from another feed ({near['feed']}, not {feed})")

last, last_stop, closed, calls = {}, {}, collections.defaultdict(set), collections.defaultdict(set)
for r in rows("stop_times.txt"):
    trip, seq = r["trip_id"], int(r["stop_sequence"])
    if trip not in trips:
        continue
    if seq > last.get(trip, -1):
        last[trip], last_stop[trip] = seq, r["stop_id"]
    if r["pickup_type"] == "1":
        closed[trip].add(r["stop_id"])
    calls[trip].add(r["stop_id"])

board = collections.defaultdict(set)  # stop id -> route ids a rider can board there
for trip, ids in calls.items():
    for sid in ids - closed[trip] - {last_stop[trip]}:
        board[sid].add(trips[trip]["route_id"])

class Table:
    def __init__(self, first=()):
        self.items, self.index = list(first), {v: i for i, v in enumerate(first)}
    def __call__(self, value):
        if value not in self.index:
            self.index[value] = len(self.items)
            self.items.append(value)
        return self.index[value]

routes, heads, names, dirs, patterns = Table(), Table(), Table(), Table([""]), Table()

def heading(stop):
    way = stop["stop_desc"].replace("Vehicles Travelling", "").strip().lower()
    return f"{way}bound" if way in ("north", "south", "east", "west", "northeast", "northwest", "southeast", "southwest") else ""

SIDES = {"N": "Northbound", "S": "Southbound", "E": "Eastbound", "W": "Westbound"}
PLAIN = {"n", "s", "e", "w", "st", "ave", "av", "blvd", "rd", "dr", "pkwy", "way", "ct", "pl", "street", "station", "stn", "pnr", "light", "rail"}
bare = lambda name: {w for w in re.split(r"[^a-z0-9]+", name.lower()) if w and w not in PLAIN}

def where(stop, station):
    """What tells one stop of a station from the others: its gate or track, or the street it is on."""
    name = " ".join(stop["stop_name"].split())
    m = re.search(r"\b(Gate|Track) ([A-Z]?\d+|[A-Z])$", name)
    if m:
        return f"{m[1]} {m[2]}"
    m = re.search(r"\b([NSEW])-Bound$", name)
    if m:
        return SIDES[m[1]]
    m = re.search(r"\b(?:Station|Stn|PnR) (.+)$", name) # "Center Track", "Loop"
    if m:
        return m[1]
    return "" if re.search(r"\b(?:Station|Stn|PnR)$", name) or bare(name) == bare(station) else name

places = []
for lat, lng, ids, _ in near["groups"]:
    ids = [i for i in ids if board.get(i)]
    if not ids:
        continue
    first = stops[ids[0]]
    parent = stops.get(first["parent_station"]) if len(ids) > 1 else None
    name = (parent or first)["stop_name"].strip()
    way = heading(first) if len(ids) == 1 else ""
    served = sorted({r for i in ids for r in board[i]})
    spots = [where(stops[i], name) for i in ids] if len(ids) > 1 else []
    places.append([names(name), dirs(way), lat, lng, ids, [routes(r) for r in served]] + ([spots] if any(spots) else []))

runs, end = [], 0
for number, trip in sorted((int(t), t) for t in trips if t.isdigit() and t in last):
    row = trips[trip]
    pattern = patterns((routes(row["route_id"]), heads(row["trip_headsign"].strip()), last_stop[trip], tuple(sorted(closed[trip] - {last_stop[trip]}))))
    if runs and number == end + 1 and runs[-1][2] == pattern:
        runs[-1][1] += 1
    else:
        runs.append([number - end, 1, pattern])
    end = number

doc = {"v": 1, "feed": feed, "routes": routes.items, "heads": heads.items, "names": names.items, "dirs": dirs.items,
       "places": places, "patterns": [[r, h, s, list(c)] for r, h, s, c in patterns.items], "trips": [n for run in runs for n in run]}
json.dump(doc, open(out, "w", encoding="utf-8"), separators=(",", ":"), ensure_ascii=False)
print(len(places), "places;", len(trips), "trips in", len(runs), "runs of", len(patterns.items), "patterns;", os.path.getsize(out), "bytes")
