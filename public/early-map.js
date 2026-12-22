// Builds the map and starts the tile requests the moment Leaflet is ready, without waiting for
// map.js (and the six modules it imports), the browser's location or the relay. It opens at the
// rider's last place (the same storage key map.js uses) or downtown, at the same zoom map.js would
// pick; map.js adopts window.__earlyMap and carries on from there. A classic script on purpose:
// nothing it needs is a module.
// Our own map tiles (see tiles/ and .github/workflows/tiles.yml). Light and dark follow the phone's setting.
// Zoom 10-15 are plain image files (and zoom 9 when the wide set is deployed, see below), zoom 16 comes out of PMTiles archives by range request; the index that says where
// each tile sits arrives with the page (a preload link) and is read when the page is idle after its first paint. Outside the tiles that exist (public/tile-coverage.js)
// nothing is requested and the map shows its plain background.
// Zoom that stays where the fingers leave it. Leaflet rounds a pinch to a whole zoom when the fingers lift and
// animates there (the "bounce"). While the rider's last input was touch the map keeps any zoom (zoomSnap 0, and
// no spring back at the limits); while it was a mouse wheel or a trackpad it snaps to whole zooms as before,
// because fractional zoom from a wheel notch lands on blurry tiles. Mode follows the input, so a phone with a
// trackpad works either way. map.js calls this too in case it had to build the map itself.
window.__rtdZoomFeel = function (map) {
  if (!map || map.__zoomFeel) return;
  map.__zoomFeel = true;
  var el = map.getContainer();
  el.addEventListener("touchstart", function () { map.options.zoomSnap = 0; }, { passive: true, capture: true });
  el.addEventListener("wheel", function () { map.options.zoomSnap = 1; }, { passive: true, capture: true });
};

// Slow mode: a page opened from the saved copy means the network was late (the page is about 3 KB compressed, so its
// lateness is the signal; navigator.connection does not exist in Safari). Until the first vehicles are drawn the
// relay's data goes first: map tiles that are not saved, the tile index, the tile-version check and the helper's
// download of the next version wait (see map.js, which calls release, and sw.js). It leaves by itself: release comes with the
// first vehicles, or after SLOW_MAX_MS whatever happens, so nothing is held for good.
window.__rtdSlow = (function () {
  var SLOW_MAX_MS = 15000;
  var on = !!(window.__early && window.__early.slow);
  var waiting = [];
  var state = { on: on, done: !on, why: on ? "opened from the saved copy (the page was late)" : "the page came from the network in time", leftAt: null, leftBecause: null };
  state.then = function (fn) { if (state.done) fn(); else waiting.push(fn); };
  state.release = function (because) {
    if (state.done) return;
    state.done = true;
    state.leftAt = Math.round(performance.now());
    state.leftBecause = because;
    waiting.splice(0).forEach(function (fn) { try { fn(); } catch (_) { /* a held job failing is its own */ } });
  };
  if (on) setTimeout(function () { state.release("held for " + SLOW_MAX_MS / 1000 + " s"); }, SLOW_MAX_MS);
  return state;
})();

window.__rtdTiles = function (L, map) {
  var coverage = (window.RTD_TILE_COVERAGE || { zooms: {} }).zooms;
  var rows = {};
  Object.keys(coverage).forEach(function (z) {
    var byRow = (rows[z] = {});
    coverage[z].forEach(function (r) { byRow[r[0]] = r[1]; });
  });
  // The wider set of the lowest zooms (tiles/make-wide.mjs): when the deploy has it, scripts/inject-tile-index.mjs
  // names its coverage in a meta tag of the page, a tile of zoom 9 exists (so zoom 9 is drawn from its own tiles
  // instead of zoom 10 scaled down) and zoom 10 reaches well past the district. Each of its rows replaces the same row
  // of the ordinary coverage (it contains it). Without the tag nothing changes.
  var wide = null;
  try {
    var wideMeta = document.querySelector('meta[name="tile-wide"]');
    var parsed = wideMeta && wideMeta.content ? JSON.parse(wideMeta.content) : null;
    if (parsed && parsed.zooms && parsed.zooms["9"] && parsed.zooms["10"]) wide = parsed.zooms;
  } catch (_) { wide = null; }
  if (wide) Object.keys(wide).forEach(function (z) {
    var byRow = (rows[z] = rows[z] || {});
    wide[z].forEach(function (r) { byRow[r[0]] = r[1]; });
  });
  function has(z, x, y) {
    var runs = rows[z] && rows[z][y];
    if (!runs) return false;
    for (var i = 0; i < runs.length; i++) if (x >= runs[i][0] && x <= runs[i][1]) return true;
    return false;
  }
  var dark = window.matchMedia("(prefers-color-scheme: dark)");
  var look = function () { return dark.matches ? "dark" : "light"; };
  // The archives are read by range request, which Cloudflare's *.pages.dev addresses do not honour (they send the
  // whole file); there the map stops at zoom 15 and scales it up.
  var packed = !/\.pages\.dev$/.test(location.hostname);
  // Zoom 16: one small hashed file (the index) lists where every tile sits in its archive, so a tile costs one
  // range request. It is fetched when the map is idle after the first paint, for the style in use only.
  // Zoom 16 tiles kept per tile (see the reader below).
  var KEPT = "tiles16", KEPT_CAP = 300, keptPuts = 0;
  var skipKept = /[?&]cold=1(?:&|#|$)/.test(location.search);
  function keptTile(style, w, fetchRange) {
    if (!window.caches) return fetchRange();
    var key = location.origin + "/tiles16/" + style + "/" + w[0] + "/" + w[1] + "/" + w[2];
    return caches.open(KEPT).then(function (cache) {
      return (skipKept ? Promise.resolve(null) : cache.match(key)).then(function (hit) {
        if (hit) return hit.arrayBuffer();
        return fetchRange().then(function (buf) {
          if (buf.byteLength === w[2]) {
            cache.put(key, new Response(buf.slice(0), { headers: { "content-type": "image/webp" } })).then(function () {
              if (++keptPuts % 25) return;
              return cache.keys().then(function (keys) { return Promise.all(keys.slice(0, Math.max(0, keys.length - KEPT_CAP)).map(function (k) { return cache.delete(k); })); });
            }).catch(function () {});
          }
          return buf;
        });
      });
    }).catch(fetchRange);
  }
  var reader = null, healed = false;
  function loadReader(style) {
    if (reader && reader.style === style) return reader.ready;
    // The deploy puts a preload link for each style's index into index.html (scripts/inject-tile-index.mjs), so the
    // file travels with the first page load; without it the manifest names the file.
    var link = healed ? null : document.querySelector('link[data-tile-index="' + style + '"]');
    var named = link ? Promise.resolve(link.getAttribute("href")) : fetch("/tiles/manifest/" + style + ".json", { cache: "no-cache" }).then(function (r) { if (!r.ok || /text\/html/i.test(r.headers.get("content-type") || "")) throw new Error("manifest " + r.status); return r.json(); }).then(function (m) { return "/tiles/pm/" + style + "/" + m.index; });
    var held = window.__rtdSlow.done ? Promise.resolve() : new Promise(function (go) { window.__rtdSlow.then(go); });
    var ready = held.then(function () { return named; })
      .then(function (href) { return fetch(href).then(function (r) { if (!r.ok || /text\/html/i.test(r.headers.get("content-type") || "")) throw new Error("index " + r.status); return r.json(); }); })
      .then(function (idx) {
        var where = new Map();
        idx.archives.forEach(function (a) {
          var x = 0, y = 0, end = 0;
          for (var i = 0; i < a.x.length; i++) {
            x += a.x[i]; y += a.y[i];
            var off = end + a.o[i];
            where.set(x * 131072 + y, [a.file, off, a.l[i]]);
            end = off + a.l[i];
          }
        });
        return function (x, y) {
          var w = where.get(x * 131072 + y);
          if (!w) return Promise.resolve(null);
          var direct = function () {
            return fetch("/tiles/pm/" + style + "/" + w[0], { headers: { range: "bytes=" + w[1] + "-" + (w[1] + w[2] - 1) } }).then(function (res) {
              if (res.status !== 206 && res.status !== 200) throw new Error("range " + res.status);
              return res.arrayBuffer().then(function (buf) { return res.status === 206 ? buf : buf.slice(w[1], w[1] + w[2]); });
            });
          };
          // The browser does not reuse range requests from its HTTP cache, so each tile's bytes are kept in the Cache
          // API under their own address (the last 300): a repeat visit reads them from there. ?cold=1 skips the copy.
          return keptTile(style, w, direct);
        };
      });
    reader = { style: style, ready: ready };
    return ready;
  }
  if (packed) {
    var warm = function () { loadReader(look()).catch(function () { reader = null; }); };
    if (window.requestIdleCallback) setTimeout(function () { window.requestIdleCallback(warm, { timeout: 4000 }); }, 1500); else setTimeout(warm, 3000);
  }
  // The deploy names the version of the tile set in a meta tag (scripts/inject-tile-index.mjs): new tiles, new addresses.
  var versionMeta = document.querySelector('meta[name="tile-version"]');
  var version = versionMeta && versionMeta.content ? versionMeta.content : "";
  function tileVersion() { return version ? version + "/" : ""; }
  // A page opened from the phone's saved copy can name a tile set the site no longer has. /tile-version.txt (a tiny
  // file, never cached) names the current one: if it differs, switch the tiles to it without a reload, and ask the
  // helper to fetch the current page so the next open is current too. Runs shortly after the start and when a tile fails.
  var checkedAt = 0, checking = false;
  function heal() {
    if (!window.__rtdSlow.done) { window.__rtdSlow.then(heal); return; } // the version check waits for the first vehicles in slow mode
    var now = Date.now();
    if (checking || now - checkedAt < 10000) return;
    checking = true; checkedAt = now;
    fetch("/tile-version.txt", { cache: "no-store" }).then(function (r) {
      if (!r.ok || /text\/html/i.test(r.headers.get("content-type") || "")) throw new Error("version " + r.status);
      return r.text();
    }).then(function (text) {
      var current = text.trim();
      if (!/^[0-9a-f]{6,64}$/.test(current) || current === version) return;
      version = current;
      healed = true; reader = null;
      if (versionMeta) versionMeta.content = current;
      layer.redraw();
      try { navigator.serviceWorker.getRegistration().then(function (reg) { if (reg) reg.update(); }).catch(function () {}); } catch (_) { /* no helper */ }
    }).catch(function () {}).then(function () { checking = false; });
  }
  var Layer = L.TileLayer.extend({
    getTileUrl: function (c) { return "/tiles/img/" + tileVersion() + look() + "/" + c.z + "/" + c.x + "/" + c.y + ".webp"; },
    // Slow mode, before the first vehicles: a tile the phone has saved is shown at once (it costs no download); any other
    // waits for the vehicles. The same image element and Leaflet's own load handlers, only the address is set later.
    heldTile: function (coords, done) {
      var layer = this, tile = document.createElement("img"), url = this.getTileUrl(coords);
      tile.alt = "";
      tile.setAttribute("role", "presentation");
      var go = function () {
        L.DomEvent.on(tile, "load", L.Util.bind(layer._tileOnLoad, layer, done, tile));
        L.DomEvent.on(tile, "error", L.Util.bind(layer._tileOnError, layer, done, tile));
        tile.src = url;
      };
      var saved = window.caches ? caches.open("tiles").then(function (c) { return c.match(new URL(url, location.href).href); }) : Promise.resolve(null);
      saved.catch(function () { return null; }).then(function (hit) { if (hit) go(); else window.__rtdSlow.then(go); });
      return tile;
    },
    createTile: function (coords, done) {
      if (!has(coords.z, coords.x, coords.y)) {
        var blank = document.createElement("div");
        setTimeout(function () { done(null, blank); }, 0);
        return blank;
      }
      if (coords.z < 16 && !window.__rtdSlow.done) return this.heldTile(coords, done);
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
    minNativeZoom: wide ? 9 : 10, maxNativeZoom: packed ? 16 : 15, maxZoom: 19,
    // Required by the data's licence (ODbL): visible attribution with the standard link to openstreetmap.org/copyright.
    // Kept as short as before, the status bar shares its row.
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  });
  layer.on("tileerror", heal);
  setTimeout(heal, 1200);
  // The ground behind the tiles is --map-ground in app.css, which follows light and dark by itself.
  var change = function () { layer.redraw(); };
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
    var map = L.map("map", { minZoom: 9, bounceAtZoomLimits: false }).setView(center, 14);
    window.__rtdZoomFeel(map);
    performance.mark("map-created");
    window.__rtdTiles(L, map)
      .once("tileload", function () { performance.mark("first-tile"); })
      .once("load", function () { performance.mark("tiles-loaded"); });
    window.__earlyMap = map;
  } catch (_) { /* map.js builds the map itself */ }
  }
})();
