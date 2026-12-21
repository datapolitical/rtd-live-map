// MapLibre style for our own raster tiles. Two palettes, one layer list.
// Written for situational awareness: a street grid with a clear hierarchy, rail, water, parks, a few
// names, and nothing that competes with the route badges drawn on top.
// Stops are written in Leaflet zoom levels (a 256 px tile at zoom Z). MapLibre draws that same ground
// scale at zoom Z-1, so every stop goes through z().
const z = (n) => n - 1;
const ramp = (base, stops) => ["interpolate", ["exponential", base], ["zoom"], ...stops.flatMap(([zoom, v]) => [z(zoom), v])];

const PALETTES = {
  dark: {
    land: "#0d0e0f", urban: "#111214", park: "#102016", wild: "#0f1511", water: "#0a1d2b",
    building: "#1a1c1f", commercial: "#171518", buildingLine: "#26292d", hospital: "#2a1518", school: "#25220f", industrial: "#16171a", pedestrian: "#17191b", path: "#4b5058",
    minor: "#2b2f35", medium: "#5d646c", major: "#b4bac2", highway: "#d9943a",
    casing: "#060607", minorCasing: "#08090a", majorCasing: "#08090a", highwayCasing: "#3b2610", bridgeCasing: "#060607",
    rail: "#3a4047", lightRail: "#8693a1", lightRailDash: "#0d0e0f",
    labelHighway: "#f0c58a", labelMajor: "#d2d7dd", labelMedium: "#7e858c", halo: "#0d0e0f",
    place: "#b4bac1", neighbourhood: "#767c83", poi: "#8f969d", waterLabel: "#4f7ea3", parkLabel: "#6f9b7c", stationLabel: "#9fb3c8"
  },
  light: {
    land: "#e9e8e5", urban: "#e2e1de", park: "#cde5c0", wild: "#dde3d8", water: "#aad3df",
    building: "#d6d1cb", commercial: "#ece0dc", buildingLine: "#c3bdb6", hospital: "#f0d4cf", school: "#f1ecc4", industrial: "#dcdad6", pedestrian: "#efeeec", path: "#b8b6b0",
    minor: "#f3f2ef", medium: "#fbfaf8", major: "#fff4cf", highway: "#f7b45a",
    casing: "#cbc9c4", minorCasing: "#dcdad5", majorCasing: "#a9a59b", highwayCasing: "#c98532", bridgeCasing: "#b9b7b1",
    rail: "#b3b6b8", lightRail: "#6e7a85", lightRailDash: "#f4f4f2",
    labelHighway: "#7a4a12", labelMajor: "#3a3f45", labelMedium: "#7b8086", halo: "#f1f0ed",
    place: "#4b5057", neighbourhood: "#8a8e94", poi: "#5d6269", waterLabel: "#4f87a8", parkLabel: "#3f7a4f", stationLabel: "#3f5e86"
  }
};

export function makeStyle(name, { tilesUrl, glyphsUrl }) {
  const c = PALETTES[name];
  const notTunnel = ["!", ["has", "is_tunnel"]];
  const road = (kind, extra = []) => ["all", ["==", ["get", "kind"], kind], notTunnel, ...extra];
  const minZoomOk = ["<=", ["get", "min_zoom"], ["+", ["zoom"], 0.5]];
  const notLink = ["!", ["has", "is_link"]];
  // Arterials: the data's major roads plus secondary roads (Colfax, Colorado Blvd). Tertiary stays the middle tier.
  const secondary = ["==", ["get", "kind_detail"], "secondary"];
  const arterial = ["any", ["==", ["get", "kind"], "major_road"], ["all", ["==", ["get", "kind"], "medium_road"], secondary]];
  const arterialRoad = (extra = []) => ["all", arterial, notTunnel, ...extra];
  const tertiaryRoad = (extra = []) => ["all", ["==", ["get", "kind"], "medium_road"], ["!", secondary], notTunnel, ...extra];
  // Two names Chris asked to drop, plus every unnamed feature.
  const hasName = ["all", ["has", "name"], ["!", ["in", ["get", "name"], ["literal", ["Utah Junction", "The Mouse Trap"]]]]];
  const isLink = ["has", "is_link"];
  const lightRailTypes = ["literal", ["light_rail", "tram", "subway", "monorail"]];
  const isLight = ["in", ["get", "kind_detail"], lightRailTypes];

  // [Leaflet zoom, line width in px]
  const W = {
    highway: [[9, 0.8], [11, 1.8], [13, 4.2], [15, 9], [16, 14], [18, 26]],
    major: [[10, 0.5], [12, 1.6], [13, 2.6], [14, 4.2], [15, 6.5], [16, 10], [18, 19]],
    medium: [[12, 0.5], [13, 0.9], [14, 2], [15, 3.4], [16, 5.6], [18, 11]],
    minor: [[13, 0.25], [14, 0.7], [15, 1.6], [16, 3.2], [18, 7.5]],
    other: [[15, 0.6], [16, 2.2], [18, 6]]
  };
  const widthOf = (key, scale = 1, extra = 0) => ramp(1.5, W[key].map(([zoom, w]) => [zoom, w * scale + (w > 0.5 ? extra : 0)]));
  const line = (id, filter, color, width, minzoom, extra = {}) => ({
    id, type: "line", source: "pm", "source-layer": "roads", filter, minzoom: z(minzoom),
    layout: { "line-cap": "butt", "line-join": "round", ...(extra.layout || {}) },
    paint: { "line-color": color, "line-width": width, ...(extra.paint || {}) }
  });

  const layers = [
    { id: "background", type: "background", paint: { "background-color": c.land } },
    {
      id: "urban", type: "fill", source: "pm", "source-layer": "landcover",
      filter: ["==", ["get", "kind"], "urban_area"], paint: { "fill-color": c.urban }
    },
    {
      id: "wild", type: "fill", source: "pm", "source-layer": "landcover",
      filter: ["in", ["get", "kind"], ["literal", ["forest", "scrub"]]],
      paint: { "fill-color": c.wild, "fill-opacity": 0.7 }
    },
    {
      id: "parks", type: "fill", source: "pm", "source-layer": "landuse",
      filter: ["in", ["get", "kind"], ["literal", ["park", "national_park", "protected_area", "nature_reserve", "forest", "golf_course", "wood", "grassland", "grass", "cemetery", "recreation_ground", "playground", "pitch", "garden", "village_green", "dog_park", "scrub", "meadow", "farmland"]]],
      paint: { "fill-color": c.park, "fill-opacity": ramp(1.2, [[9, 0.4], [12, 1]]) }
    },
    {
      id: "natural", type: "fill", source: "pm", "source-layer": "natural", minzoom: z(11),
      filter: ["in", ["get", "kind"], ["literal", ["forest", "wood", "scrub", "grassland", "heath", "wetland"]]],
      paint: { "fill-color": c.park, "fill-opacity": 0.8 }
    },
    {
      id: "hospital", type: "fill", source: "pm", "source-layer": "landuse", minzoom: z(12),
      filter: ["in", ["get", "kind"], ["literal", ["hospital"]]], paint: { "fill-color": c.hospital }
    },
    {
      id: "school", type: "fill", source: "pm", "source-layer": "landuse", minzoom: z(12),
      filter: ["in", ["get", "kind"], ["literal", ["school", "university", "college", "kindergarten"]]], paint: { "fill-color": c.school }
    },
    {
      id: "industrial", type: "fill", source: "pm", "source-layer": "landuse", minzoom: z(12),
      filter: ["in", ["get", "kind"], ["literal", ["industrial", "railway", "quarry", "brownfield", "landfill", "military", "aerodrome", "runway", "taxiway"]]], paint: { "fill-color": c.industrial }
    },
    {
      id: "commercial", type: "fill", source: "pm", "source-layer": "landuse", minzoom: z(13),
      filter: ["in", ["get", "kind"], ["literal", ["commercial", "retail"]]], paint: { "fill-color": c.commercial }
    },
    {
      id: "pedestrian", type: "fill", source: "pm", "source-layer": "landuse", minzoom: z(14),
      filter: ["in", ["get", "kind"], ["literal", ["pedestrian", "platform"]]], paint: { "fill-color": c.pedestrian }
    },
    { id: "water", type: "fill", source: "pm", "source-layer": "water", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": c.water } },
    {
      id: "water-line", type: "line", source: "pm", "source-layer": "water", minzoom: z(10),
      filter: ["in", ["get", "kind"], ["literal", ["river", "stream", "canal", "ditch", "drain"]]],
      paint: { "line-color": c.water, "line-width": ramp(1.4, [[10, 0.6], [14, 1.6], [16, 3]]) }
    },
    {
      id: "buildings", type: "fill", source: "pm", "source-layer": "buildings", minzoom: z(14),
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": c.building, "fill-outline-color": c.buildingLine, "fill-opacity": ramp(1, [[14, 0.5], [16, 1]]) }
    },
    line("paths", ["all", ["==", ["get", "kind"], "path"], notTunnel], c.path, ramp(1.5, [[15, 0.6], [16, 1.1], [18, 2]]), 15, { paint: { "line-dasharray": [3, 2], "line-opacity": 0.9 } }),
    // Heavy rail: thin and quiet. Light rail is drawn later, above the roads it runs beside.
    line("rail", ["all", ["==", ["get", "kind"], "rail"], ["!", isLight], ["!", ["has", "service"]]], c.rail, ramp(1.5, [[10, 0.4], [14, 1], [16, 1.8]]), 10),
    line("minor-casing", road("minor_road", [notLink, ["!=", ["get", "kind_detail"], "service"]]), c.minorCasing, widthOf("minor", 1, 1), 15, { paint: { "line-opacity": 0.7 } }),
    line("minor", road("minor_road", [notLink, ["!=", ["get", "kind_detail"], "service"]]), c.minor, widthOf("minor"), 13),
    line("other", ["all", ["==", ["get", "kind"], "other"], notTunnel, ["!=", ["get", "kind_detail"], "pier"]], c.minor, widthOf("other"), 16),
    line("medium-casing", tertiaryRoad([notLink]), c.casing, widthOf("medium", 1, 1.2), 14),
    line("medium", tertiaryRoad([notLink]), c.medium, widthOf("medium"), 12),
    line("major-casing", arterialRoad([notLink]), c.majorCasing, widthOf("major", 1, 1.6), 12),
    line("major", arterialRoad([notLink]), c.major, widthOf("major"), 10),
    line("highway-casing", road("highway", [notLink]), c.highwayCasing, widthOf("highway", 1, 1.8), 11),
    line("highway", road("highway", [notLink]), c.highway, widthOf("highway"), 9),
    line("link-casing", road("highway", [isLink]), c.highwayCasing, widthOf("major", 0.7, 1.2), 14),
    line("link", road("highway", [isLink]), c.highway, widthOf("major", 0.7), 12),
    line("light-rail", ["all", ["==", ["get", "kind"], "rail"], isLight], c.lightRail, ramp(1.4, [[9, 0.8], [12, 1.4], [14, 2.2], [16, 3.4], [18, 6]]), 9),
    line("light-rail-ties", ["all", ["==", ["get", "kind"], "rail"], isLight], c.lightRailDash, ramp(1.4, [[13, 0], [14, 0.8], [16, 1.4], [18, 2.4]]), 13, { paint: { "line-dasharray": [2, 3] } }),
    // Names. Junk the style drops on purpose: small places and minor points of interest at z13, and the two names below.
    {
      id: "road-names", type: "symbol", source: "pm", "source-layer": "roads", minzoom: z(12),
      filter: ["all", ["any", ["==", ["get", "kind"], "highway"], arterial], notTunnel, notLink, hasName, ["any", [">=", ["zoom"], z(13)], ["==", ["get", "kind"], "highway"]]],
      layout: {
        "symbol-placement": "line", "symbol-sort-key": ["get", "min_zoom"], "text-field": ["get", "name"],
        "text-font": ["Noto Sans Medium"], "text-size": ramp(1.2, [[12, 11.5], [13, 12], [14, 13], [16, 14]]),
        "text-letter-spacing": 0.02, "text-padding": 8, "symbol-spacing": 300, "text-max-angle": 30
      },
      paint: { "text-color": ["match", ["get", "kind"], "highway", c.labelHighway, c.labelMajor], "text-halo-color": c.halo, "text-halo-width": 1.8 }
    },
    {
      id: "road-refs", type: "symbol", source: "pm", "source-layer": "roads", minzoom: z(11),
      filter: ["all", ["in", ["get", "kind"], ["literal", ["highway", "major_road"]]], notTunnel, notLink, ["has", "ref"], ["!", ["has", "name"]]],
      layout: {
        "symbol-placement": "line", "symbol-sort-key": ["get", "min_zoom"], "text-field": ["get", "ref"],
        "text-font": ["Noto Sans Medium"], "text-size": ramp(1.2, [[11, 10], [14, 12], [16, 13]]),
        "text-padding": 6, "symbol-spacing": 400, "text-max-angle": 30
      },
      paint: { "text-color": c.labelHighway, "text-halo-color": c.halo, "text-halo-width": 2 }
    },
    {
      id: "road-names-medium", type: "symbol", source: "pm", "source-layer": "roads", minzoom: z(14),
      filter: ["all", ["==", ["get", "kind"], "medium_road"], ["!", secondary], notTunnel, notLink, hasName],
      layout: {
        "symbol-placement": "line", "symbol-sort-key": ["get", "min_zoom"], "text-field": ["get", "name"],
        "text-font": ["Noto Sans Medium"], "text-size": ramp(1.2, [[14, 11], [16, 13]]),
        "text-letter-spacing": 0.02, "text-padding": 8, "symbol-spacing": 300, "text-max-angle": 30
      },
      paint: { "text-color": c.labelMedium, "text-halo-color": c.halo, "text-halo-width": 1.8 }
    },
    {
      id: "road-names-minor", type: "symbol", source: "pm", "source-layer": "roads", minzoom: z(15),
      filter: ["all", ["==", ["get", "kind"], "minor_road"], notTunnel, notLink, hasName, ["!=", ["get", "kind_detail"], "service"]],
      layout: {
        "symbol-placement": "line", "symbol-sort-key": ["get", "min_zoom"], "text-field": ["get", "name"],
        "text-font": ["Noto Sans Regular"], "text-size": ramp(1.2, [[15, 10.5], [16, 12]]),
        "text-padding": 8, "symbol-spacing": 250, "text-max-angle": 30
      },
      paint: { "text-color": c.labelMedium, "text-halo-color": c.halo, "text-halo-width": 1.6 }
    },
    // The data's own min_zoom says how important a feature is; a label shows once the map reaches it.
    {
      id: "station-dots", type: "circle", source: "pm", "source-layer": "pois", minzoom: z(13),
      filter: ["in", ["get", "kind"], ["literal", ["station", "bus_station"]]],
      paint: { "circle-radius": ramp(1.3, [[13, 2.5], [16, 4.5]]), "circle-color": c.stationLabel, "circle-stroke-color": c.halo, "circle-stroke-width": 1 }
    },
    {
      id: "poi-nature", type: "symbol", source: "pm", "source-layer": "pois", minzoom: z(13),
      filter: ["all", hasName, minZoomOk, ["in", ["get", "kind"], ["literal", ["park", "nature_reserve", "golf_course", "water", "lake", "reservoir", "cemetery", "recreation_ground", "playground"]]]],
      layout: {
        "symbol-sort-key": ["get", "min_zoom"], "text-field": ["get", "name"],
        "text-font": ["case", ["==", ["get", "kind"], "water"], ["literal", ["Noto Sans Italic"]], ["literal", ["Noto Sans Regular"]]],
        "text-size": ramp(1.2, [[13, 10.5], [16, 12]]), "text-max-width": 7, "text-optional": true
      },
      paint: { "text-color": ["match", ["get", "kind"], ["water", "lake", "reservoir"], c.waterLabel, c.parkLabel], "text-halo-color": c.halo, "text-halo-width": 1.5 }
    },
    {
      id: "poi-major", type: "symbol", source: "pm", "source-layer": "pois", minzoom: z(13),
      filter: ["all", hasName, minZoomOk, ["in", ["get", "kind"], ["literal", ["hospital", "university", "college", "stadium", "aerodrome", "airport", "zoo", "attraction", "station", "bus_station", "library", "museum", "townhall", "courthouse", "theatre", "school"]]]],
      layout: {
        "symbol-sort-key": ["get", "min_zoom"], "text-field": ["get", "name"], "text-font": ["Noto Sans Medium"],
        "text-size": ramp(1.2, [[13, 10], [16, 12]]), "text-max-width": 7, "text-padding": 6, "text-optional": true,
        "text-offset": ["match", ["get", "kind"], ["station", "bus_station"], ["literal", [0, 0.9]], ["literal", [0, 0]]]
      },
      paint: { "text-color": ["match", ["get", "kind"], ["station", "bus_station"], c.stationLabel, c.poi], "text-halo-color": c.halo, "text-halo-width": 1.6 }
    },
    {
      id: "poi-minor", type: "symbol", source: "pm", "source-layer": "pois", minzoom: z(16),
      filter: ["all", hasName, ["in", ["get", "kind"], ["literal", ["post_office", "fire_station", "police", "place_of_worship", "pharmacy", "supermarket", "hotel"]]]],
      layout: {
        "symbol-sort-key": ["get", "min_zoom"], "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"],
        "text-size": 11, "text-max-width": 7, "text-padding": 8, "text-optional": true
      },
      paint: { "text-color": c.poi, "text-halo-color": c.halo, "text-halo-width": 1.5 }
    },
    {
      id: "parking", type: "symbol", source: "pm", "source-layer": "pois", minzoom: z(16),
      filter: ["==", ["get", "kind"], "parking"],
      layout: { "text-field": "P", "text-font": ["Noto Sans Medium"], "text-size": 12, "text-optional": true, "text-padding": 10 },
      paint: { "text-color": c.stationLabel, "text-halo-color": c.halo, "text-halo-width": 1.2 }
    },
    {
      id: "neighbourhoods", type: "symbol", source: "pm", "source-layer": "places", minzoom: z(14), maxzoom: z(17),
      filter: ["all", hasName, ["in", ["get", "kind"], ["literal", ["neighbourhood", "macrohood"]]]],
      layout: {
        "text-field": ["get", "name"], "text-font": ["Noto Sans Medium"], "text-size": ramp(1.2, [[14, 10.5], [16, 13]]),
        "text-transform": "uppercase", "text-letter-spacing": 0.08, "text-max-width": 7
      },
      paint: { "text-color": c.neighbourhood, "text-halo-color": c.halo, "text-halo-width": 1.5 }
    },
    {
      id: "places", type: "symbol", source: "pm", "source-layer": "places", maxzoom: z(14),
      filter: ["all", hasName, ["==", ["get", "kind"], "locality"], ["any", ["<", ["zoom"], z(13)], ["in", ["get", "kind_detail"], ["literal", ["city", "town", "village", "suburb"]]]]],
      layout: {
        "symbol-sort-key": ["get", "min_zoom"], "text-field": ["get", "name"], "text-font": ["Noto Sans Medium"],
        "text-size": ramp(1.2, [[10, 13], [12, 15], [13, 16]]), "text-max-width": 8
      },
      paint: { "text-color": c.place, "text-halo-color": c.halo, "text-halo-width": 1.8 }
    }
  ];

  return {
    version: 8,
    name: `rtd-${name}`,
    glyphs: glyphsUrl,
    sources: { pm: { type: "vector", tiles: [tilesUrl], minzoom: 0, maxzoom: 15 } },
    layers
  };
}

export const LAND = { dark: PALETTES.dark.land, light: PALETTES.light.land };
