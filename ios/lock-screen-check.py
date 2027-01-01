#!/usr/bin/env python3
"""Reads what ios/lock-screen.sh collected and says whether the Live Activity drew on the Lock Screen.

Usage: lock-screen-check.py FOLDER [cards|connection|minutes|silent|dead-connection|dead-ride|all]
FOLDER holds the Lock Screen screenshots (dark-short.png ...), ocr.jsonl (the words in each, from lock-screen-ocr.swift)
and, when the system kept any, copies of the activity archives it wrote (archive-*). "cards" checks that each state of the
card draws; "connection" checks each state of the connection card; "minutes" checks the countdown after the screen was
off, from the pictures; "silent" checks that a connection card whose answers stop is marked "Not updated" by the app's own
code (the probe never sends the card itself); "dead-connection" and "dead-ride" check what each card says after the app that
started it was closed (the card was not touched again); "all" does the first four. Prints one line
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
AS_OF = r"as of \d{1,2}[:.]\d\d"           # "as of 8:15 AM": when the last report was made
HOW_LONG_AGO = r"\b\d+\s*(min|hr)\b\s*ago"   # "2 min ago": the card never says this (the notifications on the screen say "5m ago")
EXPECT = {
    "short": [("destination", r"union"), ("stop", r"california|16th"), ("minutes", MINUTES), ("status", r"on time|stops? away")],
    "long": [("destination", r"extraordinarily"), ("minutes", MINUTES), ("status", r"on time|stops? away")],
    "late": [("destination", r"billings"), ("minutes", MINUTES), ("late", r"\blate\b")],
    # An old card says when its report was made as a clock time ("Not updated · as of 8:15 AM"), never how long ago: the text is
    # plain and nothing draws it again, so "8 min ago" would stand still while the clock moved on.
    "lastknown": [("destination", r"billings"), ("last known", r"last known"), ("not updated", r"not updated"),
                  ("when it was reported", AS_OF)],
    "scheduled": [("destination", r"billings"), ("scheduled", r"scheduled")],
    # A card the app can no longer update: when the vehicle is expected, never minutes.
    "handedoff": [("destination", r"union"), ("stop", r"california|16th"), ("expected", r"expected")],
}
# Words a state must not show.
UNWANTED = {
    "handedoff": [("minutes", MINUTES), ("how long ago", HOW_LONG_AGO)],
    "lastknown": [("how long ago", HOW_LONG_AGO)],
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
            shown = [label for label, pattern in UNWANTED.get(scenario, []) if has(lines, pattern)]
            why = ""
            if missing:
                why = "the card is missing " + ", ".join(missing) + (" (nothing of the card is on the screen)" if len(missing) == len(wanted) else "")
            if shown:
                why += ("; " if why else "") + "the card shows " + ", ".join(shown) + " and must not"
            verdict(not missing and not shown, f"lock screen {name}", why)


# The card of "Will I make my connection?" (made-up buses 15 and 24 meeting at Colfax & York; see DebugLockCard.swift). Each
# state must show its answer and the line under it, and must not show the words of another state: a card that is not updated
# says so and gives no answer; the other bus having left says only that.
CONNECTION = {
    "plenty": ([("the answer", r"should make it"), ("time to spare", r"\b6 min to spare"), ("the stop", r"colfax"),
                ("the other bus", r"\bleaves\b")], r"not updated|will be close|miss it|has left"),
    "doubt": ([("the answer", r"will be close"), ("time to spare", r"no time to spare"), ("the stop", r"colfax"),
               ("the other bus", r"\bleaves\b")], r"not updated|should make it|miss it|has left"),
    "left": ([("the answer", r"24 has left")], r"not updated|should make it|will be close|to spare|leaves in|colfax"),
    "there": ([("the answer", r"you.{0,2}re there"), ("the wait", r"leaves in [4-7] min")],
              r"not updated|should make it|will be close|to spare|has left"),
    # A vehicle followed by hand (the 20 to Union Station), then the pair picked: the pair's card is on the screen, the vehicle's is not.
    "followed": ([("the answer", r"should make it"), ("time to spare", r"\b6 min to spare"), ("the stop", r"colfax"),
                  ("the other bus", r"\bleaves\b")], r"not updated|will be close|miss it|has left|union station"),
}

if mode in ("connection", "all"):
    for appearance in ("dark", "light"):
        for scenario, (wanted, unwanted) in CONNECTION.items():
            name = f"{appearance}-connection-{scenario}"
            lines = words(name)
            if lines is None:
                verdict(False, f"lock screen {name}", "no screenshot or no words read from it")
                continue
            note(f"{name}: " + " | ".join(lines))
            missing = [label for label, pattern in wanted if not has(lines, pattern)]
            wrong = [text for text in lines if re.search(unwanted, text, re.I)]
            verdict(not missing and not wrong, f"lock screen {name}",
                    ("the card is missing " + ", ".join(missing) if missing else "") +
                    (" (nothing of the card is on the screen)" if missing and len(missing) == len(wanted) else "") +
                    ("; it says what this state must not: " + " | ".join(wrong) if wrong else ""))


# ---- "Not updated", said by the app ----------------------------------------------------------------------------------
# testConnectionNotUpdatedDark/Light (see LockScreenUITests.swift): the probe app follows a made-up pair with the app's own
# code and a feed that answers for 30 seconds and then never comes back. The first picture is the card while it is true, the
# second one is taken about 205 seconds after the card started. Nothing but the app's code sends the card in between, and the
# probe writes to ticks.log what the card the system holds says, and whether the app's own code was the one that sent it.
SILENT = {
    "before": ([("the answer", r"should make it"), ("time to spare", r"\b6 min to spare"), ("the stop", r"colfax"),
                ("the other bus", r"\bleaves\b")], r"not updated|will be close|miss it|has left"),
    "after": ([("the answer", r"not updated"), ("when", r"as of \d"), ("the stop", r"colfax"),
               ("the other bus", r"\bleaves\b")], r"should make it|will be close|miss it|to spare|leaves in|has left"),
}

if mode in ("silent", "all"):
    for appearance in ("dark", "light"):
        for which, (wanted, unwanted) in SILENT.items():
            name = f"{appearance}-connection-silent-{which}"
            lines = words(name)
            if lines is None:
                verdict(False, f"lock screen {name}", "no screenshot or no words read from it")
                continue
            note(f"{name}: " + " | ".join(lines))
            missing = [label for label, pattern in wanted if not has(lines, pattern)]
            wrong = [text for text in lines if re.search(unwanted, text, re.I)]
            verdict(not missing and not wrong, f"lock screen {name}",
                    ("the card is missing " + ", ".join(missing) if missing else "") +
                    (" (nothing of the card is on the screen)" if missing and len(missing) == len(wanted) else "") +
                    ("; it says what this state must not: " + " | ".join(wrong) if wrong else ""))
    said = []
    hung = 0
    ticks_path = os.path.join(folder, "ticks.log")
    if os.path.exists(ticks_path):
        for line in open(ticks_path):
            line = line.strip()
            if "the request never comes back" in line:
                hung += 1
            found = re.search(r"the card says Not updated, (-?\d+) s after the last answer, sent by the app: (yes|no)", line)
            if found:
                said.append((int(found.group(1)), found.group(2)))
            if re.search(r"connection-silent|feed:|app hidden|app in front|the card is ", line):
                note("probe: " + line)
    verdict(hung > 0, "the probe's feed stopped answering",
            "the feed was never asked after its 30 seconds of answers, so the case was not tested")
    verdict(len(said) >= 2, "the app said Not updated in both runs (dark and light)", f"only {len(said)} run(s) say so in ticks.log")
    for seconds, by_app in said:
        verdict(by_app == "yes", f"Not updated ({seconds} s after the last answer) was sent by the app's own code",
                "the card says so but the app's code did not send it (diagnostics has no such line)")
        verdict(120 <= seconds <= 150, f"Not updated came within 30 s of the last answer turning two minutes old ({seconds} s)",
                "it came too soon or too late")


# ---- what each card says after the app that started it was closed ------------------------------------------------------
# testDeadAppConnection / testDeadAppRide: the card is started with a stale date 130 seconds ahead, the app is terminated, the
# screen goes off and the Lock Screen is photographed at about 1, 3, 5 and 8 minutes after the card started. Nothing sends
# the card again. What iOS did on the simulator (Xcode 26.6, iOS 26.5): both cards were still as the app drew them at the
# first picture (before the stale date) and were drawn again as old (the connection card "Not updated, As of ..."; the ride
# card "Not updated · as of 8:23 AM", "Last known" and the clock time) by the 3 minute picture, 58 and 92 seconds after the stale date, and
# stayed so. So a card whose app is gone does not keep saying "You should make it" or counting minutes: it goes old on its own
# a minute or two after its stale date. The first picture and the last two are checked; the 3 minute picture is printed only,
# because iOS draws a stale card again when it chooses to, not at the stale date (it had not 12 and 18 seconds after).
def dead_report(prefix, card, current, old, when):
    shown = {}
    for seconds in (0, 60, 180, 300, 480):
        name = f"{prefix}-{seconds}"
        lines = words(name)
        if lines is None:
            note(f"{name}: no picture or no words read from it")
            continue
        shown[seconds] = lines
        kind = "NO CARD ON THE SCREEN"
        if has(lines, card):
            kind = "OLD (said so by itself)" if has(lines, old) and not has(lines, current) else \
                   ("CURRENT (still as if true)" if has(lines, current) else "the card is there")
        note(f"RESULT {name}: {kind}: " + " | ".join(lines))
    first = shown.get(0)
    verdict(first is not None and has(first, card) and has(first, current),
            f"{prefix}: the card was on the Lock Screen, current, before the app was closed",
            "no picture of the current card before the app was terminated, so nothing after it means anything")
    for seconds in (300, 480):
        lines = shown.get(seconds)
        verdict(lines is not None and has(lines, card) and has(lines, old) and not has(lines, current),
                f"{prefix}: {seconds} s after the card started (the app was closed) the card says it is old",
                "the card is missing, or it still says what it said when it was current: "
                + (" | ".join(lines) if lines is not None else "no picture"))
        # It says when its last report was made as a clock time, never how long ago: the words are plain and nothing draws them
        # again, so a "2 min ago" was still on the card eight minutes later.
        verdict(lines is not None and has(lines, when) and not has(lines, HOW_LONG_AGO),
                f"{prefix}: {seconds} s after the card started the old card says when it was last reported as a clock time, not how long ago",
                "no \"as of\" clock time on the card, or it says how long ago: "
                + (" | ".join(lines) if lines is not None else "no picture"))
    steps_path = os.path.join(folder, "steps.log")
    if os.path.exists(steps_path):
        for line in open(steps_path):
            if re.search(r"dead picture|was terminated", line):
                note("steps: " + line.strip())


if mode == "dead-connection":
    dead_report("deadconn", r"colfax|make it|be close|not updated|leaves",
                r"should make it|will be close|miss it|to spare|leaves in", r"not updated", AS_OF)
if mode == "dead-ride":
    # "Not updated · as of 8:23 AM" is one line of the card; the reader may take its dot for another mark, so a few marks may sit between.
    dead_report("deadride", r"union|california|last known|not updated",
                r"\b\d{1,3}\s*min\b|on time|stops? away", r"last known|not updated", r"not updated.{0,6}" + AS_OF)


# ---- the minutes after the screen was off ----------------------------------------------------------------------------
# The test (testMinutesAfterScreenOff) turns the screen off for 45 and 150 seconds at a time, wakes it, and takes a picture
# about a second after waking and another a few seconds later. For each picture steps.log says how many seconds the clock
# had left (the app's own due time minus the time of the picture). The minutes are read from the PICTURE (what a person
# sees); the accessibility tree's words are printed beside them and are not what is judged. Rounded down, within one
# minute is right: more than one off fails.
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


def minutes_in(text):
    found = re.match(r"\s*(\d{1,3})\s*m", text or "", re.I)
    return int(found.group(1)) if found else None


def big_minutes(lines):
    """The card's big text: the right-hand line that starts with a number of minutes ("16 min")."""
    options = [entry for entry in lines if entry["x"] > 0.45 and minutes_in(entry["text"]) is not None
               and not re.search(r"late|early|ago", entry["text"], re.I)]
    return options[0]["text"] if options else None


for picture, left in shots:
    lines = words(picture)
    if lines is None:
        verdict(False, f"look {picture}", "no words could be read from the picture")
        continue
    true_minutes = int(max(left, 0) // 60)
    page_lines = pages[picture + ".png"]["lines"]
    text = big_minutes(page_lines)
    if has(lines, r"union station"):
        real_card = True
    shown = minutes_in(text)
    clock = next((entry["text"] for entry in page_lines if re.fullmatch(r"\d{1,2}:\d\d", entry["text"].strip()) and entry["y"] < 0.4), "?")
    name = f"minutes at {picture} ({left:.0f} s left, {true_minutes} true)"
    if shown is None:
        verdict(False, name, "no minutes could be read from the picture: " + " | ".join(lines))
    else:
        verdict(abs(shown - true_minutes) <= 1, name, f"the card shows {shown}, the clock says {true_minutes}")
        note(f"{picture}: shown {text!r}, true {left:.0f} s = {true_minutes} min (Lock Screen clock {clock}); "
             f"accessibility words: {words_seen.get(picture.rsplit('-', 1)[0], '?')}")
if mode in ("minutes", "all"):
    # The probe app sends the card again whenever its minute changes (as the app does while it follows in the background) and
    # writes each look to ticks.log: say whether it kept running while the screen was off.
    ticks = os.path.join(folder, "ticks.log")
    if os.path.exists(ticks):
        stamps = []
        sent = 0
        for line in open(ticks):
            found = re.match(r"(\S+Z) (.*)$", line.strip())
            if found:
                from datetime import datetime
                stamps.append(datetime.strptime(found.group(1), "%Y-%m-%dT%H:%M:%SZ"))
                sent += 1 if "sent again" in found.group(2) else 0
        gaps = [(b - a).total_seconds() for a, b in zip(stamps, stamps[1:])]
        note(f"probe ticks: {len(stamps)} lines, {sent} minute changes sent again, longest gap {max(gaps, default=0):.0f} s "
             "(it looks every 10 s; a gap of minutes means the simulator suspended the probe)")
    else:
        note("no ticks.log: the probe never ran its minute timer")
    if not shots:
        verdict(False, "screen-off pictures", "steps.log has no pictures with a clock reading")
    elif not real_card:
        verdict(False, "screen-off pictures show the card", "no picture shows the ride card (Union Station)")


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
