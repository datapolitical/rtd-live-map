#!/usr/bin/env python3
"""Reads what ios/lock-screen.sh collected and says whether the Live Activity drew on the Lock Screen.

Usage: lock-screen-check.py FOLDER [cards|minutes|all]
FOLDER holds the Lock Screen screenshots (dark-short.png ...), ocr.jsonl (the words in each, from lock-screen-ocr.swift)
and, when the system kept any, copies of the activity archives it wrote (archive-*). "cards" checks that each state of the
card draws; "minutes" checks the countdown after the screen was off, from the pictures; "all" does both. Prints one line
per check:
  PASS name / FAIL name: why / NOTE what was seen.
Exits 1 when any check fails.
"""
import json
import math
import os
import plistlib
import re
import struct
import sys

folder = sys.argv[1]
mode = sys.argv[2] if len(sys.argv) > 2 else "all"
failures = []


def verdict(ok, name, why=""):
    if ok:
        print(f"PASS {name}")
    else:
        failures.append(name)
        print(f"FAIL {name}: {why}")


def note(text):
    print(f"NOTE {text}")


# ---- the words on each screenshot -------------------------------------------------------------------------------------

pages = {}
path = os.path.join(folder, "ocr.jsonl")
if os.path.exists(path):
    for line in open(path):
        line = line.strip()
        if line:
            item = json.loads(line)
            pages[item["file"]] = item


def words(name):
    page = pages.get(name + ".png")
    if not page or "lines" not in page:
        return None
    return [entry["text"] for entry in page["lines"]]


def has(lines, pattern):
    return any(re.search(pattern, text, re.I) for text in lines)


# What each state of the card must show. The badge is not asked for: a two-character badge is the first thing the
# text reader drops. The destination, the stop, the minutes (or the words that stand in for them) are.
MINUTES = r"\b\d{1,3}\s*min"
EXPECT = {
    "short": [("destination", r"union"), ("stop", r"california|16th"), ("minutes", MINUTES), ("status", r"on time|stops? away")],
    "long": [("destination", r"extraordinarily"), ("minutes", MINUTES), ("status", r"on time|stops? away")],
    "late": [("destination", r"billings"), ("minutes", MINUTES), ("late", r"\blate\b")],
    "lastknown": [("destination", r"billings"), ("last known", r"last known"), ("not updated", r"not updated")],
    "scheduled": [("destination", r"billings"), ("scheduled", r"scheduled")],
}

if mode in ("cards", "all"):
    for appearance in ("dark", "light"):
        for scenario, wanted in EXPECT.items():
            name = f"{appearance}-{scenario}"
            lines = words(name)
            if lines is None:
                verdict(False, f"lock screen {name}", "no screenshot or no words read from it")
                continue
            note(f"{name}: " + " | ".join(lines))
            missing = [label for label, pattern in wanted if not has(lines, pattern)]
            verdict(not missing, f"lock screen {name}", "the card is missing " + ", ".join(missing) +
                    (" (nothing of the card is on the screen)" if len(missing) == len(wanted) else ""))


# ---- the minutes after the screen was off ----------------------------------------------------------------------------
# The test (testMinutesAfterScreenOff) turns the screen off for 45 and 150 seconds at a time, wakes it, and takes a picture
# about a second after waking and another a few seconds later. For each picture steps.log says how many seconds the clock
# had left (the app's own due time minus the time of the picture). The minutes are read from the PICTURE (what a person
# sees); the accessibility tree's words are printed beside them and are not what is judged. Rounded down, within one
# minute is right.
real_card = False
shots = []          # (picture, seconds left)
words_seen = {}
steps = os.path.join(folder, "steps.log")
if mode in ("minutes", "all") and os.path.exists(steps):
    for line in open(steps):
        found = re.search(r"shot (\S+)\.png remaining (-?[0-9.]+) s", line)
        if found and re.search(r"-[ab]$", found.group(1)):
            shots.append((found.group(1), float(found.group(2))))
        found = re.search(r"words (\S+): (.*)$", line)
        if found:
            words_seen[found.group(1)] = found.group(2)


def line_row(entry):
    return entry["y"] + entry["h"] / 2


def row_time(lines, label_pattern):
    """The time written on the row whose label matches: the text to the right of it on the same line of the picture, or
    the end of the label's own line when the reader joined them. None when the row is not found."""
    for entry in lines:
        if not re.search(label_pattern, entry["text"], re.I):
            continue
        same = [other for other in lines if other is not entry and abs(line_row(other) - line_row(entry)) < 0.012
                and other["x"] > entry["x"]]
        if same:
            return " ".join(other["text"] for other in sorted(same, key=lambda other: other["x"]))
        joined = re.search(r"(\d+\s*m\w*|\d+:\d\d)\s*$", entry["text"])
        if joined:
            return joined.group(1)
    return None


def minutes_in(text):
    found = re.match(r"\s*(\d{1,3})\s*m", text or "", re.I)
    return int(found.group(1)) if found else None


def seconds_in(text):
    found = re.match(r"\s*(\d{1,3}):(\d\d)\b", text or "")
    return int(found.group(1)) * 60 + int(found.group(2)) if found else None


def big_minutes(lines):
    """The real card's big text: the right-hand line that starts with a number of minutes."""
    options = [entry for entry in lines if entry["x"] > 0.45 and minutes_in(entry["text"]) is not None
               and not re.search(r"late|early|ago", entry["text"], re.I)]
    return options[0]["text"] if options else None


CANDIDATES = [("A", r"from\s*now", "A: from now (today's code)"),
              ("B", r"long\s*ago", "B: from long ago"),
              ("Bs", r"short\s*words", "B with the short words"),
              ("C", r"interval", "C: timerInterval"),
              ("D", r"timer\s*style", "D: timer style"),
              ("E", r"drawn", "E: drawn / due")]
table = []
for picture, left in shots:
    lines = words(picture)
    if lines is None:
        verdict(False, f"look {picture}", "no words could be read from the picture")
        continue
    true_minutes = int(max(left, 0) // 60)
    page_lines = pages[picture + ".png"]["lines"]
    rows = {key: row_time(page_lines, pattern) for key, pattern, _ in CANDIDATES}
    on_screen = " | ".join(lines)
    if any(rows.values()):
        table.append((picture, left, rows))
    else:
        text = big_minutes(page_lines)
        if has(lines, r"union station"):
            real_card = True
        shown = minutes_in(text)
        name = f"minutes at {picture} ({left:.0f} s left, {true_minutes} true)"
        if shown is None:
            verdict(False, name, "no minutes could be read from the picture: " + on_screen)
        else:
            verdict(abs(shown - true_minutes) <= 1, name, f"the card shows {shown}, the clock says {true_minutes}")
            note(f"{picture}: shown {shown}, true {true_minutes}; accessibility words: {words_seen.get(picture.rsplit('-', 1)[0], '?')}")

if table:
    note("candidates, read from the pictures (true = seconds left by the clock, minutes rounded down)")
    for picture, left, rows in table:
        cells = []
        for key, _, label in CANDIDATES:
            text = rows[key]
            if key == "E":
                cells.append(f"E={text!r}")
            elif key in ("C", "D"):
                seconds = seconds_in(text)
                cells.append(f"{key}={text!r}" + ("" if seconds is None else f" ({seconds - left:+.0f} s)"))
            else:
                shown = minutes_in(text)
                cells.append(f"{key}={text!r}" + ("" if shown is None else f" ({shown - int(max(left, 0) // 60):+d})"))
        clock = next((entry["text"] for entry in pages[picture + ".png"]["lines"] if re.fullmatch(r"\d{1,2}:\d\d", entry["text"].strip())
                      and entry["y"] < 0.4), "?")
        note(f"{picture}: true {left:.0f} s = {int(max(left, 0) // 60)} min (Lock Screen clock {clock}); " + "; ".join(cells))
        note(f"   accessibility words: {words_seen.get(picture.rsplit('-', 1)[0], '?')}")
    verdict(True, "candidate rows were read from the pictures")
elif mode in ("minutes", "all") and not shots:
    verdict(False, "screen-off pictures", "steps.log has no pictures with a clock reading")


# ---- the activity archive the system keeps ----------------------------------------------------------------------------

def walk(value, trail, found):
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        found.append((trail, value))
    elif isinstance(value, dict):
        for key, item in value.items():
            walk(item, trail + [str(key)], found)
    elif isinstance(value, (list, tuple)):
        for index, item in enumerate(value):
            walk(item, trail + [str(index)], found)


def raw_counts(data):
    """Not-a-number and infinite values in the bytes, as 8-byte doubles and 4-byte floats (either byte order)."""
    counts = {"nan64": 0, "inf64": 0, "nan32": 0, "inf32": 0}
    for order in ("<", ">"):
        for offset in range(0, len(data) - 7, 8):
            (value,) = struct.unpack_from(order + "d", data, offset)
            if math.isnan(value):
                counts["nan64"] += 1
            elif math.isinf(value):
                counts["inf64"] += 1
        for offset in range(0, len(data) - 3, 4):
            (value,) = struct.unpack_from(order + "f", data, offset)
            if math.isnan(value):
                counts["nan32"] += 1
            elif math.isinf(value):
                counts["inf32"] += 1
    return counts


def strings(data, shortest=6, most=40):
    found = re.findall(rb"[ -~]{%d,}" % shortest, data)
    return [item.decode() for item in found[:most]]


names = sorted(entry for entry in os.listdir(folder) if entry.startswith("archive-") and
               os.path.isfile(os.path.join(folder, entry)))
if names:
    for name in names:
        data = open(os.path.join(folder, name), "rb").read()
        report = f"{name}: {len(data)} bytes, starts {data[:16].hex()}"
        try:
            tree = plistlib.loads(data)
            found = []
            walk(tree, [], found)
            report += f", property list with {len(found)} NaN/Inf values"
            for trail, value in found[:6]:
                report += f"\n       {'/'.join(trail)} = {value}"
        except Exception:
            report += f", raw counts {raw_counts(data)}"
        note(report)
        # The system measures the card in another process. A live card whose layout came out with an infinite size is
        # drawn blank; plain-text cards and fixed cards have none.
        live = re.match(r"archive-(dark|light)-(short|long|late)-", name) or (real_card and name.startswith("archive-awake-"))
        if live:
            infinite = raw_counts(data)["inf64"]
            verdict(infinite == 0, f"the system's drawn copy of {name.split('-w=')[0]} has no infinite size",
                    f"{infinite} infinite values (a ticking text under a fixed-width row)")
        if name.startswith("archive-dark-short") or name.startswith("archive-final-1-"):
            note("   readable text in it: " + " | ".join(strings(data)))
else:
    note("no activity archives were collected")

print()
print(f"{len(failures)} check(s) failed" if failures else "all checks passed")
sys.exit(1 if failures else 0)
