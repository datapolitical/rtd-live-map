// Builds the map and starts the tile requests the moment Leaflet is ready, without waiting for
// map.js (and the six modules it imports), the browser's location or the relay. It opens at the
// rider's last place (the same storage key map.js uses) or downtown, at the same zoom map.js would
// pick; map.js adopts window.__earlyMap and carries on from there. A classic script on purpose:
// nothing it needs is a module.
// Our own map tiles (see tiles/ and .github/workflows/tiles.yml). Light and dark follow the phone's setting.
// Zoom 10-15 are plain image files, zoom 16 comes out of PMTiles archives by range request; the reader for those
// is fetched only when the map first reaches zoom 16. Outside the tiles that exist (public/tile-coverage.js)
// nothing is requested and the map shows its plain background.
window.__rtdTiles = function (L, map) {
  var coverage = (window.RTD_TILE_COVERAGE || { zooms: {} }).zooms;
  var rows = {};
  Object.keys(coverage).forEach(function (z) {
    var byRow = (rows[z] = {});
    coverage[z].forEach(function (r) { byRow[r[0]] = r[1]; });
  });
  function has(z, x, y) {
    var runs = rows[z] && rows[z][y];
    if (!runs) return false;
    for (var i = 0; i < runs.length; i++) if (x >= runs[i][0] && x <= runs[i][1]) return true;
    return false;
  }
  var dark = window.matchMedia("(prefers-color-scheme: dark)");
  var look = function () { return dark.matches ? "dark" : "light"; };
  var GROUND = { light: "#e9e8e5", dark: "#0d0e0f" };
  // The archives are read by range request, which Cloudflare's *.pages.dev addresses do not honour (they send the
  // whole file); there the map stops at zoom 15 and scales it up.
  var packed = !/\.pages\.dev$/.test(location.hostname);
  var reader = null;
  function loadReader(style) {
    if (reader && reader.style === style) return reader.ready;
    var archives = {};
    var ready = Promise.all([
      import("/vendor/pmtiles.mjs"),
      fetch("/tiles/manifest/" + style + ".json").then(function (r) { if (!r.ok) throw new Error("manifest " + r.status); return r.json(); })
    ]).then(function (parts) {
      var lib = parts[0], manifest = parts[1].archives;
      return function (x, y) {
        var found = manifest.find(function (a) { var b = a.bounds; return !b || (x >= b[0] && x < b[2] && y >= b[1] && y < b[3]); });
        if (!found) return Promise.resolve(null);
        var pm = archives[found.file] || (archives[found.file] = new lib.PMTiles("/tiles/pm/" + style + "/" + found.file));
        return pm.getZxy(16, x, y).then(function (t) { return t ? t.data : null; });
      };
    });
    reader = { style: style, ready: ready };
    return ready;
  }
  var Layer = L.TileLayer.extend({
    getTileUrl: function (c) { return "/tiles/img/" + look() + "/" + c.z + "/" + c.x + "/" + c.y + ".webp"; },
    createTile: function (coords, done) {
      if (!has(coords.z, coords.x, coords.y)) {
        var blank = document.createElement("div");
        setTimeout(function () { done(null, blank); }, 0);
        return blank;
      }
      if (coords.z < 16) return L.TileLayer.prototype.createTile.call(this, coords, done);
      var img = document.createElement("img");
      img.alt = "";
      img.setAttribute("role", "presentation");
      var style = look();
      loadReader(style).then(function (read) { return read(coords.x, coords.y); }).then(function (bytes) {
        if (!bytes) return done(null, img);
        var url = URL.createObjectURL(new Blob([bytes], { type: "image/webp" }));
        img.onload = function () { URL.revokeObjectURL(url); done(null, img); };
        img.onerror = function () { URL.revokeObjectURL(url); done(new Error("tile"), img); };
        img.src = url;
      }).catch(function (e) { done(e, img); });
      return img;
    }
  });
  var layer = new Layer("", {
    minNativeZoom: 10, maxNativeZoom: packed ? 16 : 15, maxZoom: 19,
    // Required by the data's licence (ODbL): visible attribution with the standard link to openstreetmap.org/copyright.
    // Kept as short as before, the status bar shares its row.
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  });
  function ground() { map.getContainer().style.background = GROUND[look()]; }
  ground();
  var change = function () { ground(); layer.redraw(); };
  if (dark.addEventListener) dark.addEventListener("change", change); else if (dark.addListener) dark.addListener(change);
  return layer.addTo(map);
};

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
    window.__rtdTiles(L, map)
      .once("tileload", function () { performance.mark("first-tile"); })
      .once("load", function () { performance.mark("tiles-loaded"); });
    window.__earlyMap = map;
  } catch (_) { /* map.js builds the map itself */ }
  }
})();
