#!/bin/bash
# Reproduction run (a test tool): the live map in Safari on an iPhone simulator, sent to the background, the appearance flipped
# while it is away, brought back. Run once with this branch's early-map.js and once with main's. Needs macOS with Xcode and a built dist/.
# Usage: scripts/sim-repro.sh <outDir> <mainEarlyMapFile>
set -uo pipefail
out="$1"; mainEarly="$2"; mkdir -p "$out"
UDID=$(xcrun simctl list devices available -j | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s).devices;const keys=Object.keys(j).filter(k=>/iOS/.test(k)).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
for(const k of keys.reverse()){const phones=j[k].filter(d=>/^iPhone/.test(d.name));if(phones.length){const pick=phones.find(d=>/Pro$/.test(d.name))||phones[0];console.log(pick.udid);return}}})')
echo "simulator $UDID"; xcrun simctl list devices | grep "$UDID" || true
xcrun simctl boot "$UDID" || true
xcrun simctl bootstatus "$UDID" -b > /dev/null
ui() { xcrun simctl ui "$UDID" appearance "$1"; }
shot() { xcrun simctl io "$UDID" screenshot "$out/$1.png" > /dev/null 2>&1; }
away() { xcrun simctl launch "$UDID" com.apple.Preferences > /dev/null; sleep 3; }
back() { xcrun simctl launch "$UDID" com.apple.mobilesafari > /dev/null; }
mark() { echo "{\"ev\":\"phase\",\"name\":\"$1\",\"at\":\"$(date -u +%T)\"}" >> "$LOG"; echo "== $1 $(date -u +%T)"; }

run_variant() {
  name="$1"; early="$2"; LOG="$out/$name.log"; : > "$LOG"
  PORT=$((8120 + RANDOM % 70)); node scripts/sim-repro-server.mjs dist $PORT "$LOG" $early > "$out/$name-server.txt" 2>&1 &
  srv=$!; sleep 2
  xcrun simctl terminate "$UDID" com.apple.mobilesafari > /dev/null 2>&1; sleep 1
  xcrun simctl privacy "$UDID" grant location com.apple.mobilesafari > /dev/null 2>&1 || true
  ui dark
  mark open
  xcrun simctl openurl "$UDID" "http://127.0.0.1:$PORT/?run=$name-$RANDOM"
  sleep 30; shot "$name-1-open"
  mark A-away-and-flip-3-times-tiles-fine
  away; for i in 1 2 3; do ui light; sleep 1; ui dark; sleep 1; done; sleep 15
  back; sleep 12; shot "$name-2-back-after-flips"
  mark B-away-requests-hang-flip-and-back
  curl -s "http://127.0.0.1:$PORT/__hang?on=1&n=5" > /dev/null
  away; ui light; sleep 2; ui dark; sleep 2; ui light; sleep 2; ui dark; sleep 15
  back; sleep 4; shot "$name-3-back-while-hanging"
  curl -s "http://127.0.0.1:$PORT/__hang?on=0" > /dev/null
  sleep 30; shot "$name-4-requests-allowed-again"
  mark C-away-end-in-light
  away; ui light; sleep 15; back; sleep 12; shot "$name-5-light"
  ui dark; sleep 15; shot "$name-6-dark-again-in-front"
  mark D-away-for-3-minutes-tiles-fine
  away; sleep 180; back; sleep 15; shot "$name-7-after-3-minutes"
  mark done
  kill $srv 2>/dev/null; wait $srv 2>/dev/null
  echo "--- $name: log summary"; node -e '
const fs=require("fs");const L=fs.readFileSync(process.argv[1],"utf8").trim().split("\n").map(l=>{try{return JSON.parse(l)}catch(e){return null}}).filter(Boolean);
let phase="";for(const o of L){if(o.ev==="phase"){phase=o.name;console.log("PHASE "+o.name+" "+o.at);continue}
if(o.ev==="tick")continue;const c=o.c||{};console.log(`${phase.slice(0,1)} +${o.t}ms ${o.ev}${o.gap?" gap="+o.gap:""} vis=${o.vis} dark=${o.dark} imgs=${c.imgs} drawn=${c.drawn} loading=${c.loading} faint=${c.faint} size=${c.size} ${c.net?"net="+JSON.stringify(c.net):""}`)}
const ticks=L.filter(o=>o.ev==="tick"&&o.c);console.log("ticks:",ticks.length,"last tick:",JSON.stringify(ticks.at(-1)))' "$LOG" | cut -c1-400
}
run_variant branch ""
run_variant main "$mainEarly"
