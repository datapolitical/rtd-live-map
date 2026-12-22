// Which end of the downtown FreeRide a vehicle is heading for ("union" or
// "civic"), which decides where its dot sits and how it is coloured. The
// relay's GraphQL rows carry the trip headsign ("Union Station", "Civic
// Center"); without one, the vehicle's last few positions say which end it is
// getting closer to. Pure, so Node's tests can run it.

export const ENDPOINTS = {
  union: { lat: 39.7528, lng: -105.0001 },
  civic: { lat: 39.7393, lng: -104.9902 }
};
const HISTORY_LIMIT = 6;
const HISTORY_TTL_MS = 5 * 60 * 1000;

const metres = (a, b) => {
  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

export function targetFromHeadsign(headsign) {
  const text = typeof headsign === "string" ? headsign.toLowerCase() : "";
  if (text.includes("union")) return "union";
  if (text.includes("civic")) return "civic";
  return null;
}

/**
 * The end a FreeRide is heading for from RTD's service direction name: eastbound trips end at Civic
 * Center and westbound ones at Union Station (live rows: "Eastbound" with the headsign "Free MallRide
 * Civic Center"). null when the name says neither.
 */
export function targetFromDirectionName(directionName) {
  const text = typeof directionName === "string" ? directionName.toLowerCase() : "";
  if (text.includes("east")) return "civic";
  if (text.includes("west")) return "union";
  return null;
}

/** Remembers each FREE vehicle's recent positions between relay updates. */
export function createFreeRideTracker() {
  const history = new Map(); // vehicle id -> { samples, target }
  return {
    /** Feed every current FREE vehicle once per state; returns the target for each id. */
    update(vehicles, now = Date.now()) {
      const targets = new Map();
      const seen = new Set();
      for (const v of vehicles) {
        if (v.routeId !== "FREE") continue;
        seen.add(v.id);
        const state = history.get(v.id) ?? { samples: [], target: null };
        const direct = targetFromHeadsign(v.headsign);
        if (direct) state.target = direct;
        const last = state.samples.at(-1);
        if (!last || last.lat !== v.lat || last.lng !== v.lng) {
          state.samples.push({ at: now, lat: v.lat, lng: v.lng });
          if (state.samples.length > HISTORY_LIMIT) state.samples.shift();
        }
        if (!direct && state.samples.length >= 2) {
          const first = state.samples[0];
          const end = state.samples.at(-1);
          const union = metres(first, ENDPOINTS.union) - metres(end, ENDPOINTS.union);
          const civic = metres(first, ENDPOINTS.civic) - metres(end, ENDPOINTS.civic);
          if (Math.max(union, civic) >= 25 && Math.abs(union - civic) >= 10) state.target = union > civic ? "union" : "civic";
        }
        history.set(v.id, state);
        if (state.target) targets.set(v.id, state.target);
      }
      for (const [id, state] of history) {
        if (!seen.has(id) && now - (state.samples.at(-1)?.at ?? 0) > HISTORY_TTL_MS) history.delete(id);
      }
      return targets;
    }
  };
}
