// Builds the map and starts the tile requests the moment Leaflet is ready, without waiting for
// map.js (and the six modules it imports), the browser's location or the relay. It opens at the
// rider's last place (the same storage key map.js uses) or downtown, at the same zoom map.js would
// pick; map.js adopts window.__earlyMap and carries on from there. A classic script on purpose:
// nothing it needs is a module.
(function () {
  try {
    performance.mark("leaflet-ready");
    var center = [39.7455, -104.9926];
    try {
      var place = JSON.parse(localStorage.getItem("rtd-map-last-place") || "null");
      if (Array.isArray(place) && place.length === 2 && isFinite(place[0]) && isFinite(place[1])) center = place;
    } catch (_) { /* private mode or a corrupt value: start downtown */ }
    var map = L.map("map", { minZoom: 9 }).setView(center, 14);
    performance.mark("map-created");
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      // Required by OSM's tile usage policy (operations.osmfoundation.org/policies/tiles):
      // visible attribution, standard link back to openstreetmap.org/copyright.
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
      // Anonymous CORS, so the offline helper (sw.js) can keep real, readable tile responses.
      crossOrigin: true
    }).once("tileload", function () { performance.mark("first-tile"); })
      .once("load", function () { performance.mark("tiles-loaded"); })
      .addTo(map);
    window.__earlyMap = map;
  } catch (_) { /* map.js builds the map itself */ }
})();
