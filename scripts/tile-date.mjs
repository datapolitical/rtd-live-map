// Which Protomaps daily build to draw the tiles from. Protomaps keeps the builds of the past week and the last one of
// each patch version, so a date written down once stops working: the build has to be looked for.
//   node scripts/tile-date.mjs latest      the newest build that exists (the monthly run, and a run by hand)
//   node scripts/tile-date.mjs pinned      the date in tiles/DATA_DATE while its build exists, else the newest (checks, test pages)
//   node scripts/tile-date.mjs 20270103    that date, if its build exists; an error otherwise
// Prints the date (YYYYMMDD) alone on stdout and anything else on stderr.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const BASE = "https://build.protomaps.com";
const DAYS_BACK = 10;
const MAGIC = "PMTiles";

/** The dates to try, newest first: today (UTC) and the days before it. */
export function recentDates(now = Date.now(), days = DAYS_BACK) {
  return Array.from({ length: days + 1 }, (_, i) => new Date(now - i * 86_400_000).toISOString().slice(0, 10).replaceAll("-", ""));
}

/** Whether a date's build is there: its first bytes are a PMTiles file's. False when the server has no such file (404, or 403 from a bucket that does not say so); throws when it cannot tell. */
export async function buildExists(date, { fetchImpl = fetch, base = BASE, tries = 3, waitMs = 3000 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, waitMs));
    const stop = new AbortController(); // a server that ignores the range must not send the whole planet
    const timer = setTimeout(() => stop.abort(), 20_000);
    try {
      const res = await fetchImpl(`${base}/${date}.pmtiles`, { headers: { range: `bytes=0-${MAGIC.length - 1}` }, signal: stop.signal });
      if (res.status === 404 || res.status === 403) return false;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      let bytes = Buffer.alloc(0);
      while (bytes.length < MAGIC.length) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes = Buffer.concat([bytes, value]);
      }
      return bytes.subarray(0, MAGIC.length).toString("latin1") === MAGIC;
    } catch (error) {
      last = error;
    } finally {
      clearTimeout(timer);
      stop.abort();
    }
  }
  throw new Error(`could not ask for the build of ${date}: ${last.message}`);
}

/** The date to use for `want` ("latest", "pinned" or YYYYMMDD). `exists(date)` says whether a build is there. */
export async function chooseDate(want, { pinned, exists, now = Date.now() }) {
  if (/^\d{8}$/.test(want)) {
    if (await exists(want)) return want;
    throw new Error(`there is no Protomaps build for ${want}`);
  }
  if (want !== "latest" && want !== "pinned") throw new Error(`"${want}" is not latest, pinned or a date (YYYYMMDD)`);
  if (want === "pinned" && await exists(pinned)) return pinned;
  for (const date of recentDates(now)) if (await exists(date)) return date;
  throw new Error(`no Protomaps build found for the last ${DAYS_BACK} days`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const want = process.argv[2] || "latest";
  const pinned = readFileSync(new URL("../tiles/DATA_DATE", import.meta.url), "utf8").trim();
  try {
    const date = await chooseDate(want, { pinned, exists: buildExists });
    console.error(`Protomaps build: ${date} (asked for: ${want})`);
    console.log(date);
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
