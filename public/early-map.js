// Builds the map and starts the tile requests the moment Leaflet is ready, without waiting for
// map.js (and the six modules it imports), the browser's location or the relay. It opens at the
// rider's last place (the same storage key map.js uses) or downtown, at the same zoom map.js would
// pick; map.js adopts window.__earlyMap and carries on from there. A classic script on purpose:
// nothing it needs is a module.
(function () {
  // The stylesheets sit below the scripts in <head> (so nothing waits on them to start), but a map built before
  // app.css is applied has the wrong size and starts tile requests for the wrong view. So the map, and
  // map.js (it awaits this promise), wait until the stylesheets have loaded.
  var sheetsReady = new Promise(function (resolve) {
    var pending = Array.prototype.filter.call(document.querySelectorAll('link[rel="stylesheet"]:not([media])'), function (l) { return !l.sheet; });
    var left = pending.length, done = false;
    function finish() { if (!done) { done = true; resolve(); } }
    if (!left) return finish();
    pending.forEach(function (l) { l.addEventListener("load", function () { if (--left <= 0) finish(); }); l.addEventListener("error", function () { if (--left <= 0) finish(); }); });
    setTimeout(finish, 4000);
  });
  window.__cssReady = sheetsReady;
  sheetsReady.then(build);
  function build() {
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
  }
})();
