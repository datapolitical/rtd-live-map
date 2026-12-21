// Base map options page. Pick an option from the menu; each pick draws the first screen twice on this device
// and puts a row in the table: cold (the browser's cache skipped) and warm (cache allowed), with the time until
// every tile of the screen is in, the kilobytes that came over the network and the number of tiles.
// Our own tiles are loaded by fetch here (not by <img>), so the cache mode can be chosen per run.
// Vehicles are a fixed set of sample badges drawn with the live map's own marker markup and CSS.
(function () {
  var OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
  var OWN_ATTR = OSM_ATTR + ', <a href="https://protomaps.com">Protomaps</a>';
  var GROUND = { light: "#e9e8e5", dark: "#0d0e0f" };
  var OPTIONS = [
    { id: "osm", label: "OSM (what the live map uses today)", kind: "osm", attr: OSM_ATTR, ground: GROUND.light },
    { id: "own-light", label: "Ours, light", kind: "own", look: "light", attr: OWN_ATTR, ground: GROUND.light },
    { id: "own-dark", label: "Ours, dark", kind: "own", look: "dark", attr: OWN_ATTR, ground: GROUND.dark }
  ];

  var params = new URLSearchParams(location.search);
  var center = [39.7527, -104.9996]; // Union Station
  var zoom = 15;
  if (params.get("ll")) { var ll = params.get("ll").split(",").map(Number); if (ll.length === 2 && ll.every(isFinite)) center = ll; }
  if (params.get("z") && isFinite(Number(params.get("z")))) zoom = Number(params.get("z"));

  // ---- coverage of our tiles (same file the live map uses) ----
  var rows = {};
  var coverage = (window.RTD_TILE_COVERAGE || { zooms: {} }).zooms;
  Object.keys(coverage).forEach(function (z) { var m = (rows[z] = {}); coverage[z].forEach(function (r) { m[r[0]] = r[1]; }); });
  function has(z, x, y) {
    var runs = rows[z] && rows[z][y];
    if (!runs) return false;
    for (var i = 0; i < runs.length; i++) if (x >= runs[i][0] && x <= runs[i][1]) return true;
    return false;
  }

  // ---- one run: what the current run has loaded ----
  var run = { mode: "default", bytes: 0, tiles: 0, since: 0 };
  var packedOk = !/\.pages\.dev$/.test(location.hostname);
  var pmState = {};
  // ?reader=legacy: the way zoom 16 was read before the index (PMTiles header, directory, then the tile), kept so the
  // test can measure the difference on the same archives.
  var legacy = params.get("reader") === "legacy";
  function Source(url) { this.url = url; }
  Source.prototype.getKey = function () { return this.url; };
  Source.prototype.getBytes = function (offset, length, signal) {
    var url = this.url;
    return fetch(url, { signal: signal, cache: run.mode, headers: { range: "bytes=" + offset + "-" + (offset + length - 1) } }).then(function (res) {
      if (res.status !== 206 && res.status !== 200) throw new Error("range " + res.status);
      return res.arrayBuffer().then(function (buf) {
        run.bytes += res.status === 206 ? buf.byteLength : length;
        return { data: res.status === 206 ? buf : buf.slice(offset, offset + length) };
      });
    });
  };
  function legacyReader(look) {
    return Promise.all([
      import("/vendor/pmtiles.mjs"),
      fetch("/tiles/manifest/" + look + ".json", { cache: run.mode }).then(function (r) { return r.json(); })
    ]).then(function (parts) {
      var lib = parts[0], archives = parts[1].archives, open = {};
      return function (x, y) {
        var a = archives.find(function (f) { var b = f.bounds; return !b || (x >= b[0] && x < b[2] && y >= b[1] && y < b[3]); });
        if (!a) return Promise.resolve(null);
        var pm = open[a.file] || (open[a.file] = new lib.PMTiles(new Source("/tiles/pm/" + look + "/" + a.file)));
        return pm.getZxy(16, x, y).then(function (t) { return t ? new Blob([t.data], { type: "image/webp" }) : null; });
      };
    });
  }
  function packedReader(look) {
    if (pmState[look]) return pmState[look];
    if (legacy) return (pmState[look] = legacyReader(look));
    pmState[look] = fetch("/tiles/manifest/" + look + ".json", { cache: run.mode }).then(function (r) { return r.json(); }).then(function (m) {
      return fetch("/tiles/pm/" + look + "/" + m.index, { cache: run.mode }).then(function (r) { return r.json(); });
    }).then(function (idx) {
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
          return fetch("/tiles/pm/" + look + "/" + w[0], { cache: run.mode, headers: { range: "bytes=" + w[1] + "-" + (w[1] + w[2] - 1) } }).then(function (res) {
            if (res.status !== 206 && res.status !== 200) throw new Error("range " + res.status);
            return res.arrayBuffer().then(function (buf) {
              run.bytes += res.status === 206 ? buf.byteLength : w[2];
              return new Blob([res.status === 206 ? buf : buf.slice(w[1], w[1] + w[2])], { type: "image/webp" });
            });
          });
        };
        // The same path the live map takes for a returning visitor: the offline helper keeps each tile under its own address.
        // A cold run (cache skipped) still goes through it, so the tile is kept for the warm run.
        if (!(navigator.serviceWorker && navigator.serviceWorker.controller)) return direct();
        return fetch("/tiles16/" + look + "/" + w[0] + "/" + w[1] + "/" + w[2] + (run.mode === "reload" ? "?nocache=1" : "")).then(function (res) {
          if (res.status !== 200 || res.headers.get("x-rtd-tile16") !== "1") return direct();
          return res.arrayBuffer().then(function (buf) { run.bytes += buf.byteLength; return new Blob([buf], { type: "image/webp" }); });
        }, direct);
      };
    });
    return pmState[look];
  }
  function getBlob(url) {
    return fetch(url, { cache: run.mode }).then(function (res) {
      if (!res.ok) return null;
      return res.blob().then(function (b) { run.bytes += b.size; return b; });
    });
  }
  function tileBlob(opt, c) {
    if (opt.kind === "osm") return getBlob("https://tile.openstreetmap.org/" + c.z + "/" + c.x + "/" + c.y + ".png");
    if (!has(c.z, c.x, c.y)) return Promise.resolve(null);
    if (c.z < 16) return getBlob("/tiles/img/" + opt.look + "/" + c.z + "/" + c.x + "/" + c.y + ".webp");
    return packedReader(opt.look).then(function (read) { return read(c.x, c.y); });
  }

  var map = L.map("map", { minZoom: 9, maxZoom: 18 }).setView(center, zoom);
  window.__leafletMap = map;
  map.attributionControl.setPrefix(false);

  var current = null; // { opt, layer }
  function makeLayer(opt) {
    var Layer = L.GridLayer.extend({
      createTile: function (c, done) {
        var el = document.createElement("img");
        el.alt = "";
        tileBlob(opt, c).then(function (blob) {
          if (!blob) return done(null, el);
          var url = URL.createObjectURL(blob);
          el.onload = el.onerror = function () { URL.revokeObjectURL(url); run.tiles++; done(null, el); };
          el.src = url;
        }).catch(function (e) { done(e, el); });
        return el;
      }
    });
    return new Layer({ attribution: opt.attr, tileSize: 256, minNativeZoom: opt.kind === "own" ? 10 : 0, maxNativeZoom: opt.kind === "own" ? (packedOk ? 16 : 15) : 19, maxZoom: 18 });
  }

  // One run: a new layer for the current view; resolves when its tiles are all in.
  function measure(opt, mode) {
    return new Promise(function (resolve) {
      if (current) map.removeLayer(current.layer);
      run = { mode: mode, bytes: 0, tiles: 0 };
      pmState = {}; // new archive readers for every run, so nothing is remembered in memory between them
      map.getContainer().style.background = opt.ground;
      var layer = makeLayer(opt);
      current = { opt: opt, layer: layer };
      var t0;
      var done = false;
      function finish() {
        if (done) return;
        done = true;
        var ms = Math.round(performance.now() - t0);
        // KB over the network: the bodies received when the cache was skipped; with the cache allowed, what the browser
        // reports as transferred (0 for a tile it already had).
        var sent = performance.getEntriesByType("resource").filter(function (e) {
          return e.startTime >= t0 && (e.name.indexOf("/tiles/") >= 0 || e.name.indexOf("tile.openstreetmap.org") >= 0);
        }).reduce(function (n, e) { return n + (e.transferSize || 0); }, 0);
        resolve({ ms: ms, kb: Math.round((mode === "reload" ? run.bytes : sent) / 1024), tiles: run.tiles });
      }
      layer.once("load", finish);
      // The live map reads the zoom 16 index when idle after its first paint, so it is in before the first zoom 16
      // screen: here it is fetched (same cache mode) before the clock starts.
      var ready = opt.kind === "own" && packedOk && !legacy && map.getZoom() >= 16 ? packedReader(opt.look).catch(function () {}) : Promise.resolve();
      ready.then(function () {
        t0 = performance.now();
        layer.addTo(map);
        setTimeout(finish, 30000);
      });
    });
  }

  // ---- menu and table ----
  var pick = document.getElementById("styles-pick");
  var hint = document.getElementById("styles-hint");
  var tbody = document.querySelector("#styles-table tbody");
  var results = (window.__stylesResults = {});
  OPTIONS.forEach(function (o) {
    var el = document.createElement("option");
    el.value = o.id; el.textContent = o.label;
    pick.appendChild(el);
    var tr = document.createElement("tr");
    tr.dataset.id = o.id;
    tr.innerHTML = "<td>" + o.label + "</td>" + new Array(7).join("<td>-</td>");
    tbody.appendChild(tr);
  });
  function fill(id, cold, warm) {
    var tr = tbody.querySelector('tr[data-id="' + id + '"]');
    var cells = tr.querySelectorAll("td");
    [cold, warm].forEach(function (r, k) {
      cells[1 + 3 * k].textContent = r.ms; cells[2 + 3 * k].textContent = r.kb; cells[3 + 3 * k].textContent = r.tiles;
    });
  }
  var busy = false;
  function choose(id) {
    var opt = OPTIONS.filter(function (o) { return o.id === id; })[0];
    if (!opt || busy) return;
    busy = true;
    pick.value = id;
    Array.prototype.forEach.call(tbody.children, function (tr) { tr.className = tr.dataset.id === id ? "current" : ""; });
    hint.textContent = "Measuring " + opt.label + " at zoom " + map.getZoom() + "...";
    var view = { zoom: map.getZoom(), center: map.getCenter() };
    measure(opt, "reload").then(function (cold) {
      return measure(opt, "default").then(function (warm) {
        results[id] = { cold: cold, warm: warm, zoom: view.zoom };
        fill(id, cold, warm);
        hint.textContent = opt.label + " at zoom " + view.zoom + ": first screen " + cold.ms + " ms cold, " + warm.ms + " ms warm. Zoom or pan, then Measure again; the table keeps the last run of each option.";
      });
    }).catch(function (e) { hint.textContent = "Error: " + (e && e.message || e); }).then(function () { busy = false; });
  }
  pick.addEventListener("change", function () { choose(pick.value); });
  document.getElementById("styles-again").addEventListener("click", function () { choose(pick.value); });
  // The returning visitor has the offline helper running the page: register it and let it take over before measuring
  // (the first load of a fresh browser has none, so only zoom 16 changes: it is the one the helper keeps for repeats).
  var workerReady = Promise.resolve();
  if ("serviceWorker" in navigator && params.get("sw") !== "0" && !legacy) {
    workerReady = navigator.serviceWorker.register("/sw.js").then(function () { return navigator.serviceWorker.ready; }).then(function (reg) {
      if (navigator.serviceWorker.controller) return;
      return new Promise(function (resolve) {
        navigator.serviceWorker.addEventListener("controllerchange", function () { resolve(); });
        reg.active.postMessage({ type: "skip-waiting" });
        setTimeout(resolve, 5000);
      });
    }).catch(function () {});
  }
  workerReady.then(function () { choose(params.get("style") && OPTIONS.some(function (o) { return o.id === params.get("style"); }) ? params.get("style") : OPTIONS[0].id); });

  // Sample vehicles: the live marker markup (see markerIcon in map.js) at fixed spots around Union Station.
  [["A", 39.7536, -105.0004, "east"], ["16", 39.7499, -104.9953, "west"], ["20", 39.7561, -104.9958, "north"], ["0", 39.7478, -105.0001, "south"],
   ["15", 39.7527, -104.9929, "east"], ["W", 39.7550, -105.0032, "west"], ["N", 39.7516, -104.9976, "north"], ["44", 39.7585, -105.0010, "south"],
   ["L", 39.7458, -104.9988, "east"], ["6", 39.7600, -104.9990, null]].forEach(function (v) {
    var html = '<div class="vehicle-marker-wrap' + (v[3] ? " vehicle-direction-" + v[3] : "") + '" style="--vehicle-color:#e1bc86">' +
      '<div class="vehicle-badge-shell">' + (v[3] ? '<span class="vehicle-direction-bulge" aria-hidden="true"></span>' : "") +
      '<div class="vehicle-badge" style="background:#e1bc86;color:#0b0a09">' + v[0] + "</div></div></div>";
    L.marker([v[1], v[2]], { keyboard: false, icon: L.divIcon({ className: "", html: html, iconSize: [90, 90], iconAnchor: [45, 45] }) }).addTo(map);
  });
})();
