// The map's schedule files, made fresh from RTD's published schedule (GTFS) when the site is built for production:
//   public/near-stops.json     the stops arrival minutes are chosen from   (scripts/make-near-stops.py)
//   public/station-trips.json  what leaves the two downtown stations       (scripts/make-station-trips.py)
//   public/stops.json          every stop by name, and what every trip is  (scripts/make-stops.py)
//
//   node scripts/refresh-schedule.mjs                  writes the files into public/ (needs python3 and unzip)
//   node scripts/refresh-schedule.mjs --changed        writes nothing; says whether the live site's files are out of date
//   --gtfs DIR                                         with either: an unzipped feed already on disk, nothing downloaded
//
// A refresh never breaks a build. When RTD's site is down, the feed looks wrong or the tests that read these files fail,
// the files stay as they were: the live site's copy when it is sound, else the one in the repository.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const GTFS_URL = "https://www.rtd-denver.com/files/gtfs/google_transit.zip";
export const LIVE_URL = "https://live.chrisfnicholson.com";
export const WATCH_MAX = 40; // the relay watches at most this many stops for one page
export const FILES = {
  "near-stops.json": { maker: "make-near-stops.py", size: (d) => d.groups?.length },
  "station-trips.json": { maker: "make-station-trips.py", size: (d) => d.trips?.length },
  "stops.json": { maker: "make-stops.py", needs: "near-stops.json", size: (d) => d.places?.length } // made after the file it needs
};
const TESTS = ["test/arrival.test.mjs", "test/departures.test.mjs", "test/stops.test.mjs"];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Why `next` must not replace `current`, in words; empty when it may. */
export function problems(name, current, next) {
  if (!next || typeof next !== "object") return ["not a file the page can read"];
  const out = [];
  if (next.v !== current.v) out.push(`format ${next.v}, the page reads ${current.v}`);
  if (!next.feed) out.push("no feed version");
  const had = FILES[name].size(current);
  const has = FILES[name].size(next) ?? 0;
  // A service change moves a few percent; half the stops or trips gone is a broken feed.
  if (!(has >= had * 0.7)) out.push(`${has} entries, was ${had}`);
  if (name === "near-stops.json" && !((next.routes?.length ?? 0) >= current.routes.length * 0.7)) out.push(`${next.routes?.length ?? 0} routes, was ${current.routes.length}`);
  if (name === "stops.json") {
    const trips = (d) => (d.trips ?? []).reduce((n, count, i) => (i % 3 === 1 ? n + count : n), 0);
    if (!(trips(next) >= trips(current) * 0.7)) out.push(`${trips(next)} trips, was ${trips(current)}`);
  }
  if (name === "station-trips.json") {
    for (const key of Object.keys(current.stations)) {
      const stops = next.stations?.[key]?.length ?? 0;
      if (!stops || stops > WATCH_MAX) out.push(`${stops} stops at ${key}`);
    }
  }
  return out;
}

/** The same content, whatever the feed calls its version: RTD republishes an unchanged schedule under a new one. */
export function sameSchedule(a, b) {
  const content = ({ feed, ...rest } = {}) => rest;
  return isDeepStrictEqual(content(a), content(b));
}

async function download(url, tries = 3) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(90_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (attempt >= tries) throw new Error(`${url}: ${error.cause?.message || error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 5000 * attempt));
    }
  }
}

const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const target = (name) => path.join(root, "public", name);
const committed = (name) => read(target(name));

/** Each file made from RTD's feed into `work`; throws, saying why, when the feed or a file is no good. */
async function make(work, gtfs) {
  if (!gtfs) {
    gtfs = path.join(work, "gtfs");
    const zip = path.join(work, "gtfs.zip");
    writeFileSync(zip, await download(GTFS_URL));
    execFileSync("unzip", ["-q", zip, "feed_info.txt", "stops.txt", "routes.txt", "trips.txt", "stop_times.txt", "-d", gtfs]);
  }
  const made = {};
  for (const [name, { maker, needs }] of Object.entries(FILES)) {
    const out = path.join(work, name);
    execFileSync("python3", ["-I", path.join(root, "scripts", maker), gtfs, ...(needs ? [path.join(work, needs)] : []), out], { stdio: ["ignore", "inherit", "inherit"] });
    made[name] = read(out);
    const wrong = problems(name, committed(name), made[name]);
    if (wrong.length) throw new Error(`${name}: ${wrong.join("; ")}`);
  }
  return made;
}

async function live(name) {
  return JSON.parse(await download(`${LIVE_URL}/${name}`, 2));
}

function testsPass() {
  const run = spawnSync(process.execPath, ["--test", ...TESTS], { cwd: root, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
  if (run.status !== 0) console.log(run.stdout.split("\n").filter((line) => /^\s*(not ok|✖)/.test(line)).join("\n"));
  return run.status === 0;
}

async function refresh(work, gtfs) {
  const names = Object.keys(FILES);
  for (const name of names) copyFileSync(target(name), path.join(work, `was-${name}`));
  const restore = () => { for (const name of names) copyFileSync(path.join(work, `was-${name}`), target(name)); };
  try {
    const made = await make(work, gtfs);
    for (const name of names) copyFileSync(path.join(work, name), target(name));
    if (!testsPass()) throw new Error("the tests that read the schedule files fail on the new ones");
    console.log(`schedule files made from ${made[names[0]].feed}`);
    return;
  } catch (error) {
    restore();
    console.log(`::warning::Schedule files not refreshed (${error.message})`);
  }
  try {
    const now = Object.fromEntries(await Promise.all(names.map(async (name) => [name, await live(name)])));
    for (const name of names) {
      const wrong = problems(name, committed(name), now[name]);
      if (wrong.length) throw new Error(`${name}: ${wrong.join("; ")}`);
    }
    for (const name of names) writeFileSync(target(name), JSON.stringify(now[name]));
    if (!testsPass()) throw new Error("the tests fail on them");
    console.log(`kept the live site's schedule files (${now[names[0]].feed})`);
  } catch (error) {
    restore();
    console.log(`::warning::The live site's schedule files can't be used either (${error.message}); building with the ones in the repository`);
  }
}

async function changed(work, gtfs) {
  const made = await make(work, gtfs);
  const stale = [];
  for (const name of Object.keys(FILES)) {
    const current = await live(name).catch((error) => { console.log(`live ${name}: ${error.message}`); return null; });
    const same = current && sameSchedule(current, made[name]);
    console.log(`${name}: live ${current?.feed ?? "missing"}, RTD ${made[name].feed}: ${same ? "same schedule" : "out of date"}`);
    if (!same) stale.push(name);
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${stale.length > 0}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--gtfs");
  const gtfs = at >= 0 ? path.resolve(args[at + 1]) : null;
  const work = mkdtempSync(path.join(os.tmpdir(), "schedule-"));
  try {
    await (args.includes("--changed") ? changed : refresh)(work, gtfs);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
