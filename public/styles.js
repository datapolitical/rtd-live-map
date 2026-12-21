// Demo: one base map per page load, picked with ?style=ID. Each page loads only the
// libraries its style needs, so the first-paint time is a cold-open time for that style.
// Vehicles are a fixed set of sample badges drawn with the live map's own marker markup and CSS.
(function () {
  var DEMO = "/vendor/demo/";
  // Protomaps tiles cut from the 2026-12-19 daily build with `pmtiles extract`: the metro area to zoom 12
  // and central Denver to zoom 15, written out as plain z/x/y files (449 tiles).
  var TILES = location.origin + "/data/tiles/{z}/{x}/{y}.mvt";
  var OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
  var PM_ATTR = '<a href="https://protomaps.com">Protomaps</a> &copy; <a href="https://openstreetmap.org">OpenStreetMap</a>';
  var OFM_ATTR = '<a href="https://openfreemap.org">OpenFreeMap</a> &copy; <a href="https://openmaptiles.org/">OpenMapTiles</a> data from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
  var GLYPHS = "https://protomaps.github.io/basemaps-assets/fonts/{fontstack}/{range}.pbf";

  var STYLES = [
    { id: "osm", label: "OSM raster (today)", dark: false, kind: "raster", note: "OpenStreetMap raster tiles, as the live map draws them now" },
    { id: "ofm-positron", label: "OpenFreeMap light", dark: false, kind: "gl-url", url: "https://tiles.openfreemap.org/styles/positron", attr: OFM_ATTR, note: "OpenFreeMap positron, vector, drawn by MapLibre GL" },
    { id: "ofm-dark", label: "OpenFreeMap dark", dark: true, kind: "gl-url", url: "https://tiles.openfreemap.org/styles/dark", attr: OFM_ATTR, note: "OpenFreeMap dark, vector, drawn by MapLibre GL" },
    { id: "ofm-fiord", label: "OpenFreeMap fiord", dark: true, kind: "gl-url", url: "https://tiles.openfreemap.org/styles/fiord", attr: OFM_ATTR, note: "OpenFreeMap fiord (blue-grey dark), MapLibre GL" },
    { id: "pm-light-leaflet", label: "Protomaps light (small)", dark: false, kind: "pm-leaflet", flavor: "light", note: "Protomaps light, own tile files, drawn by protomaps-leaflet" },
    { id: "pm-dark-leaflet", label: "Protomaps dark (small)", dark: true, kind: "pm-leaflet", flavor: "dark", note: "Protomaps dark, own tile files, drawn by protomaps-leaflet" },
    { id: "pm-dark-gl", label: "Protomaps dark (GL)", dark: true, kind: "pm-gl", flavor: "dark", note: "Protomaps dark, own tile files, drawn by MapLibre GL" }
  ];

  // Our own raster tiles, drawn in CI from OpenStreetMap data (Protomaps daily build). One entry per variant:
  // style (dark/light) x pixel density (1x = 256 px files, 2x = 512 px files over the same ground) x format.
  var OWN_ATTR = "&copy; OpenStreetMap contributors";
  var OWN_FORMATS = [
    { dir: "webp-q80", ext: "webp", label: "WebP q80" },
    { dir: "webp-ll", ext: "webp", label: "WebP lossless" },
    { dir: "png", ext: "png", label: "PNG" }
  ];
  ["dark", "light"].forEach(function (look) {
    ["1x", "2x"].forEach(function (res) {
      OWN_FORMATS.forEach(function (f) {
        STYLES.push({
          id: "own-" + look + "-" + res + "-" + f.dir, label: "Own " + look + " " + res + " " + f.label, dark: look === "dark", kind: "own",
          url: "/tiles/own/" + look + "/" + res + "/" + f.dir + "/{z}/{x}/{y}." + f.ext,
          note: "Our own " + look + " raster tiles, " + res + " " + f.label + ", drawn from OpenStreetMap data"
        });
      });
    });
  });

  var params = new URLSearchParams(location.search);
  var chosen = STYLES.find(function (s) { return s.id === params.get("style"); }) || STYLES[0];
  var center = [39.7527, -104.9996]; // Union Station
  var zoom = 15;
  if (params.get("ll")) {
    var ll = params.get("ll").split(",").map(Number);
    if (ll.length === 2 && ll.every(isFinite)) center = ll;
  }
  if (isFinite(Number(params.get("z"))) && params.get("z")) zoom = Number(params.get("z"));

  var perf = { style: chosen.id, kind: chosen.kind, libsMs: null, firstTilesMs: null, libs: [] };
  window.__stylePerf = perf;

  var switcher = document.getElementById("styles-switcher");
  var note = document.getElementById("styles-note");
  STYLES.forEach(function (s) {
    var a = document.createElement("a");
    a.textContent = s.label;
    a.dataset.style = s.id;
    var q = new URLSearchParams(location.search);
    q.set("style", s.id);
    a.href = "?" + q.toString();
    if (s.id === chosen.id) { a.setAttribute("aria-current", "true"); }
    a.addEventListener("click", function () {
      var u = new URLSearchParams();
      u.set("style", s.id);
      var c = map.getCenter();
      u.set("ll", c.lat.toFixed(5) + "," + c.lng.toFixed(5));
      u.set("z", String(map.getZoom()));
      a.href = "?" + u.toString();
    });
    switcher.appendChild(a);
  });
  note.textContent = chosen.note;

  var mapEl = document.getElementById("map");
  mapEl.style.background = chosen.kind === "own" ? (chosen.dark ? "#0d0e0f" : "#e9e8e5") : (chosen.dark ? "#0c0c0c" : "#eceae4");
  var map = L.map("map", { minZoom: 9, maxZoom: 18, zoomControl: true }).setView(center, zoom);
  window.__leafletMap = map;
  map.attributionControl.setPrefix(false);

  function done(label) {
    if (perf.firstTilesMs == null) {
      perf.firstTilesMs = Math.round(performance.now());
      note.textContent = chosen.note + " (first tiles " + perf.firstTilesMs + " ms)";
    }
  }
  function loadScript(name) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = DEMO + name;
      s.onload = resolve;
      s.onerror = function () { reject(new Error("failed to load " + name)); };
      document.head.appendChild(s);
      perf.libs.push(name);
    });
  }
  function loadCss(name) {
    var l = document.createElement("link");
    l.rel = "stylesheet";
    l.href = DEMO + name;
    document.head.appendChild(l);
    perf.libs.push(name);
  }
  function seq(names) {
    return names.reduce(function (p, n) { return p.then(function () { return loadScript(n); }); }, Promise.resolve());
  }
  function libsReady() { perf.libsMs = Math.round(performance.now()); }

  // Every vector option waits for MapLibre to finish drawing (idle) before it counts as painted.
  function addGl(styleOrUrl, attr) {
    var gl = L.maplibreGL({ style: styleOrUrl, attribution: attr });
    gl.addTo(map);
    map.attributionControl.addAttribution(attr);
    var m = gl.getMaplibreMap();
    m.once("idle", function () { done(); });
    m.on("error", function (e) { perf.error = String((e && e.error && e.error.message) || e); });
  }

  function protomapsStyle(flavorName) {
    return {
      version: 8,
      glyphs: GLYPHS,
      sprite: "https://protomaps.github.io/basemaps-assets/sprites/v4/" + flavorName,
      sources: { protomaps: { type: "vector", tiles: [TILES], minzoom: 0, maxzoom: 15, attribution: PM_ATTR } },
      layers: basemaps.layers("protomaps", basemaps.namedFlavor(flavorName), { lang: "en" })
    };
  }

  var start;
  if (chosen.kind === "raster") {
    start = Promise.resolve().then(function () {
      libsReady();
      var t = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: OSM_ATTR, maxZoom: 19 });
      t.once("load", done);
      t.addTo(map);
    });
  } else if (chosen.kind === "own") {
    start = Promise.resolve().then(function () {
      libsReady();
      var t = L.tileLayer(chosen.url, {
        attribution: OWN_ATTR, tileSize: 256, minNativeZoom: 10, maxNativeZoom: 16, maxZoom: 18,
        errorTileUrl: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
      });
      t.once("load", done);
      t.addTo(map);
    });
  } else if (chosen.kind === "pm-leaflet") {
    start = loadScript("protomaps-leaflet.js").then(function () {
      libsReady();
      var common = { flavor: chosen.flavor, lang: "en", attribution: PM_ATTR };
      var layer = protomapsL.leafletLayer(Object.assign({ url: TILES, maxDataZoom: 15 }, common));
      layer.once("load", done);
      layer.addTo(map);
    });
  } else if (chosen.kind === "gl-url") {
    loadCss("maplibre-gl.css");
    start = seq(["maplibre-gl-csp.js", "leaflet-maplibre-gl.js"]).then(function () {
      maplibregl.setWorkerUrl(location.origin + "/vendor/demo/maplibre-gl-csp-worker.js");
      libsReady();
      addGl(chosen.url, chosen.attr);
    });
  } else {
    loadCss("maplibre-gl.css");
    start = seq(["maplibre-gl-csp.js", "leaflet-maplibre-gl.js", "basemaps.js"]).then(function () {
      maplibregl.setWorkerUrl(location.origin + "/vendor/demo/maplibre-gl-csp-worker.js");
      libsReady();
      addGl(protomapsStyle(chosen.flavor), PM_ATTR);
    });
  }
  start.catch(function (e) { perf.error = String(e.message || e); note.textContent = "Error: " + perf.error; });

  // Sample vehicles: the live marker markup (see markerIcon in map.js) at fixed spots around Union Station.
  var SAMPLES = [
    ["A", 39.7536, -105.0004, "e1bc86", "0b0a09", "east"],
    ["16", 39.7499, -104.9953, "e1bc86", "0b0a09", "west"],
    ["20", 39.7561, -104.9958, "e1bc86", "0b0a09", "north"],
    ["0", 39.7478, -105.0001, "e1bc86", "0b0a09", "south"],
    ["15", 39.7527, -104.9929, "e1bc86", "0b0a09", "east"],
    ["W", 39.7550, -105.0032, "e1bc86", "0b0a09", "west"],
    ["N", 39.7516, -104.9976, "e1bc86", "0b0a09", "north"],
    ["44", 39.7585, -105.0010, "e1bc86", "0b0a09", "south"],
    ["L", 39.7458, -104.9988, "e1bc86", "0b0a09", "east"],
    ["6", 39.7600, -104.9990, "e1bc86", "0b0a09", null]
  ];
  SAMPLES.forEach(function (v) {
    var html = '<div class="vehicle-marker-wrap' + (v[5] ? " vehicle-direction-" + v[5] : "") + '" style="--vehicle-color:#' + v[3] + '">' +
      '<div class="vehicle-badge-shell">' + (v[5] ? '<span class="vehicle-direction-bulge" aria-hidden="true"></span>' : "") +
      '<div class="vehicle-badge" style="background:#' + v[3] + ";color:#" + v[4] + '">' + v[0] + "</div></div></div>";
    L.marker([v[1], v[2]], {
      keyboard: false,
      icon: L.divIcon({ className: "", html: html, iconSize: [90, 90], iconAnchor: [45, 45] })
    }).addTo(map);
  });
})();
