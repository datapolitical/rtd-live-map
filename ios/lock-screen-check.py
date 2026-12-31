#!/usr/bin/env python3
"""Reads what ios/lock-screen.sh collected and says whether the Live Activity drew on the Lock Screen.

Usage: lock-screen-check.py FOLDER
FOLDER holds the Lock Screen screenshots (dark-short.png ...), ocr.jsonl (the words in each, from lock-screen-ocr.swift)
and, when the system kept any, copies of the activity archives it wrote (archive-*). Prints one line per check:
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


# ---- the minutes go down by themselves -----------------------------------------------------------------------------------
# The test wakes the Lock Screen several times, with the screen asleep in between and nothing updating the card, and writes
# what the big text said ("9 minutes") and the seconds since the Live Activity started to steps.log. The made-up ride
# arrives 590 seconds after the start (RTDLiveMap/Rides/DebugLockCard.swift).
ARRIVES_AFTER = 590
readings = []
steps = os.path.join(folder, "steps.log")
if os.path.exists(steps):
    for line in open(steps):
        found = re.search(r"reading (\S+) (\d+) s after the start: (.*)$", line)
        if found:
            number = re.match(r"\s*(\d+)", found.group(3))
            readings.append((found.group(1), int(found.group(2)), int(number.group(1)) if number else None))
for name, seconds, minutes in readings:
    expected = (ARRIVES_AFTER - seconds) // 60
    gap = "" if minutes is None else ("" if abs(minutes - expected) <= 1 else
                                      f"  <-- WARNING: the clock says about {expected}, a difference of {minutes - expected}")
    note(f"countdown {name} at {seconds} s: {minutes if minutes is not None else 'no minutes on the screen'} (clock: {expected}){gap}")
shown = [(seconds, minutes) for _, seconds, minutes in readings if minutes is not None]
verdict(bool(shown), "countdown shows minutes on the Lock Screen", "no 'N minutes' text was found on the Lock Screen")
if len(shown) >= 2:
    verdict(shown[-1][1] < shown[0][1], "countdown is lower at the last look, nothing updated it",
            f"first look {shown[0][1]} at {shown[0][0]} s, last look {shown[-1][1]} at {shown[-1][0]} s")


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
        live = re.match(r"archive-(dark|light)-(short|long|late)-|archive-tick-0-", name)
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
