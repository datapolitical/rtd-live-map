"""Makes the web copies of the stop photos and the list the page loads (public/stop-photos.json).
Usage:
  python3 -I scripts/make-stop-photos.py --survey DIR --gtfs DIR --out DIR --list FILE --base URL [--sample]
DIR for --survey holds stops_photos.csv, busiest_by_eye.csv and the photos named in the csv's `file` column.
Which stops: source RTD, status good or questionable, and any stop the busiest sheet marks 1; stops it marks 0 are left out.
Originals are only read. Each copy is WebP, longest side at most 1200 px, never enlarged, no metadata, aimed at 100-150 KB
(smaller when the picture is small to begin with).
The photos are screenshots of a street-imagery viewer: find_marks() looks for what the viewer left in (the map inset at the
bottom left, found by its blue route lines; the search box at the top, found by its yellow filter button) and the copy is cut
above or below it. A photo whose sign, shelter or bench (detections from --dets, one JSON record per photo) would be cut is left
out. Arrows on the road and the camera car's hood stay. --report writes what was cut or left out. --reuse DIR copies the
files already made there for photos that need no cut (same result, faster).
--sample writes only 12 copies (6 good, 6 questionable) to look at, and no list.
PHOTO FOLDER RULE: the folder in --base is the photos' version (v3/). A page that is already open keeps the address it loaded, so
when the photos change, publish the new version under a NEW folder and a new list, and keep the previous folder online until
the page that uses the new one has been out for at least a week. Only then remove the old folder.
The list (see public/stop-photos.mjs): {"v":1,"base":URL,"ids":[...],"names":[...],"dirs":[...]}, in the same order;
dirs is the compass word from RTD's stop description ("Vehicles Travelling West" -> "west"), "" when it has none."""
import argparse, csv, io, json, os, random, shutil, sys
from PIL import Image

MAX_SIDE = 1200
TARGET_MAX = 150_000



def find_corner(im):
    """Cut height (image pixels) for the viewer's inset sliver at the bottom-left, or 0: a light map strip whose right end is the
    viewer's dark-grey corner button with a white expand icon in it."""
    W,H=im.size
    bh=int(H*0.16)+1; bw=int(W*0.42)
    c=im.convert("RGB").crop((0,H-bh,bw,H)); w,h=c.size
    hs=c.convert("HSV"); S=hs.getchannel("S").tobytes(); V=hs.getchannel("V").tobytes()
    minrun=max(8,int(0.03*W))
    def isdark(i): return V[i]<175 and S[i]<45
    def islight(i): return V[i]>200 and S[i]<60
    R=None
    for yb in (h-2,h-5,h-8):
        for x in range(minrun,w-8):
            i=yb*w+x
            if V[i-2]>=228 and S[i-2]<30 and isdark(i+1) and isdark(i+2) and isdark(i+3): R=x; break
        if R is not None and sum(1 for x in range(max(1,int(R*0.8))) if islight(yb*w+x))/max(1,int(R*0.8))>=0.5: break
        R=None
    if R is None: return 0
    n=max(1,int(R*0.8))
    def lightfrac(y): return sum(1 for x in range(n) if islight(y*w+x))/n
    top=yb; gap=0
    for y in range(yb,-1,-1):
        if lightfrac(y)>=0.5: top=y; gap=0
        else:
            gap+=1
            if gap>2: break
    height=h-top
    if height<max(6,0.012*H) or height>0.12*H: return 0
    # the corner button: dark to the right of the strip over most of the strip's height, with a small white icon inside
    icon=0
    for y in range(top,h):
        for x in range(R+2,min(w-6,R+int(0.06*W))):
            i=y*w+x
            if V[i]>205 and S[i]<45 and V[i-5]<180 and V[i+5]<180: icon+=1
    if icon<2: return 0
    return H-bh+top-1


def find_marks(im):
    """Returns {"top": y or None, "inset": (x0, ytop, short) or None}, in the image's own pixels."""
    W, H = im.size
    s = min(1.0, 240 / W)
    g = im.convert("RGB").resize((max(8, round(W * s)), max(8, round(H * s))), Image.BOX)
    w, h = g.size
    hsv = g.convert("HSV"); lum = g.convert("L")
    Ls, Ss, Vs = lum.tobytes(), hsv.getchannel("S").tobytes(), hsv.getchannel("V").tobytes()
    out = {"top": None, "inset": None}
    # search box: the yellow round filter button in the top band
    band, xmax = int(h * 0.16) + 1, int(w * 0.7)
    rgb = g.tobytes()
    xs, ys = [], []
    for y in range(band):
        base = y * w * 3
        for x in range(xmax):
            r, gg, b = rgb[base + 3 * x:base + 3 * x + 3]
            if r > 225 and 160 < gg < 215 and b < 95:
                xs.append(x); ys.append(y)
    if len(xs) >= max(12, (0.012 * w) ** 2 * 0.5):
        bw, bh = max(xs) - min(xs) + 1, max(ys) - min(ys) + 1
        if 0.7 <= bw / bh <= 1.45 and len(xs) / (bw * bh) > 0.5 and bw >= 0.025 * w:
            out["top"] = (max(ys) + 2) / s
    # map inset: a straight vertical edge with light desaturated map to its left, running up from the bottom
    y0 = int(h * 0.45)
    rows = range(y0, h)
    mapish = {y: [1 if (Vs[y * w + x] > 140 and Ss[y * w + x] < 77) else 0 for x in range(int(w * 0.42))] for y in rows}
    best = None
    for x0 in range(int(w * 0.10), int(w * 0.40)):
        ok = []
        for y in rows:
            o = y * w
            l = (Ls[o + x0 - 4] + Ls[o + x0 - 3] + Ls[o + x0 - 2]) / 3
            r = (Ls[o + x0 + 1] + Ls[o + x0 + 2] + Ls[o + x0 + 3]) / 3
            lm = sum(mapish[y][x0 - 8:x0 - 2]) / 6
            ok.append(abs(l - r) > 20 and lm > 0.7)
        run, gap, top = 0, 0, None
        for i in range(len(ok) - 1, -1, -1):
            if ok[i]:
                run += 1 + gap; gap = 0; top = i
            else:
                gap += 1
                if gap > 3: break
        if top is None or run < max(2, 0.02 * h) or (len(ok) - 1 - (top + run - 1)) > 0.06 * h:
            continue
        cnt = tot = 0
        for y in range(y0 + top, h):
            seg = mapish[y][:max(1, x0 - 8)]; cnt += sum(seg); tot += len(seg)
        fill = cnt / tot
        blue = 0
        for y in range(y0 + top, h):
            o = y * w * 3
            for x in range(max(1, x0 - 8)):
                r_, g_, b_ = rgb[o + 3 * x:o + 3 * x + 3]
                if b_ > 150 and b_ - r_ > 35:
                    blue += 1
        if blue < 5:
            continue  # the viewer's map has blue sequence lines; pavement and a white car hood do not
        if fill > 0.6 and (best is None or run > best[2] or (run == best[2] and fill > best[3])):
            best = (x0, y0 + top, run, fill)
    if best and (best[2] >= 0.08 * h or best[3] > 0.8):
        out["inset"] = (best[0] / s, best[1] / s, best[2] < 0.08 * h)
    out["corner"] = find_corner(im)  # what is left of the inset: a sliver of it, with the viewer's dark corner button
    return out


def plan_trim(im, rec):
    """('keep', None), ('cut', box, what) or ('drop', None, why) for one photo, from find_marks and its detections."""
    W, H = im.size
    m = find_marks(im)
    if not m["top"] and not m["inset"] and not m["corner"]:
        return "keep", None, ""
    f = W / rec["W"] if rec and rec.get("W") else 1.0
    cand = [d for d in (rec or {}).get("dets", []) if d[0] in ("sign", "shelter", "bench")]
    best = max(cand, key=lambda d: d[1], default=None)
    prot = [d for d in cand if best and d[1] >= max(0.3, 0.6 * best[1])]
    box = [0, 0, W, H]
    what = []
    if m["top"]:
        cut = int(m["top"]) + 1
        if any(d[3] * f < cut for d in prot):
            return "drop", None, "search box over the target"
        box[1] = cut; what.append("top")
    if m["inset"]:
        x0, yt, short = m["inset"]
        cut = int(yt) - 2
        if any(d[5] * f > cut for d in prot):
            if not short:
                return "drop", None, "map inset over the target"
        else:
            box[3] = cut; what.append("inset")
    if m["corner"]:
        cut = int(m["corner"]) - 2
        if not any(d[5] * f > cut for d in prot) and cut < box[3]:
            box[3] = cut; what.append("corner")
    if (box[2] - box[0]) * (box[3] - box[1]) < 0.4 * W * H:
        return "drop", None, "too little left"
    return ("cut", tuple(box), "+".join(what)) if what else ("keep", None, "")

def encode(img):
    best = None
    for q in (82, 76, 70, 64, 58, 52, 46):
        buf = io.BytesIO()
        img.save(buf, "WEBP", quality=q, method=5)  # no exif, icc or xmp are passed on
        best = buf.getvalue()
        if len(best) <= TARGET_MAX:
            break
    return best


def convert(src, dst, box=None):
    with Image.open(src) as im:
        im = im.convert("RGB")
        if box:
            im = im.crop(box)
        if max(im.size) > MAX_SIDE:
            scale = MAX_SIDE / max(im.size)
            im = im.resize((round(im.width * scale), round(im.height * scale)), Image.LANCZOS)
        data = encode(im)
    with open(dst, "wb") as f:
        f.write(data)
    return len(data)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--survey", required=True)
    ap.add_argument("--gtfs", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--list")
    ap.add_argument("--base", default="")
    ap.add_argument("--sample", action="store_true")
    ap.add_argument("--dets")
    ap.add_argument("--reuse")
    ap.add_argument("--report")
    a = ap.parse_args()

    rows = {r["stop_id"]: r for r in csv.DictReader(open(os.path.join(a.survey, "stops_photos.csv"), encoding="utf-8", newline=""))}
    busy = {r["stop_id"]: r["usable_large"] for r in csv.DictReader(open(os.path.join(a.survey, "busiest_by_eye.csv"), encoding="utf-8", newline=""))}
    chosen = []
    for sid, r in rows.items():
        if busy.get(sid) == "0":
            continue
        ok = r["source"] == "RTD" and (r["status"] in ("good", "questionable") or busy.get(sid) == "1")
        path = os.path.join(a.survey, r["file"]) if r["file"] else ""
        if ok and path and os.path.isfile(path):
            chosen.append((sid, r, path))
    chosen.sort(key=lambda c: int(c[0]))

    gt = {}
    for s in csv.DictReader(open(os.path.join(a.gtfs, "stops.txt"), encoding="utf-8-sig", newline="")):
        gt[s["stop_id"]] = s

    os.makedirs(a.out, exist_ok=True)
    if a.sample:
        rng = random.Random(7)
        good = [c for c in chosen if c[1]["status"] == "good"]
        questionable = [c for c in chosen if c[1]["status"] == "questionable"]
        picks = rng.sample(good, 6) + rng.sample(questionable, 6)
        for sid, r, path in picks:
            n = convert(path, os.path.join(a.out, f"{r['status']}-{sid}.webp"))
            print(sid, r["status"], n)
        return

    dets = {}
    if a.dets:
        for line in open(a.dets, encoding="utf-8"):
            r = json.loads(line)
            if "file" in r:
                dets[os.path.splitext(r["file"])[0]] = r
    total = 0
    ids, names, dirs = [], [], []
    report = {"cut": {}, "dropped": {}}
    kept = 0
    for i, (sid, r, path) in enumerate(chosen):
        with Image.open(path) as im0:
            verdict, box, what = plan_trim(im0.convert("RGB"), dets.get(sid))
        if verdict == "drop":
            report["dropped"][sid] = what
            continue
        if verdict == "cut":
            report["cut"][sid] = {"box": box, "what": what}
        dst = os.path.join(a.out, f"{sid}.webp")
        old = os.path.join(a.reuse, f"{sid}.webp") if a.reuse else ""
        if verdict == "keep" and old and os.path.isfile(old):
            shutil.copyfile(old, dst); total += os.path.getsize(dst)
        else:
            total += convert(path, dst, box)
        kept += 1
        g = gt.get(sid, {})
        desc = (g.get("stop_desc") or "").strip()
        word = desc.split("Travelling", 1)[1].strip().lower() if "Travelling" in desc else ""
        ids.append(int(sid))
        names.append((g.get("stop_name") or r["stop_name"]).strip())
        dirs.append(word)
        if i % 1000 == 0:
            print(i, total, flush=True)
    print("cut", len(report["cut"]), "dropped", len(report["dropped"]))
    if a.report:
        json.dump(report, open(a.report, "w"), indent=1)
    print("copies", kept, "bytes", total)
    if a.list:
        with open(a.list, "w", encoding="utf-8") as f:
            json.dump({"v": 1, "base": a.base, "ids": ids, "names": names, "dirs": dirs}, f, separators=(",", ":"), ensure_ascii=False)


if __name__ == "__main__":
    main()
