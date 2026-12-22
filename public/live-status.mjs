// The page's decisions about old data, as pure functions (no DOM, no clock of their own) so Node's
// tests run them. map.js calls these and does the drawing.

// No valid message for this long: the socket is replaced, whatever state it claims to be in.
// The relay sends a state or a tick about every 10 s, so 30 s is three missed beats.
export const STALE_RECONNECT_MS = 30_000;

// The vehicle data is called old past this age (seconds). `vehicles.at` is the newest vehicle
// report time in the relay's data, in epoch SECONDS (the relay's own `at` is epoch ms, the time
// of its last poll, and a tick repeats the last state's, so neither says how old the vehicles are).
// RTD's public feed stamps every ~30 s and the live feed every ~10 s even when few vehicles run, and
// the relay never dates a snapshot in the future. The RTD system map calls positions stale at 120 s;
// 180 s adds a minute of allowance for a phone clock that runs slow, so normal operation, overnight
// included, never trips it.
export const OLD_DATA_S = 180;

// A saved snapshot is not drawn once its data is older than this.
export const SNAPSHOT_MAX_AGE_MS = 10 * 60_000;
export const SNAPSHOT_FORMAT = 2;

/** Age in seconds of the vehicle data (`vehicles.at`, epoch seconds), or NaN when unknown. Never negative. */
export function dataAgeSeconds(vehiclesAtSeconds, nowMs) {
  if (!Number.isFinite(vehiclesAtSeconds) || !(vehiclesAtSeconds > 0)) return NaN;
  return Math.max(0, nowMs / 1000 - vehiclesAtSeconds);
}

/** When a vehicle last reported (epoch ms, never in the future), or null when its time is not known. */
export function vehicleReportTime(vehicle, now) {
  const t = vehicle?.timestamp;
  if (!Number.isFinite(t) || !(t > 0) || vehicle.positionUncertain) return null;
  return Math.min(t, now);
}

/**
 * Where the selected vehicle is in the relay's full list (before any option or view filter).
 * `selection` is { key, vehicleId, seenAt }. The key is trip-first, so the same key means the
 * same vehicle even when the relay switches feeds and the ids change. A new key with the same
 * vehicle id is that bus starting its next trip. Otherwise it is gone: `seenAt` stays at the
 * last time it was listed.
 */
export function resolveSelection(selection, vehicles, keyOf, now) {
  if (!selection) return null;
  let sameId = null;
  for (const v of vehicles) {
    const key = keyOf(v);
    if (key === selection.key) return { key, vehicleId: String(v.id), gone: false, seenAt: vehicleReportTime(v, now) ?? now, vehicle: v };
    if (sameId === null && selection.vehicleId != null && String(v.id) === String(selection.vehicleId)) sameId = v;
  }
  if (sameId) return { key: keyOf(sameId), vehicleId: String(sameId.id), gone: false, seenAt: vehicleReportTime(sameId, now) ?? now, vehicle: sameId };
  return { key: selection.key, vehicleId: selection.vehicleId, gone: true, seenAt: selection.seenAt ?? now, vehicle: null };
}

/**
 * "replace" when the socket has delivered nothing valid for `staleMs`, counted from the later of the
 * last valid message and when this socket was started (so a socket stuck connecting counts, and a
 * fresh replacement gets a full window: it cannot loop faster than once per `staleMs`).
 * Never while the page is hidden or when the page has stopped reconnecting on purpose.
 */
export function watchdogAction({ now, visible, stopped = false, lastValidAt = null, startedAt = 0, staleMs = STALE_RECONNECT_MS }) {
  if (!visible || stopped) return null;
  const quietSince = Math.max(Number.isFinite(lastValidAt) ? lastValidAt : 0, Number.isFinite(startedAt) ? startedAt : 0);
  return now - quietSince > staleMs ? "replace" : null;
}

/** When the data on a snapshot was measured (epoch ms), never in the future; null when it is not known. */
export function snapshotStamp(state, now) {
  const at = state?.vehicles?.at;
  if (!Number.isFinite(at) || !(at > 0)) return null;
  return Math.min(at * 1000, now);
}

/**
 * A saved snapshot if it can be drawn, else null. Only the current format is trusted: an older one
 * stamped the time it was saved, not the time of its data, so its age would be wrong.
 */
export function readableSnapshot(saved, now, maxAgeMs = SNAPSHOT_MAX_AGE_MS) {
  if (!saved || typeof saved !== "object" || saved.f !== SNAPSHOT_FORMAT) return null;
  if (!Number.isFinite(saved.t) || !Array.isArray(saved.vehicles?.list) || !saved.vehicles.list.length) return null;
  const age = now - saved.t;
  return age >= 0 && age <= maxAgeMs ? saved : null;
}

/**
 * The vehicles to draw as markers: the ones the options and hubs let through, plus the selected vehicle
 * whenever the relay lists it (`present`), whatever those say. Not changed in place.
 */
export function withSelectedVehicle(drawn, present) {
  return present && !drawn.includes(present) ? [...drawn, present] : drawn;
}
