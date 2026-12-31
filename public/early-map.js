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
// The last few uncaught errors (time, message, first line of the stack) for the debug text: a handler that throws in the middle of a
// map move can leave the tile layer dead while everything else carries on.
(function () {
  var list = window.__rtdErrors = [];
  list.total = 0;
  function note(kind, message, stack) {
    list.total++;
    var first = String(stack || "").split("\n").filter(function (l) { return l.trim(); })[0] || "";
    list.push({ at: Date.now(), kind: kind, message: String(message || "").slice(0, 140), where: first.trim().slice(0, 140) });
    if (list.length > 5) list.shift();
  }
  if (!window.addEventListener) return;
  window.addEventListener("error", function (e) { note("error", e && e.message, (e && e.error && e.error.stack) || (e && e.filename ? e.filename + ":" + e.lineno + ":" + e.colno : "")); });
  window.addEventListener("unhandledrejection", function (e) { var r = e && e.reason; note("rejection", (r && r.message) || r, r && r.stack); });
})();

window.__rtdZoomFeel = function (map) {
  if (!map || map.__zoomFeel) return;
  map.__zoomFeel = true;
  var el = map.getContainer();
  el.addEventListener("touchstart", function () { map.options.zoomSnap = 0; }, { passive: true, capture: true });
  el.addEventListener("wheel", function () { map.options.zoomSnap = 1; }, { passive: true, capture: true });
};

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
  // One reader per packed zoom: "" is zoom 16 (its index rides in the page as a preload link), "-17" is zoom 17 (its index
  // is only fetched when the map first needs a zoom 17 tile, see the second layer below).
  var readers = { "": null, "-17": null }, healed = false;
  function loadReader(style, sfx) {
    sfx = sfx || "";
    var reader = readers[sfx];
    if (reader && reader.style === style) return reader.ready;
    // The deploy puts a preload link for each style's index into index.html (scripts/inject-tile-index.mjs), so the
    // file travels with the first page load; without it the manifest names the file.
    var link = healed || sfx ? null : document.querySelector('link[data-tile-index="' + style + '"]');
    var named = link ? Promise.resolve(link.getAttribute("href")) : fetch("/tiles/manifest/" + style + sfx + ".json", { cache: "no-cache" }).then(function (r) { if (!r.ok || /text\/html/i.test(r.headers.get("content-type") || "")) throw new Error("manifest " + r.status); return r.json(); }).then(function (m) { return "/tiles/pm/" + style + "/" + m.index; });
    var ready = named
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
    readers[sfx] = { style: style, ready: ready };
    return ready;
  }
  if (packed) {
    var warm = function () { loadReader(look()).catch(function () { readers[""] = null; }); };
    if (window.requestIdleCallback) setTimeout(function () { window.requestIdleCallback(warm, { timeout: 4000 }); }, 1500); else setTimeout(warm, 3000);
  }
  // The deploy names the version of the tile set in a meta tag (scripts/inject-tile-index.mjs): new tiles, new addresses.
  var versionMeta = document.querySelector('meta[name="tile-version"]');
  var version = versionMeta && versionMeta.content ? versionMeta.content : "";
  function tileVersion() { return version ? version + "/" : ""; }
  // A page that has stayed open (or was opened from an old saved copy) can name a tile set the site no longer has. /tile-version.txt (a tiny
  // file, never cached) names the current one: if it differs, switch the tiles to it without a reload. Runs shortly after the start and when a tile fails.
  var checkedAt = 0, checking = false;
  var layer17 = null; // the zoom 17 layer, when the deploy has the packed tiles (set below)
  // The same tile set can fail too: the phone was asleep or offline when the tiles were asked for. Leaflet never asks for a failed
  // tile again until the map moves, so an open page stayed empty until it was reloaded. The tiles that failed are remembered (by
  // address); once /tile-version.txt answers again only those are asked for again, the tiles that loaded stay as they are (a few
  // tries, and again each time the phone wakes or comes back online; the count starts over once a retried tile has loaded).
  var failedTiles = {}, failedCount = 0, retried = {}, tries = 0, retryTimer = 0, bust = {};
  function tileKey(c) { return c.x + ":" + c.y + ":" + c.z; }
  function retrySoon(ms) {
    if (!failedCount || retryTimer || tries >= 8) return;
    retryTimer = setTimeout(function () { retryTimer = 0; if (failedCount) heal(); }, ms);
  }
  // Takes each failed tile that is still in the layer out of it, then lets the layer ask for what is missing (a failed tile counts as
  // loaded for Leaflet, so asking alone would not repeat it). A tile that is no longer in the layer is dropped from the list.
  function redrawFailed() {
    var keys = Object.keys(failedTiles), removed = 0;
    failedTiles = {}; failedCount = 0;
    if (!layer._tiles || !layer._removeTile || !layer._update) return layer.redraw();
    keys.forEach(function (k) { if (layer._tiles[k]) { layer._removeTile(k); retried[k] = 1; removed++; } });
    if (removed) layer._update();
  }
  function heal() {
    var now = Date.now();
    if (checking) return retrySoon(10100); // the answer in flight may not cover a tile that fails just after it
    if (now - checkedAt < 10000) return retrySoon(10100 - (now - checkedAt));
    checking = true; checkedAt = now;
    fetch("/tile-version.txt", { cache: "no-store" }).then(function (r) {
      if (!r.ok || /text\/html/i.test(r.headers.get("content-type") || "")) throw new Error("version " + r.status);
      return r.text();
    }).then(function (text) {
      var current = text.trim();
      if (!/^[0-9a-f]{6,64}$/.test(current)) return;
      if (current === version) {
        if (!failedCount || tries >= 8) return;
        tries++;
        readers[""] = null; readers["-17"] = null;
        return redrawFailed();
      }
      version = current;
      failedTiles = {}; failedCount = 0; retried = {};
      healed = true; readers[""] = null; readers["-17"] = null;
      if (versionMeta) versionMeta.content = current;
      layer.redraw();
      if (layer17) layer17.redraw();
    }).catch(function () { tries++; retrySoon(15000); }).then(function () { checking = false; });
  }
  function resume() { if (failedCount) { tries = 0; heal(); } }
  if (window.addEventListener) { window.addEventListener("online", resume); window.addEventListener("pageshow", resume); }
  if (document.addEventListener) document.addEventListener("visibilitychange", function () { if (!document.hidden) resume(); });
  var Layer = L.TileLayer.extend({
    // A tile the safety net replaced is asked for under a new address (?r=): a browser lets a second picture with the address of a
    // request that is still open join it, and a request that never answers would then be waiting for ever for the new tile too.
    getTileUrl: function (c) { var r = bust[tileKey(c)]; return "/tiles/img/" + tileVersion() + look() + "/" + c.z + "/" + c.x + "/" + c.y + ".webp" + (r ? "?r=" + r : ""); },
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
    minNativeZoom: wide ? 9 : 10, maxNativeZoom: packed ? 16 : 15, maxZoom: 19,
    // Required by the data's licence (ODbL): visible attribution with the standard link to openstreetmap.org/copyright.
    // Kept as short as before, the status bar shares its row.
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  });
  layer.on("tileerror", function (e) {
    var k = e && e.coords ? tileKey(e.coords) : "";
    if (k && !failedTiles[k]) { failedTiles[k] = 1; failedCount++; }
    heal();
  });
  layer.on("tileload", function (e) {
    var k = e && e.coords ? tileKey(e.coords) : "";
    if (k && retried[k]) { delete retried[k]; tries = 0; }
  });
  setTimeout(heal, 1200);
  // Zoom 17 (tiles/make-list17.mjs: the children of every zoom 16 tile, the optional release asset tiles-17.tar). A second layer
  // above the first, drawn only from zoom 16.5 (Leaflet rounds the zoom to pick the tile level), so the zoom 16 layer
  // keeps stretching underneath: a zoom 17 tile that does not exist, or a deploy without the asset, leaves the stretched
  // zoom 16 tile showing, never a blank square. Nothing about zoom 17 is requested before a zoom 17 tile is wanted, which
  // is after the map passes zoom 16.5: its index (named by manifest/<style>-17.json) is fetched then, once.
  if (packed) {
    var Layer17 = L.TileLayer.extend({
      createTile: function (coords, done) {
        // Like zoom 16: the element comes back at once, the picture is set when its bytes arrive. No bytes, or any error,
        // leaves an empty picture, and the stretched zoom 16 tile below shows.
        var img = document.createElement("img");
        img.alt = ""; img.setAttribute("role", "presentation");
        loadReader(look(), "-17").then(function (read) { return read(coords.x, coords.y); }).then(function (bytes) {
          if (!bytes) return done(null, img);
          var url = URL.createObjectURL(new Blob([bytes], { type: "image/webp" }));
          img.onload = function () { URL.revokeObjectURL(url); done(null, img); };
          img.onerror = function () { URL.revokeObjectURL(url); img.removeAttribute("src"); done(null, img); };
          img.src = url;
        }).catch(function () { done(null, img); });
        return img;
      },
      // The tiles are opaque pictures of the same map as the zoom 16 tile beneath: no fade-in, or the two would show together.
      _updateOpacity: function () {
        if (!this._map) return;
        L.DomUtil.setOpacity(this._container, this.options.opacity);
        for (var key in this._tiles) { var t = this._tiles[key]; t.active = true; L.DomUtil.setOpacity(t.el, 1); }
        this._pruneTiles();
      }
    });
    // minZoom 16.5, not 17: Leaflet compares the map's own zoom with it when it prunes tiles (so 17 would remove them all below 17) and the rounded zoom when it picks the level.
    // zIndex 2: both layers are added to the map in this order, and with the same z-index the later one (zoom 16) would paint over this.
    layer17 = new Layer17("", { minZoom: 16.5, minNativeZoom: 17, maxNativeZoom: 17, maxZoom: 19, zIndex: 2 }).addTo(map);
  }
  // The ground behind the tiles is --map-ground in app.css, which follows light and dark by itself.
  //
  // ---- The look follows the phone's setting, but only when the page can be seen and the look really differs ----
  // iPhones flip light and dark for a moment when an app goes to the background (to take the app switcher's pictures). A redraw at
  // that moment removes every tile and asks for new ones just as the page is suspended. So a change is noted, waited for a moment, and
  // acted on only when the page is visible and the look the tiles were drawn in is not the look the phone has now. A flip there and back
  // changes nothing on screen, and nothing is asked for.
  var shown = look(), lookTimer = 0;
  function applyLook() {
    if (lookTimer) { clearTimeout(lookTimer); lookTimer = 0; }
    if (hiddenNow() || look() === shown) return;
    shown = look();
    watch.lookRedraws++;
    layer.redraw();
    if (layer17) layer17.redraw();
  }
  var change = function () {
    watch.schemeChanges++; watch.schemeAt = nowMs(); watch.schemeTo = look(); watch.schemeHidden = hiddenNow();
    if (lookTimer) clearTimeout(lookTimer);
    lookTimer = setTimeout(applyLook, 400);
  };
  if (dark.addEventListener) dark.addEventListener("change", change); else if (dark.addListener) dark.addListener(change);

  // ---- The safety net: it judges the result, not the events ----
  // Whatever makes the streets disappear (a request that never answers, a redraw that went nowhere, a tile left transparent, a layer
  // that is no longer on the page), the page looks at the tiles themselves: every tile the view should have is in the layer, has
  // finished, shows a real picture and is not transparent. It looks when the page becomes visible, on pageshow, and every 15 s while
  // visible. A tile still loading gets a fair time first (8 s of visible time); only the bad ones are replaced, a few tries each;
  // a layer that is in the wrong state is rebuilt (3 times in 10 minutes at most). Good tiles are never taken out.
  // The numbers can be set before this script runs: window.RTD_TILE_WATCH = { fair, every, settle, quick } in ms (the checks use that).
  var cfg = window.RTD_TILE_WATCH || {};
  var FAIR = cfg.fair || 8000, EVERY = cfg.every || 15000, SETTLE = cfg.settle || 1500, QUICK = cfg.quick || 4000, STUCK = cfg.stuck || 5000;
  var FADE_FAIR = 1500, MAX_TRIES = 3, MAX_REBUILDS = 3, REBUILD_WINDOW = 600000;
  var born = {}, perTile = {}, rebuilds = [], scanTimer = 0, settleTimer = 0, quickRun = 0, busySkips = 0, emptyRuns = 0, missingRuns = 0, animSince = 0, lastScanAt = 0;
  // Only a real map is watched (the stub in the unit tests has no size to judge).
  var real = typeof map.getSize === "function" && typeof layer._removeTile === "function" && typeof L.point === "function" && !!L.DomUtil;
  var clearT = typeof clearTimeout === "function" ? clearTimeout : function () {};
  function nowMs() { return Date.now(); }
  function hiddenNow() { return document.hidden === true || document.visibilityState === "hidden"; }
  var watch = window.__rtdTileWatch = {
    startedAt: nowMs(), visibleAt: hiddenNow() ? null : nowMs(), hiddenAt: hiddenNow() ? nowMs() : null, visibles: 0, hides: 0, pageshows: 0, pagehides: 0, pagehideAt: null,
    schemeChanges: 0, schemeAt: null, schemeTo: null, schemeHidden: null, lookRedraws: 0,
    started: 0, loaded: 0, errored: 0,
    scans: 0, acts: 0, replaced: 0, unfaded: 0, rebuilds: 0, resized: 0, unstuck: 0, asked: 0, gaveUp: 0, errors: 0, lastError: "", zoomHealed: 0, zoomHealedAt: null,
    lastScan: null, lastAct: null
  };
  layer.on("tileloadstart", function (e) { var k = e && e.coords ? tileKey(e.coords) : ""; if (k) born[k] = nowMs(); watch.started++; });
  layer.on("tileload", function () { watch.loaded++; });
  layer.on("tileerror", function () { watch.errored++; });

  // True while the rider's fingers or an animation are moving the map: the tiles are not judged then (a few skips at most).
  function moving() {
    try {
      if (map._animatingZoom || map._zooming) return true;
      if (map._panAnim && map._panAnim._inProgress) return true;
      if (map.touchZoom && map.touchZoom._zooming) return true;
      if (map.dragging && map.dragging._draggable && map.dragging._draggable._moving) return true;
    } catch (_) { /* not a real map */ }
    return false;
  }
  // What the view should have and what it has. It only reads: nothing is changed here (the debug text calls it too).
  function census() {
    var c = { expected: 0, present: 0, loaded: 0, broken: 0, loading: 0, hung: 0, transparent: 0, missing: 0, stale: 0, detached: 0, blank: 0, bad: [], good: [], state: [], mapW: 0, mapH: 0, boxW: 0, boxH: 0, tileZoom: layer._tileZoom, wantZoom: null, mapZoom: map.getZoom(), zoomMismatch: false };
    var size = map.getSize(), box = map.getContainer(), host = layer.getContainer && layer.getContainer(), t = nowMs();
    c.mapW = size.x; c.mapH = size.y; c.boxW = box.clientWidth; c.boxH = box.clientHeight;
    c.anim = !!map._animatingZoom; c.layerTiles = Object.keys(layer._tiles || {}).length;
    c.tileEls = host && host.querySelectorAll ? host.querySelectorAll(".leaflet-tile").length : 0;
    if (host && host.isConnected) { var hs = window.getComputedStyle(host), hr = host.getBoundingClientRect(); c.host = { opacity: hs.opacity, visibility: hs.visibility, display: hs.display, w: Math.round(hr.width), h: Math.round(hr.height) }; }
    if (!layer._map || !map.hasLayer(layer)) c.state.push("layer-not-on-map");
    else if (!host || !host.isConnected) c.state.push("layer-container-detached");
    else {
      var cs = window.getComputedStyle(host);
      if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) < 0.99) c.state.push("layer-container-hidden");
    }
    var tz = layer._tileZoom;
    if (tz === undefined || tz === null) { if (!c.state.length) c.state.push("no-tile-zoom"); return c; }
    var rounded = Math.round(c.mapZoom);
    c.wantZoom = layer._clampZoom ? layer._clampZoom(rounded) : rounded;
    c.zoomMismatch = c.wantZoom !== tz;
    if (!(c.mapW > 0 && c.mapH > 0)) return c;
    var range = layer._pxBoundsToTileRange(layer._getTiledPixelBounds(map.getCenter()));
    // The age of a tile counts from the later of its request and the moment the page was last made visible: a request that
    // lived through a suspension has not had a fair time yet.
    var since = watch.visibleAt || 0;
    for (var y = range.min.y; y <= range.max.y; y++) {
      for (var x = range.min.x; x <= range.max.x; x++) {
        var coords = L.point(x, y); coords.z = tz;
        if (!layer._isValidTile(coords)) continue;
        var wrapped = layer._wrapCoords(coords);
        if (!has(wrapped.z, wrapped.x, wrapped.y)) { c.blank++; continue; } // outside the tiles that exist: nothing is requested, by design
        var key = tileKey(coords), tile = layer._tiles[key];
        c.expected++;
        if (!tile) { c.missing++; c.bad.push([key, "missing"]); continue; }
        c.present++;
        var el = tile.el, age = t - Math.max(born[key] || t, since);
        if (!el || !el.isConnected) { c.detached++; c.bad.push([key, "detached"]); continue; }
        if (!tile.loaded) {
          c.loading++;
          if (age > FAIR) { c.hung++; c.bad.push([key, "hung"]); }
          continue;
        }
        var src = el.getAttribute ? el.getAttribute("src") : null;
        if (src && !(el.complete && el.naturalWidth > 0)) { c.broken++; c.bad.push([key, "broken"]); continue; }
        var opacity = el.style && el.style.opacity !== "" ? parseFloat(el.style.opacity) : 1;
        if (opacity < 0.99 && t - tile.loaded > FADE_FAIR) { c.transparent++; c.bad.push([key, "transparent"]); continue; }
        var made = /\/(dark|light)\/\d+\//.exec(src || "");
        if (made && made[1] !== shown && !lookTimer) { c.stale++; c.bad.push([key, "stale-look"]); continue; }
        c.loaded++; c.good.push(key);
      }
    }
    return c;
  }
  // Leaflet takes a tile element out of the page but leaves its request running; a request that never answers would keep holding
  // its connection (a phone allows few at once), so a tile that is replaced has its request ended first (no event comes of it).
  function cancelLoading(tile) {
    try { var el = tile && tile.el; if (el && el.tagName === "IMG" && !el.complete && el.getAttribute("src")) el.removeAttribute("src"); } catch (_) { /* nothing to end */ }
  }
  function rebuild() {
    try { Object.keys(layer._tiles || {}).forEach(function (k) { var tile = layer._tiles[k]; if (!tile.loaded) bust[k] = nowMs().toString(36) + "b"; cancelLoading(tile); }); } catch (_) { /* a layer in a strange state */ }
    try { map.removeLayer(layer); } catch (_) { /* it was not on the map */ }
    born = {}; perTile = {}; failedTiles = {}; failedCount = 0; retried = {};
    readers[""] = null; readers["-17"] = null;
    layer.addTo(map);
    if (layer17) layer17.redraw();
  }
  function describe(c) {
    var parts = [];
    ["missing", "hung", "broken", "transparent", "stale", "detached"].forEach(function (k) { if (c[k]) parts.push(c[k] + " " + k); });
    if (c.state.length) parts.push("layer: " + c.state.join(" + "));
    if (c.zoomMismatch) parts.push("layer zoom " + c.tileZoom + " but the view wants " + c.wantZoom);
    if (Math.abs(c.boxW - c.mapW) > 1 || Math.abs(c.boxH - c.mapH) > 1) parts.push("map size " + c.mapW + "x" + c.mapH + " but the box is " + c.boxW + "x" + c.boxH);
    return parts.length ? parts.join(", ") : "all good (" + c.loaded + " of " + c.expected + (c.loading ? ", " + c.loading + " still loading" : "") + ")";
  }
  // Does the smallest thing that fixes what census() found. Returns what it did, as short sentences.
  function act(c) {
    var did = [], t = nowMs(), removed = 0, zoom16 = false;
    c.good.forEach(function (k) { delete perTile[k]; });
    if (c.boxW > 0 && c.boxH > 0 && (Math.abs(c.boxW - c.mapW) > 1 || Math.abs(c.boxH - c.mapH) > 1)) {
      // Leaflet only measures its box on a window resize; the page can come back with another size and no such event.
      map.invalidateSize({ pan: false, animate: false }); watch.resized++;
      return ["measured the map again (" + c.mapW + "x" + c.mapH + " to " + c.boxW + "x" + c.boxH + ")"];
    }
    if (!c.state.length && c.expected > 0 && c.present === 0) {
      // The layer has no tile at all for a view that needs some: ask once, and rebuild if asking changed nothing.
      if (++emptyRuns > 1) c.state.push("layer-empty");
      else { layer._update(); watch.asked++; return ["asked the layer for its tiles (it had none)"]; }
    } else emptyRuns = 0;
    // Tiles the view needs that the layer never made, again and again although it was asked: asking does nothing, so rebuild.
    if (c.missing && !c.state.length) { if (++missingRuns > 1) c.state.push("tiles-not-arriving"); } else if (!c.missing) missingRuns = 0;
    if (c.state.length) {
      rebuilds = rebuilds.filter(function (when) { return t - when < REBUILD_WINDOW; });
      if (rebuilds.length >= MAX_REBUILDS) { if (rebuilds.length === MAX_REBUILDS) { rebuilds.push(t); watch.gaveUp++; } return ["gave up rebuilding the layer (" + c.state.join(" + ") + ")"]; }
      rebuilds.push(t); watch.rebuilds++; rebuild();
      return ["rebuilt the layer (" + c.state.join(" + ") + ")"];
    }
    if (c.zoomMismatch) { layer.redraw(); watch.asked++; did.push("redrew the layer (zoom " + c.tileZoom + " for a view that wants " + c.wantZoom + ")"); return did; }
    var asked = 0;
    c.bad.forEach(function (b) {
      var key = b[0], kind = b[1], tile = layer._tiles[key];
      if (kind === "missing") { asked++; return; }
      if (!tile) return;
      var n = perTile[key] = (perTile[key] || 0) + 1;
      if (n > MAX_TRIES) { if (n === MAX_TRIES + 1) watch.gaveUp++; return; }
      if (kind === "transparent" && n === 1) {
        // The picture is there; only its fade did not finish. Showing it needs no new request.
        L.DomUtil.setOpacity(tile.el, 1); tile.active = true; watch.unfaded++; did.push("showed " + key + " (was transparent)");
        return;
      }
      if (+key.split(":")[2] >= 16) zoom16 = true;
      bust[key] = nowMs().toString(36) + n;
      layer._removeTile(key); cancelLoading(tile); removed++; watch.replaced++;
      did.push("replaced " + key + " (" + kind + ")");
    });
    if (zoom16) { readers[""] = null; readers["-17"] = null; }
    if (removed || asked) { layer._update(); if (asked) { watch.asked++; did.push("asked for " + asked + " missing"); } }
    return did;
  }
  // A zoom animation cut off for good (the page was suspended in the middle) leaves map._animatingZoom true: the layer then ignores
  // every later move (GridLayer._onMoveEnd returns at once) and the map shows no new tile while everything else carries on.
  function unstick() {
    var t = nowMs();
    if (!map._animatingZoom) { animSince = 0; return []; }
    if (!animSince) { animSince = t; return []; }
    if (t - animSince < STUCK) return [];
    animSince = 0; watch.unstuck++;
    try { if (map._animateToCenter && map._animateToZoom !== undefined) map._onZoomTransitionEnd(); } catch (_) { /* finished by hand below */ }
    if (map._animatingZoom) { map._animatingZoom = false; try { L.DomUtil.removeClass(map._mapPane, "leaflet-zoom-anim"); } catch (_) { /* no pane */ } }
    layer._update();
    return ["ended a zoom animation that had not finished in " + Math.round(STUCK / 1000) + " s"];
  }
  function schedule(ms) {
    clearT(scanTimer);
    scanTimer = setTimeout(function () { scanTimer = 0; scan("interval"); }, ms);
  }
  function scan(why) {
    clearT(scanTimer); scanTimer = 0;
    if (hiddenNow()) return; // looks again when the page is visible
    var t = nowMs();
    if (t - lastScanAt < 400) return schedule(1000);
    var freed = [];
    try { freed = unstick(); } catch (e) { watch.errors++; watch.lastError = String(e && e.message || e).slice(0, 140); }
    if (moving() && busySkips++ < 3) return schedule(1500);
    busySkips = 0; lastScanAt = t;
    var c, did = [];
    try { c = census(); did = freed.concat(act(c)); } catch (e) {
      watch.errors++; watch.lastError = String(e && e.message || e).slice(0, 140);
      return schedule(EVERY);
    }
    watch.scans++;
    watch.lastScan = { at: t, why: why, found: describe(c), did: did.slice() };
    if (did.length) { watch.acts++; watch.lastAct = { at: t, why: why, found: describe(c), did: did.slice() }; }
    quickRun = did.length || c.loading ? quickRun + 1 : 0;
    schedule(quickRun && quickRun <= 8 ? QUICK : EVERY);
  }
  function onVisible(why) {
    watch.visibleAt = nowMs(); watch.visibles++;
    applyLook();
    if (!real) return;
    clearT(settleTimer);
    settleTimer = setTimeout(function () { settleTimer = 0; scan(why); }, SETTLE);
  }
  if (document.addEventListener) document.addEventListener("visibilitychange", function () {
    if (hiddenNow()) { watch.hiddenAt = nowMs(); watch.hides++; clearT(scanTimer); clearT(settleTimer); scanTimer = settleTimer = 0; }
    else onVisible("visible");
  });
  // Leaflet empties each tile layer's zoom on "viewprereset" and gives it back on "viewreset". If anything throws between the two (any
  // handler of any "moveend", "zoom" or "movestart" while the map is reset), the layer is left without a zoom: it draws nothing for a drag,
  // while the vehicles (which are not tiles) keep moving. A zoom brings it back, which is what a pinch did. So once the call has unwound,
  // a layer that still has no zoom is given its zoom the way "viewreset" would.
  function healZoom() {
    [layer, layer17].forEach(function (l) {
      if (!l || !l._map || (l._tileZoom !== undefined && l._tileZoom !== null) || typeof l._resetView !== "function") return;
      if (l === layer17 && Math.round(map.getZoom()) < 17) return; // zoomed out it has no zoom by design: nothing was lost
      try { l._resetView({}); watch.zoomHealed++; watch.zoomHealedAt = nowMs(); }
      catch (e) { watch.errors++; watch.lastError = String(e && e.message || e).slice(0, 140); }
    });
  }
  if (real && map.on) map.on("viewprereset", function () { setTimeout(healZoom, 0); });
  if (real && map.on) map.on("moveend", function () {
    if (hiddenNow()) return;
    clearT(settleTimer);
    settleTimer = setTimeout(function () { settleTimer = 0; scan("moved"); }, SETTLE + 500);
  });
  if (window.addEventListener) {
    window.addEventListener("pageshow", function () { watch.pageshows++; if (!hiddenNow()) onVisible("pageshow"); });
    window.addEventListener("pagehide", function () { watch.pagehides++; watch.pagehideAt = nowMs(); });
  }
  // The text for the debug copy (tap the version strip): what the tiles are like right now, and what the net has seen and done.
  watch.report = function () {
    var t = nowMs(), lines = [], c = null;
    var at = function (when) { return when ? new Date(when).toISOString() + " (" + Math.round((t - when) / 1000) + " s ago)" : "never"; };
    try { c = census(); } catch (e) { lines.push("tiles: the check itself failed (" + String(e && e.message || e).slice(0, 100) + ")"); }
    if (c) {
      lines.push("tiles now: expected " + c.expected + ", present " + c.present + ", loaded " + c.loaded + ", broken " + c.broken + ", still loading " + c.loading + " (" + c.hung + " past the fair time), transparent " + c.transparent + ", missing " + c.missing + (c.stale || c.detached ? ", wrong look " + c.stale + ", detached " + c.detached : "") + "; " + c.blank + " in view have no tile by design");
      lines.push("tile layer: zoom " + c.tileZoom + " (the view wants " + c.wantZoom + ", map zoom " + c.mapZoom.toFixed(2) + "), map " + c.mapW + "x" + c.mapH + " (box " + c.boxW + "x" + c.boxH + "), state " + (c.state.length ? c.state.join(" + ") : "ok") + ", look " + shown + (look() !== shown ? " (the phone says " + look() + ")" : ""));
    }
    if (c) lines.push("tile layer internals: _tileZoom " + c.tileZoom + ", map zoom animation " + (c.anim ? "STUCK ON (" + (animSince ? Math.round((t - animSince) / 1000) + " s" : "just seen") + ")" : "off") + ", tiles in the layer " + c.layerTiles + ", tile elements on the page " + c.tileEls + ", layer container " + (c.host ? "opacity " + c.host.opacity + ", visibility " + c.host.visibility + ", display " + c.host.display + ", size " + c.host.w + "x" + c.host.h : "not on the page"));
    lines.push("tile requests: " + watch.started + " started, " + watch.loaded + " loaded, " + watch.errored + " failed by Leaflet's count; resource timing holds " + ((performance.getEntriesByType && performance.getEntriesByType("resource") || []).length) + " entries (it only lists finished requests, and stops at 250 in all)");
    lines.push("colour scheme: " + watch.schemeChanges + " changes, last " + (watch.schemeAt ? "to " + watch.schemeTo + " at " + at(watch.schemeAt) + (watch.schemeHidden ? ", page hidden at the time" : ", page visible") : "never") + "; redrawn for it " + watch.lookRedraws + " times");
    lines.push("page: " + (hiddenNow() ? "hidden" : "visible") + "; last hidden " + at(watch.hiddenAt) + "; last visible " + at(watch.visibleAt) + "; hidden " + watch.hides + " times, pageshow " + watch.pageshows + ", pagehide " + watch.pagehides + (watch.pagehideAt ? ", last pagehide " + at(watch.pagehideAt) : ""));
    lines.push("tile safety net: " + watch.scans + " looks, " + watch.acts + " times it acted (replaced " + watch.replaced + ", showed " + watch.unfaded + ", rebuilt " + watch.rebuilds + ", measured " + watch.resized + ", ended stuck zoom " + watch.unstuck + ", asked " + watch.asked + ", gave up " + watch.gaveUp + ")" + (watch.errors ? ", " + watch.errors + " errors, last: " + watch.lastError : ""));
    lines.push("layer zoom lost in a map reset and given back: " + watch.zoomHealed + " times" + (watch.zoomHealedAt ? ", last " + at(watch.zoomHealedAt) : ""));
    lines.push("tile safety net, last look: " + (watch.lastScan ? at(watch.lastScan.at) + " (" + watch.lastScan.why + "): " + watch.lastScan.found : "none yet"));
    var errs = window.__rtdErrors || [];
    lines.push("uncaught errors: " + (errs.total || 0) + (errs.length ? "; last: " + errs.map(function (e) { return new Date(e.at).toISOString().slice(11, 19) + "Z " + e.kind + " " + e.message + (e.where ? " @ " + e.where : ""); }).join(" | ") : ""));
    if (watch.lastAct) lines.push("tile safety net, last action: " + at(watch.lastAct.at) + " (" + watch.lastAct.why + "): found " + watch.lastAct.found + "; did " + watch.lastAct.did.join("; "));
    return lines;
  };
  layer.addTo(map);
  if (real) schedule(EVERY);
  return layer;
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
