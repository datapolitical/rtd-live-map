// Which end of the downtown FreeRide a vehicle is heading for ("union" or "civic") when the relay hasn't said
// (its rows carry the end, relay.mjs freeRideTarget). It decides where the dot sits and how it is coloured.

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
