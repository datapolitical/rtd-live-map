"""Makes the web copies of the stop photos and the list the page loads (public/stop-photos.json).
Usage:
  python3 -I scripts/make-stop-photos.py --survey DIR --gtfs DIR --out DIR --list FILE --base URL [--sample]
DIR for --survey holds stops_photos.csv, busiest_by_eye.csv and the photos named in the csv's `file` column.
Which stops: source RTD, status good or questionable, and any stop the busiest sheet marks 1; stops it marks 0 are left out.
Originals are only read. Each copy is WebP, longest side at most 1200 px, never enlarged, no metadata, aimed at 100-150 KB
(smaller when the picture is small to begin with).
--sample writes only 12 copies (6 good, 6 questionable) to look at, and no list.
The list (see public/stop-photos.mjs): {"v":1,"base":URL,"ids":[...],"names":[...],"dirs":[...]}, in the same order;
dirs is the compass word from RTD's stop description ("Vehicles Travelling West" -> "west"), "" when it has none."""
import argparse, csv, io, json, os, random, sys
from PIL import Image

MAX_SIDE = 1200
TARGET_MAX = 150_000


def encode(img):
    best = None
    for q in (82, 76, 70, 64, 58, 52, 46):
        buf = io.BytesIO()
        img.save(buf, "WEBP", quality=q, method=5)  # no exif, icc or xmp are passed on
        best = buf.getvalue()
        if len(best) <= TARGET_MAX:
            break
    return best


def convert(src, dst):
    with Image.open(src) as im:
        im = im.convert("RGB")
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

    total = 0
    ids, names, dirs = [], [], []
    for i, (sid, r, path) in enumerate(chosen):
        total += convert(path, os.path.join(a.out, f"{sid}.webp"))
        g = gt.get(sid, {})
        desc = (g.get("stop_desc") or "").strip()
        word = desc.split("Travelling", 1)[1].strip().lower() if "Travelling" in desc else ""
        ids.append(int(sid))
        names.append((g.get("stop_name") or r["stop_name"]).strip())
        dirs.append(word)
        if i % 1000 == 0:
            print(i, total, flush=True)
    print("copies", len(chosen), "bytes", total)
    if a.list:
        with open(a.list, "w", encoding="utf-8") as f:
            json.dump({"v": 1, "base": a.base, "ids": ids, "names": names, "dirs": dirs}, f, separators=(",", ":"), ensure_ascii=False)


if __name__ == "__main__":
    main()
