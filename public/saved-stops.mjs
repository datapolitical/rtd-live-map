// The stops somebody saved with the star on a stop's card. Kept on this phone only (localStorage), never sent anywhere.
// They are listed in the search's panel while nothing is typed, and nowhere else: the map itself shows nothing of them.
import { hubEscape } from "./display.mjs";
import { stopSubText } from "./stops.mjs";

export const SAVED_KEY = "rtd-map-saved-stops";

const readable = (s) => s && typeof s.id === "string" && s.id && typeof s.name === "string" && s.name;

function read(storage) {
  try {
    const file = JSON.parse(storage?.getItem(SAVED_KEY) || "null");
    return file?.v === 1 && Array.isArray(file.stops) ? file.stops.filter(readable).map(({ id, name, sub }) => ({ id, name, sub: typeof sub === "string" ? sub : "" })) : [];
  } catch {
    return []; // storage blocked, or something else's text under this name
  }
}

/** The saved stops, in the order they were saved, so a row is always where it was. Where storage is blocked they last until the page is closed. */
export function createSavedStops(storage) {
  let stops = read(storage);
  const write = () => {
    try {
      if (stops.length) storage.setItem(SAVED_KEY, JSON.stringify({ v: 1, stops }));
      else storage.removeItem(SAVED_KEY);
    } catch { /* storage blocked or full */ }
  };
  // By any of the place's stop numbers: RTD may add a gate to a station and change which one is first.
  const mine = (place) => stops.filter((s) => place.ids.includes(s.id));
  return {
    list: () => stops,
    /** Reads the list again, once another tab has changed it. */
    reload() { stops = read(storage); },
    has: (place) => mine(place).length > 0,
    /** Saves the place, or takes it out when it is saved; says whether it is saved now. */
    toggle(place) {
      const save = !mine(place).length;
      stops = stops.filter((s) => !place.ids.includes(s.id));
      if (save) stops = [...stops, { id: place.id, name: place.name, sub: stopSubText(place) }];
      write();
      return save;
    },
    remove(id) {
      stops = stops.filter((s) => s.id !== id);
      write();
    }
  };
}

const STAR = '<svg class="map-find-star" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.6 9.7l5.8-.8z"></path></svg>';

/**
 * The rows for the search's empty box; "" with none saved. `stops`: the stop file once it is in. A stop that is not in it
 * cannot be opened, so its row says so and a tap takes it out.
 */
export function savedStopsHtml(saved, stops = null) {
  if (!saved.length) return "";
  return `<ul class="map-find-list" aria-label="Saved stops">${saved.map(({ id, name, sub }) => {
    const gone = Boolean(stops) && !stops.byStop.has(id);
    return `<li><button type="button" class="map-find-row map-find-stop${gone ? " is-gone" : ""}" data-find="${gone ? "gone" : "stop"}" data-stop="${hubEscape(id)}">${STAR}<span class="map-find-stop-text"><span class="map-find-name">${hubEscape(name)}</span>${gone || sub ? `<span class="map-find-sub">${gone ? "Not in RTD's schedule now. Tap to remove" : hubEscape(sub)}</span>` : ""}</span></button></li>`;
  }).join("")}</ul>`;
}
