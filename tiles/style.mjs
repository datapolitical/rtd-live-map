// MapLibre style for our own raster tiles. Two palettes, one layer list.
// Written for situational awareness: a street grid with a clear hierarchy, rail, water, parks, a few
// names, and nothing that competes with the route badges drawn on top.
// Stops are written in Leaflet zoom levels (a 256 px tile at zoom Z). MapLibre draws that same ground
// scale at zoom Z-1, so every stop goes through z().
const z = (n) => n - 1;
const ramp = (base, stops) => ["interpolate", ["exponential", base], ["zoom"], ...stops.flatMap(([zoom, v]) => [z(zoom), v])];

export const PALETTES = {
  // Light follows OpenStreetMap's standard style: motorway pink-red, trunk salmon, primary orange, secondary yellow,
  // tertiary and residential white with gray casings, each class with a darker casing.
  light: {
    land: "#f2efe9", urban: "#efece5", park: "#cdebb0", wild: "#dbe6c6", water: "#aad3df",
    building: "#e6dfd7", buildingLine: "#dcd3c9", hospital: "#f5eed9", school: "#f2eed2", commercial: "#f2e1df", industrial: "#ebdbe8", pedestrian: "#e9e7ee", path: "#f98072",
    road: {
      motorway: ["#e892a2", "#dc2a67"], trunk: ["#f9b29c", "#c84e2f"], primary: ["#fcd6a4", "#a06b00"], secondary: ["#f7fabf", "#707d05"],
      tertiary: ["#ffffff", "#8f8f8f"], residential: ["#ffffff", "#bbbbbb"], service: ["#ffffff", "#c4c4c4"]
    },
    rail: "#8a8a8a", railTie: "#f2efe9", lightRail: "#4d4d4d", lightRailTie: "#f2efe9",
    labelRoad: "#333333", labelHighway: "#3a2a12", halo: "#ffffff", haloSoft: "#f8f5ef",
    place: "#444444", neighbourhood: "#7d7d7d", poi: "#5a4a6e", waterLabel: "#4d80c7", parkLabel: "#2f7a3a", stationLabel: "#2145c4", station: "#6b6bc4",
    stop: "#555a63", stopLine: "#ffffff"
  },
  // The dark map as it was drawn before its settings were chosen: the 100% of the sliders on /dark-tuner and of the
  // options on /dark-options (tuner.mjs and variants.mjs take their percentages of this palette). Not drawn on the map.
  // Black land, mid-tone streets (never brighter than the labels) so the vehicle markers and their white text
  // are the brightest things on the screen. Hierarchy by width and lightness: local cool gray, collector lighter,
  // arterials warm gray and wider, highways muted amber and widest. Casings are the land colour. White-ish labels
  // with black halos read on the mid-tone streets. No buildings or paths until zoom 16, service roads only at 16.
  darkBaseline: {
    land: "#000000", urban: "#050505", park: "#0f2a17", wild: "#0b1d11", water: "#0d2238",
    building: "#101010", buildingLine: "#101010", buildingMin: 16, hospital: "#0a0a0a", school: "#0a0a0a", commercial: "#080808", industrial: "#070707", pedestrian: "#0a0a0a", path: "#2a2a2a", pathMin: 17,
    road: {
      motorway: ["#9a7230", "#000000"], trunk: ["#9a7230", "#000000"], primary: ["#7d7466", "#000000"], secondary: ["#7d7466", "#000000"],
      tertiary: ["#5f646d", "#000000"], residential: ["#4a4f57", "#000000"], service: ["#2e3136", "#000000"]
    },
    wscale: { motorway: 1.15, trunk: 1.1, primary: 1.05, secondary: 0.95, tertiary: 0.85, residential: 0.7, service: 0.7 },
    serviceMin: 16, casingExtra: 0.8,
    rail: "#3d3a45", railTie: "#000000", lightRail: "#7a5fb0", lightRailTie: "#000000", railScale: 0.65,
    labelRoad: "#ffffff", labelHighway: "#ffffff", halo: "#000000", haloSoft: "#000000", haloW: 1.1, haloBlur: 0, streetFontLocal: "Noto Sans Medium", labelBoost: 1.75,
    place: "#9a9a9a", neighbourhood: "#8a8a8a", poi: "#8a8a8a", waterLabel: "#5f8db8", parkLabel: "#5e8a68", stationLabel: "#7a5fb0", station: "#7a5fb0",
    stop: "#6b6b6b", stopLine: "#ffffff", stopScale: 0.8, dimStation: true, stopsUnderNames: true
  }
};

// The dark map that is drawn: the baseline with the settings chosen on /dark-tuner (CHOSEN in tuner.mjs: main streets 44%,
// side streets 76%, highways 50%, road colour 48%, parks and water 120%, rail 75%, bus stops 100%, street names 83%,
// street name size 87%, buildings and land 95%). These values are what settingsToPalette(CHOSEN) gives, written out here
// because tuner.mjs imports this file; test/tuner.test.mjs checks that the two are equal, layer by layer.
PALETTES.dark = {
  ...PALETTES.darkBaseline,
  park: "#12321c", wild: "#0d2314", water: "#102943",
  building: "#0f0f0f", buildingLine: "#0f0f0f", path: "#282828",
  road: {
    motorway: ["#443a2b", "#000000"], trunk: ["#443a2b", "#000000"], primary: ["#353330", "#000000"], secondary: ["#353330", "#000000"],
    tertiary: ["#2b2c2e", "#000000"], residential: ["#3a3c3f", "#000000"], service: ["#242527", "#000000"]
  },
  rail: "#2e2c34", lightRail: "#5c4784", station: "#5c4784",
  labelRoad: "#d4d4d4", labelHighway: "#d4d4d4", labelScale: 0.87
};

export function makeStyle(name, { tilesUrl, glyphsUrl, stopsUrl, palette, smoothLabels, forZoom17, textScale17 = 1.5 }) {
  // forZoom17: the style for the zoom 17 tiles (tiles-17.tar). Same map as zoom 16, no new kinds of detail: bus stops keep their
  // zoom 16 size and the dark map's paths (which start at 17) stay out. Everything else follows from the zoom 16 style.
  // smoothLabels: the renderer adds the layers roads_labels and water_labels (tiles/smooth-labels.mjs), the same lines with
  // small jogs ironed out, and the names are laid along those so no letter is twisted across a jog in the road.
  const roadsLabelLayer = smoothLabels ? "roads_labels" : "roads", waterLabelLayer = smoothLabels ? "water_labels" : "water";
  const c = palette || PALETTES[name];
  const notTunnel = ["!", ["has", "is_tunnel"]];
  const minZoomOk = ["<=", ["get", "min_zoom"], ["+", ["zoom"], 0.5]];
  const kd = ["coalesce", ["get", "kind_detail"], ""];
  const isLinkRoad = ["any", ["has", "is_link"], ["in", "_link", kd]];
  const notLink = ["!", isLinkRoad];
  const hasName = ["all", ["has", "name"], ["!", ["in", ["get", "name"], ["literal", ["Utah Junction", "The Mouse Trap"]]]]];
  const lightRailTypes = ["literal", ["light_rail", "tram", "subway", "monorail"]];
  const stopPlatform = ["all", ["==", ["get", "kind"], "platform"], hasName, ["!", ["in", "Platform", ["get", "name"]]], ["!", ["in", "Track", ["get", "name"]]]];
  const isLight = ["in", ["get", "kind_detail"], lightRailTypes];
  const rd = ["in", ["get", "kind"], ["literal", ["highway", "major_road", "medium_road", "minor_road", "other"]]];

  // Road classes by the data's kind_detail (the data files some tertiary roads under major_road, so kind is not used).
  // The names of the classes are the keys of palette.road.
  const CLASSES = {
    motorway: ["any", ["==", ["get", "kind"], "highway"], ["in", kd, ["literal", ["motorway", "motorway_link"]]]],
    trunk: ["in", kd, ["literal", ["trunk", "trunk_link"]]],
    primary: ["in", kd, ["literal", ["primary", "primary_link"]]],
    secondary: ["in", kd, ["literal", ["secondary", "secondary_link"]]],
    tertiary: ["in", kd, ["literal", ["tertiary", "tertiary_link"]]],
    residential: ["any", ["in", kd, ["literal", ["residential", "unclassified", "living_street", "road", "pedestrian"]]], ["all", ["==", ["get", "kind"], "minor_road"], ["!=", kd, "service"]]],
    service: ["==", kd, "service"]
  };
  // [Leaflet zoom, line width in px] at OpenStreetMap's proportions
  const W = {
    motorway: [[9, 0.8], [11, 1.8], [13, 3.6], [14, 5], [15, 7], [16, 10.5], [18, 24]],
    trunk: [[10, 0.6], [12, 1.6], [13, 3], [14, 4.2], [15, 6], [16, 9], [18, 21]],
    primary: [[10, 0.5], [12, 1.4], [13, 2.6], [14, 3.8], [15, 5.4], [16, 8], [18, 19]],
    secondary: [[11, 0.5], [12, 1.1], [13, 2.2], [14, 3.4], [15, 5], [16, 7.4], [18, 17]],
    tertiary: [[12, 0.5], [13, 1.6], [14, 2.8], [15, 4.4], [16, 6.6], [18, 15]],
    residential: [[13, 0.4], [14, 1.4], [15, 3.2], [16, 5], [18, 11]],
    service: [[14, 0.4], [15, 1.3], [16, 2.6], [18, 6]]
  };
  const MINZOOM = { motorway: 9, trunk: 10, primary: 10, secondary: 11, tertiary: 12, residential: 13, service: 14 };
  const ws = (c.wscale && c.wscale) || {};
  const widthOf = (key, scale = 1, extra = 0) => ramp(1.5, W[key].map(([zoom, w]) => [zoom, w * (ws[key] || 1) * scale + (w > 0.5 ? extra : 0)]));
  const line = (id, filter, color, width, minzoom, extra = {}) => ({
    id, type: "line", source: "pm", "source-layer": "roads", filter, minzoom: z(minzoom),
    layout: { "line-cap": "butt", "line-join": "round", ...(extra.layout || {}) },
    paint: { "line-color": color, "line-width": width, ...(extra.paint || {}) }
  });
  // Casings first for every class, then every fill, bottom class to top, as OpenStreetMap draws them.
  const order = ["service", "residential", "tertiary", "secondary", "primary", "trunk", "motorway"];
  const roadLayers = [];
  for (const k of order) {
    const base = ["all", rd, notTunnel, CLASSES[k]];
    roadLayers.push(line(`${k}-casing`, ["all", base, notLink], c.road[k][1], widthOf(k, 1, c.casingExtra ?? 1.3), Math.max(MINZOOM[k], 11, k === "service" ? c.serviceMin || 0 : 0)));
    roadLayers.push(line(`${k}-link-casing`, ["all", base, isLinkRoad], c.road[k][1], widthOf(k, 0.7, c.casingExtra ?? 1.2), k === "service" ? Math.max(14, c.serviceMin || 0) : 14));
    roadLayers.push(line(k, ["all", base, notLink], c.road[k][0], widthOf(k), k === "service" ? Math.max(MINZOOM[k], c.serviceMin || 0) : MINZOOM[k]));
    roadLayers.push(line(`${k}-link`, ["all", base, isLinkRoad], c.road[k][0], widthOf(k, 0.7), k === "service" ? Math.max(13, c.serviceMin || 0) : 13));
  }
  // The casings of every class under the fills of every class: split and reorder.
  const casings = roadLayers.filter((l) => l.id.endsWith("casing")), fills = roadLayers.filter((l) => !l.id.endsWith("casing"));
  const roads = [];
  for (const k of order) { roads.push(...casings.filter((l) => l.id.startsWith(`${k}-`))); roads.push(...fills.filter((l) => l.id === k || l.id === `${k}-link`)); }

  // Street names: every named street from z15, collectors from z14, arterials from z13; the same name repeats
  // every 250 px along a long street. Rank by the data's own importance so the big streets win a collision.
  const NAMED = {
    arterial: { filter: ["any", ["==", ["get", "kind"], "highway"], ["in", kd, ["literal", ["motorway", "trunk", "primary", "secondary"]]]], min: 13, size: 12.5, font: "Noto Sans Medium", spacing: 280 },
    collector: { filter: ["==", kd, "tertiary"], min: 14, size: 11.5, font: "Noto Sans Medium", spacing: 250 },
    local: { filter: ["in", kd, ["literal", ["residential", "unclassified", "living_street", "road", "pedestrian"]]], min: 15, size: 10.5, font: "Noto Sans Regular", spacing: 250 }
  };
  const streetNames = ["local", "collector", "arterial"].map((tier) => {
    const t = NAMED[tier];
    return {
      id: `street-names-${tier}`, type: "symbol", source: "pm", "source-layer": roadsLabelLayer, minzoom: z(t.min),
      filter: ["all", rd, notTunnel, notLink, hasName, t.filter],
      layout: {
        "symbol-placement": "line", "symbol-sort-key": ["get", "min_zoom"], "text-field": ["get", "name"],
        "text-font": [tier === "local" && c.streetFontLocal ? c.streetFontLocal : t.font], "text-size": (t.size + (c.labelBoost || 0)) * (c.labelScale || 1), "text-letter-spacing": 0.01,
        "text-padding": 1, "symbol-spacing": t.spacing, "text-max-angle": 30
      },
      paint: { "text-color": tier === "arterial" ? ["case", ["==", ["get", "kind"], "highway"], c.labelHighway, c.labelRoad] : c.labelRoad, "text-halo-color": c.halo, "text-halo-width": c.haloW || 1.5, ...(c.haloBlur ? { "text-halo-blur": c.haloBlur } : {}) }
    };
  });

  // Bus stops: small round dots from the GTFS feed at zoom 15 and 16 only. A circle layer takes no part in label
  // collision. The dark palette draws them under every name (stopsUnderNames), so a dot never covers a letter.
  const busStops = {
    id: "bus-stops", type: "circle", source: "stops", minzoom: z(15), filter: ["==", ["get", "kind"], "bus"],
    paint: {
      "circle-radius": ramp(1.5, [[15, 1.7 * (c.stopScale || 1)], [16, 2.8 * (c.stopScale || 1)], [18, (forZoom17 ? 2.8 : 4) * (c.stopScale || 1)]]), "circle-color": c.stop,
      "circle-stroke-color": c.stopLine, "circle-stroke-width": ramp(1.5, [[15, 0.5], [16, 0.9]])
    }
  };
  const layers = [
    { id: "background", type: "background", paint: { "background-color": c.land } },
    { id: "urban", type: "fill", source: "pm", "source-layer": "landcover", filter: ["==", ["get", "kind"], "urban_area"], paint: { "fill-color": c.urban } },
    {
      id: "wild", type: "fill", source: "pm", "source-layer": "landcover",
      filter: ["in", ["get", "kind"], ["literal", ["forest", "scrub"]]], paint: { "fill-color": c.wild, "fill-opacity": 0.7 }
    },
    {
      id: "parks", type: "fill", source: "pm", "source-layer": "landuse",
      filter: ["in", ["get", "kind"], ["literal", ["park", "national_park", "protected_area", "nature_reserve", "forest", "golf_course", "wood", "grassland", "grass", "cemetery", "recreation_ground", "playground", "pitch", "garden", "village_green", "dog_park", "meadow", "common"]]],
      paint: { "fill-color": c.park, "fill-opacity": ramp(1.2, [[9, 0.4], [12, 1]]) }
    },
    {
      id: "natural", type: "fill", source: "pm", "source-layer": "natural", minzoom: z(11),
      filter: ["in", ["get", "kind"], ["literal", ["forest", "wood", "scrub", "grassland", "heath", "wetland"]]], paint: { "fill-color": c.park, "fill-opacity": 0.8 }
    },
    { id: "hospital", type: "fill", source: "pm", "source-layer": "landuse", minzoom: z(12), filter: ["in", ["get", "kind"], ["literal", ["hospital"]]], paint: { "fill-color": c.hospital } },
    { id: "school", type: "fill", source: "pm", "source-layer": "landuse", minzoom: z(12), filter: ["in", ["get", "kind"], ["literal", ["school", "university", "college", "kindergarten"]]], paint: { "fill-color": c.school } },
    { id: "commercial", type: "fill", source: "pm", "source-layer": "landuse", minzoom: z(13), filter: ["in", ["get", "kind"], ["literal", ["commercial", "retail"]]], paint: { "fill-color": c.commercial, "fill-opacity": 0.8 } },
    {
      id: "industrial", type: "fill", source: "pm", "source-layer": "landuse", minzoom: z(12),
      filter: ["in", ["get", "kind"], ["literal", ["industrial", "railway", "quarry", "brownfield", "landfill", "military", "aerodrome", "runway", "taxiway"]]], paint: { "fill-color": c.industrial }
    },
    { id: "pedestrian", type: "fill", source: "pm", "source-layer": "landuse", minzoom: z(14), filter: ["in", ["get", "kind"], ["literal", ["pedestrian", "platform"]]], paint: { "fill-color": c.pedestrian } },
    { id: "water", type: "fill", source: "pm", "source-layer": "water", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": c.water } },
    {
      id: "water-line", type: "line", source: "pm", "source-layer": "water", minzoom: z(10),
      filter: ["in", ["get", "kind"], ["literal", ["river", "stream", "canal", "ditch", "drain"]]],
      paint: { "line-color": c.water, "line-width": ramp(1.4, [[10, 0.6], [14, 1.8], [16, 3.2]]) }
    },
    // Buildings: faint, from z15.
    {
      id: "buildings", type: "fill", source: "pm", "source-layer": "buildings", minzoom: z(c.buildingMin || 15), filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": c.building, "fill-outline-color": c.buildingLine, "fill-opacity": 0.75 }
    },
    line("paths", ["all", ["==", ["get", "kind"], "path"], notTunnel, ["!=", kd, "pedestrian"]], c.path, ramp(1.5, [[15, 0.7], [16, 1.2], [18, 2.2]]), forZoom17 && (c.pathMin || 15) > 16 ? 25 : c.pathMin || 15, { paint: { "line-dasharray": [2, 1.6] } }),
    // Heavy rail: gray with light cross ties, under the roads.
    line("rail", ["all", ["==", ["get", "kind"], "rail"], ["!", isLight], ["!", ["has", "service"]]], c.rail, ramp(1.5, [[10, 0.5], [14, 1.4], [16, 2.2]].map(([a, b]) => [a, b * (c.railScale || 1)])), 10),
    line("rail-ties", ["all", ["==", ["get", "kind"], "rail"], ["!", isLight], ["!", ["has", "service"]]], c.railTie, ramp(1.5, [[14, 0.6], [16, 1.2]]), 14, { paint: { "line-dasharray": [2, 3] } }),
    ...roads,
    line("light-rail", ["all", ["==", ["get", "kind"], "rail"], isLight], c.lightRail, ramp(1.4, [[9, 0.8], [12, 1.4], [14, 2.2], [16, 3.4], [18, 6]].map(([a, b]) => [a, b * (c.railScale || 1)])), 9),
    line("light-rail-ties", ["all", ["==", ["get", "kind"], "rail"], isLight], c.lightRailTie, ramp(1.4, [[13, 0], [14, 0.7], [16, 1.2], [18, 2]]), 13, { paint: { "line-dasharray": [2, 3] } }),
    ...(stopsUrl && c.stopsUnderNames ? [busStops] : []),
    // Names. The layers placed later win collisions: area and place names first, then street names, then stations.
    {
      id: "places", type: "symbol", source: "pm", "source-layer": "places", maxzoom: z(14),
      filter: ["all", hasName, ["==", ["get", "kind"], "locality"], ["any", ["<", ["zoom"], z(13)], ["in", ["get", "kind_detail"], ["literal", ["city", "town", "village", "suburb"]]]]],
      layout: { "symbol-sort-key": ["get", "min_zoom"], "text-field": ["get", "name"], "text-font": ["Noto Sans Medium"], "text-size": 14, "text-max-width": 8 },
      paint: { "text-color": c.place, "text-halo-color": c.halo, "text-halo-width": 1.4 }
    },
    {
      id: "neighbourhoods", type: "symbol", source: "pm", "source-layer": "places", minzoom: z(14), maxzoom: z(17),
      filter: ["all", hasName, ["in", ["get", "kind"], ["literal", ["neighbourhood", "macrohood"]]]],
      layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Medium"], "text-size": 10.5, "text-transform": "uppercase", "text-letter-spacing": 0.08, "text-max-width": 7, "text-optional": true },
      paint: { "text-color": c.neighbourhood, "text-halo-color": c.haloSoft, "text-halo-width": 1.3 }
    },
    {
      id: "poi-nature", type: "symbol", source: "pm", "source-layer": "pois", minzoom: z(14),
      filter: ["all", hasName, minZoomOk, ["in", ["get", "kind"], ["literal", ["park", "nature_reserve", "golf_course", "water", "lake", "reservoir", "cemetery", "recreation_ground", "playground"]]]],
      layout: {
        "symbol-sort-key": ["get", "min_zoom"], "text-field": ["get", "name"],
        "text-font": ["case", ["==", ["get", "kind"], "water"], ["literal", ["Noto Sans Italic"]], ["literal", ["Noto Sans Regular"]]],
        "text-size": 10.5, "text-max-width": 7, "text-optional": true
      },
      paint: { "text-color": ["match", ["get", "kind"], ["water", "lake", "reservoir"], c.waterLabel, c.parkLabel], "text-halo-color": c.haloSoft, "text-halo-width": 1.3 }
    },
    {
      id: "poi-major", type: "symbol", source: "pm", "source-layer": "pois", minzoom: z(13),
      filter: ["all", hasName, minZoomOk, ["in", ["get", "kind"], ["literal", ["hospital", "university", "college", "stadium", "aerodrome", "airport", "zoo", "townhall", "courthouse", "museum", "library", "theatre"]]]],
      layout: { "symbol-sort-key": ["get", "min_zoom"], "text-field": ["get", "name"], "text-font": ["Noto Sans Medium"], "text-size": 10.5, "text-max-width": 7, "text-padding": 2, "text-optional": true },
      paint: { "text-color": c.poi, "text-halo-color": c.haloSoft, "text-halo-width": 1.3 }
    },
    {
      id: "parking", type: "symbol", source: "pm", "source-layer": "pois", minzoom: z(15),
      filter: ["all", ["==", ["get", "kind"], "parking"], minZoomOk],
      layout: { "text-field": "P", "text-font": ["Noto Sans Medium"], "text-size": 12, "text-optional": true, "text-padding": 10 },
      paint: { "text-color": c.stationLabel, "text-halo-color": c.haloSoft, "text-halo-width": 1.2, "text-opacity": 0.8 }
    },
    ...streetNames,
    {
      id: "road-refs", type: "symbol", source: "pm", "source-layer": roadsLabelLayer, minzoom: z(11),
      filter: ["all", ["in", ["get", "kind"], ["literal", ["highway", "major_road"]]], notTunnel, notLink, ["has", "ref"], ["!", ["has", "name"]]],
      layout: { "symbol-placement": "line", "symbol-sort-key": ["get", "min_zoom"], "text-field": ["get", "ref"], "text-font": ["Noto Sans Medium"], "text-size": 11.5, "text-padding": 4, "symbol-spacing": 300, "text-max-angle": 30 },
      paint: { "text-color": c.labelHighway, "text-halo-color": c.halo, "text-halo-width": 1.4 }
    },
    {
      id: "water-names", type: "symbol", source: "pm", "source-layer": waterLabelLayer, minzoom: z(14),
      filter: ["all", ["==", ["geometry-type"], "LineString"], hasName, ["in", ["get", "kind"], ["literal", ["river", "stream", "canal"]]]],
      layout: { "symbol-placement": "line", "text-field": ["get", "name"], "text-font": ["Noto Sans Italic"], "text-size": 11, "text-letter-spacing": 0.05, "symbol-spacing": 300, "text-padding": 1, "text-max-angle": 30 },
      paint: { "text-color": c.waterLabel, "text-halo-color": c.haloSoft, "text-halo-width": 1.3 }
    },
    // Stops: rail stations are squares (drawn by the renderer's styleimagemissing hook), no names. Placed last; the bus
    // stop dots come last too, except where the palette puts them under the names.
    {
      id: "station-squares", type: "symbol", source: "pm", "source-layer": "pois", minzoom: z(13),
      filter: ["any", stopPlatform, ["all", ["==", ["get", "kind"], "station"], hasName]],
      layout: { "icon-image": `square:${c.station}${c.dimStation ? ":dim" : ""}`, "icon-size": 1, "icon-allow-overlap": true, "icon-ignore-placement": true }
    },
    ...(stopsUrl && !c.stopsUnderNames ? [busStops] : [])
  ];

  // Zoom 17 draws all its text larger (textScale17): the size, the halo, and the pixel spacing and padding that go with it. Lines,
  // the bus stop dots, the station squares and the parking "P" keep their sizes. Zooms 10 to 16 do not pass through here.
  if (forZoom17 && textScale17 !== 1) {
    for (const l of layers) {
      if (l.type !== "symbol" || !l.layout || l.layout["text-size"] === undefined || l.id === "parking") continue;
      l.layout["text-size"] = typeof l.layout["text-size"] === "number" ? Math.round(l.layout["text-size"] * textScale17 * 100) / 100 : ["*", l.layout["text-size"], textScale17];
      for (const k of ["symbol-spacing", "text-padding"]) if (typeof l.layout[k] === "number") l.layout[k] = Math.round(l.layout[k] * textScale17 * 100) / 100;
      if (l.paint && typeof l.paint["text-halo-width"] === "number") l.paint["text-halo-width"] = Math.round(l.paint["text-halo-width"] * textScale17 * 100) / 100;
    }
  }

  return {
    version: 8,
    name: `rtd-${name}`,
    glyphs: glyphsUrl,
    sources: { pm: { type: "vector", tiles: [tilesUrl], minzoom: 0, maxzoom: 15 }, ...(stopsUrl ? { stops: { type: "geojson", data: stopsUrl } } : {}) },
    layers
  };
}

export const LAND = { dark: PALETTES.dark.land, light: PALETTES.light.land };
