// Shared, page-agnostic vehicle marker behavior.
//
// The internal and public pages intentionally keep separate data adapters and
// UI shells. This module only knows how to place and synchronize Leaflet
// vehicle markers from an already-normalized vehicle view model.

export const FREE_RIDE_SIDE_OFFSET_M = 12;

// GTFS headsigns describe the particular trip a vehicle is operating, unlike
// a route long name, which often lists both ends of the line. Strip the
// optional route prefix RTD adds to some rail headsigns (for example,
// "E-Line Union Station") before using it as a rider-facing destination.
export function vehicleDestinationLabel(vehicle) {
  const headsign = typeof vehicle?.headsign === "string" ? vehicle.headsign.trim() : "";
  if (!headsign) return null;

  const routeId = typeof vehicle?.routeId === "string" ? vehicle.routeId.trim() : "";
  if (!routeId) return headsign;

  const escapedRouteId = routeId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const routePrefix = new RegExp(
    `^${escapedRouteId}\\s*(?:[-–—]?\\s*line\\s+|[-–—]\\s*)`,
    "i"
  );
  return headsign.replace(routePrefix, "").trim() || headsign;
}

export function freeRideMapPosition(vehicle, resolveTarget = (value) => value?.freeRideTarget) {
  if (vehicle?.routeId !== "FREE" || !Number.isFinite(vehicle?.lat) || !Number.isFinite(vehicle?.lng)) {
    return [vehicle?.lat, vehicle?.lng];
  }

  const target = resolveTarget(vehicle);
  if (target !== "union" && target !== "civic") return [vehicle.lat, vehicle.lng];

  const side = target === "union" ? 1 : -1; // NE for Union, SW for Civic
  const latOffset = FREE_RIDE_SIDE_OFFSET_M / 111_320;
  const lngOffset = FREE_RIDE_SIDE_OFFSET_M / (111_320 * Math.cos(vehicle.lat * Math.PI / 180));
  return [vehicle.lat + side * latOffset, vehicle.lng + side * lngOffset];
}

/**
 * Synchronize a Map<vehicleKey, L.Marker> with the current vehicle snapshot.
 * Page-specific icon creation, keying, selection, and marker callbacks remain
 * injected so this core never needs private data or page DOM references.
 */
export function syncVehicleMarkers({
  map,
  Leaflet,
  markers,
  vehicles,
  keyOf,
  positionOf,
  iconOf,
  signatureOf,
  markerOptions = {},
  keepMarker = () => false,
  onCreate = () => {},
  onUpdate = () => {},
  onIconChanged = () => {}
}) {
  const seen = new Set();

  for (const vehicle of Array.isArray(vehicles) ? vehicles : []) {
    const key = keyOf(vehicle);
    if (key === undefined || key === null || key === "") continue;
    seen.add(key);
    const signature = signatureOf(vehicle);
    let marker = markers.get(key);
    if (!marker) {
      marker = Leaflet.marker(positionOf(vehicle), {
        ...markerOptions,
        icon: iconOf(vehicle)
      }).addTo(map);
      marker._iconSignature = signature;
      markers.set(key, marker);
      onCreate(marker, vehicle, key);
    } else {
      marker.setLatLng(positionOf(vehicle));
      if (marker._iconSignature !== signature) {
        marker.setIcon(iconOf(vehicle));
        marker._iconSignature = signature;
        onIconChanged(marker, vehicle, key);
      }
    }
    marker._vehicle = vehicle;
    onUpdate(marker, vehicle, key);
  }

  for (const [key, marker] of markers) {
    if (seen.has(key) || keepMarker(marker, key)) continue;
    map.removeLayer(marker);
    markers.delete(key);
  }

  return seen;
}

/**
 * How many pixels of the map's bottom edge are hidden behind the browser's toolbar: the map container
 * is as tall as the screen on iOS but only `visibleHeight` of it can be seen. Never negative; 0 when
 * either height is unknown.
 */
export function coveredBottomPx(containerHeight, visibleHeight) {
  if (!Number.isFinite(containerHeight) || !Number.isFinite(visibleHeight) || !(visibleHeight > 0)) return 0;
  return Math.max(0, Math.round(containerHeight - visibleHeight));
}
