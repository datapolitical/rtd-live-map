# The zoom 17 tile list: every zoom 17 tile within DISTANCE metres (default 500) of an RTD stop or of a route's shape, the same
# sampling and distance test as make-coverage.py uses for zoom 14-16 (which uses 1000 m).
# Usage: python3 make-coverage17.py <gtfs dir with stops.txt+shapes.txt> <out.json> [metres]
import json, csv, math, sys
from collections import defaultdict
GTFS, OUT = sys.argv[1], sys.argv[2]
DISTANCE = float(sys.argv[3]) if len(sys.argv) > 3 else 500
EQ = 40075016.686
def merc(lon, lat):
    x = (lon + 180) / 360
    s = math.sin(math.radians(lat))
    y = 0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)
    return x, y
def rect_tiles(w, s, e, n, z):
    N = 2 ** z
    x0, y0 = merc(w, n); x1, y1 = merc(e, s)
    return (int(x1 * N) - int(x0 * N) + 1) * (int(y1 * N) - int(y0 * N) + 1)
def dens_add(S, lat0, lon0, lat1, lon1):
    m = EQ * math.cos(math.radians((lat0 + lat1) / 2))
    dist = math.hypot((lon1 - lon0) / 360 * m, (lat1 - lat0) / 360 * EQ)
    n = max(1, int(dist / 20))
    for k in range(n):
        t = k / n
        S.add((round(lon0 + t * (lon1 - lon0), 6), round(lat0 + t * (lat1 - lat0), 6)))
samples = set(); segs = set(); stops = []
for r in csv.DictReader(open(GTFS + '/stops.txt', encoding='utf-8-sig')):
    try: stops.append((float(r['stop_lon']), float(r['stop_lat'])))
    except Exception: pass
shape_rows = defaultdict(list)
for r in csv.DictReader(open(GTFS + '/shapes.txt', encoding='utf-8-sig')):
    shape_rows[r['shape_id']].append((int(r['shape_pt_sequence']), float(r['shape_pt_lon']), float(r['shape_pt_lat'])))
for sid, rows in shape_rows.items():
    rows.sort()
    for a, b in zip(rows, rows[1:]):
        key = (round(a[1], 5), round(a[2], 5), round(b[1], 5), round(b[2], 5))
        if key in segs: continue
        segs.add(key)
        dens_add(samples, a[2], a[1], b[2], b[1])
    samples.add((round(rows[-1][1], 6), round(rows[-1][2], 6)))
for s in stops: samples.add((round(s[0], 6), round(s[1], 6)))
grid = {}
for lon, lat in samples:
    grid.setdefault((round(lon * 9000), round(lat * 9000)), (lon, lat))
P = [(merc(lo, la), math.cos(math.radians(la)), lo, la) for lo, la in grid.values()]
print('stops', len(stops), 'shape_ids', len(shape_rows), 'samples', len(P), file=sys.stderr)
def service_tiles(z, D):
    N = 2 ** z; S = set()
    for (x, y), c, lo, la in P:
        r = D / (EQ * c / N)
        x *= N; y *= N
        for i in range(int(x - r), int(x + r) + 1):
            for j in range(int(y - r), int(y + r) + 1):
                if (i, j) in S: continue
                dx = max(i - x, 0, x - (i + 1)); dy = max(j - y, 0, y - (j + 1))
                if dx * dx + dy * dy <= r * r: S.add((i, j))
    return S
def tile_of(lon, lat, z):
    x, y = merc(lon, lat); N = 2 ** z; return (int(x * N), int(y * N))

S = sorted(service_tiles(17, DISTANCE), key=lambda t: (t[1], t[0]))
json.dump([{"z": 17, "x": x, "y": y} for x, y in S], open(OUT, "w"), separators=(",", ":"))
print("zoom 17 tiles within", DISTANCE, "m:", len(S), file=sys.stderr)
