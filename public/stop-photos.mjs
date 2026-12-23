// "Show me the stop": a photo of the stop a bus is coming to, for someone who does not know which side of the street or
// which corner it is on. The photo is never shown by itself: the vehicle card gets one small button, and only a tap
// fetches the photo. Pure functions first (Node's tests run them); the dialog's code is below, and map.js wires it up.
//
// /stop-photos.json (made by scripts/make-stop-photos.py, loaded after the first vehicles, like near-stops.json):
//   { "v": 1, "base": "https://host/dir/", "ids": [stop ids], "names": [...], "dirs": ["west", ...] }
// The folder in base is the photos' version (v3/). KEEP THE PREVIOUS FOLDER ONLINE until the page that uses the new one has
// been out for at least a week: a tab that is already open keeps the old address and would show "Photo didn't load".
// The photo of stop 10007 is base + "10007.webp". dirs is "" when RTD names no direction.
import { arrivalFor, mayCarryBubble } from "./arrival.mjs";

/** The list as a Map keyed by stop id (a string), or null when the file is not the format above. */
export function decodePhotoList(file) {
  if (!file || file.v !== 1 || typeof file.base !== "string" || !/^https:\/\/[^/]+\/.*\/$/.test(file.base)) return null;
  const { ids, names, dirs } = file;
  if (!Array.isArray(ids) || !Array.isArray(names) || !Array.isArray(dirs) || names.length !== ids.length || dirs.length !== ids.length) return null;
  const byId = new Map();
  ids.forEach((id, i) => {
    if (Number.isInteger(id) && typeof names[i] === "string" && names[i]) byId.set(String(id), { name: names[i], dir: typeof dirs[i] === "string" ? dirs[i] : "" });
  });
  return { base: file.base, byId };
}

/** One stop's photo: { id, name, dir, url }, or null when there is none. */
export function photoFor(list, stopId) {
  const entry = list?.byId.get(String(stopId));
  return entry ? { id: String(stopId), name: entry.name, dir: entry.dir, url: `${list.base}${stopId}.webp` } : null;
}

/** The single line under the photo: the stop's name and which way vehicles there travel. */
export function captionFor(photo) {
  return photo.dir ? `${photo.name} · heading ${photo.dir}` : photo.name;
}

/**
 * The photo the button opens for `vehicle`, or null (then there is no button). It is the stop the minutes bubble uses:
 * `places` are the chosen places that carry bubbles (nearest first, empty while the person's position is unknown),
 * `message` the latest predictions. Every case with no bubble has no button.
 */
export function stopPhotoFor({ vehicle, places, message, now, list }) {
  if (!list || !places?.length || !mayCarryBubble(vehicle)) return null;
  const result = arrivalFor(vehicle.tripId, places, message, now);
  return result?.stopId ? photoFor(list, result.stopId) : null;
}

// --- The dialog ---------------------------------------------------------------------------------------------------
const FOCUSABLE = "button:not([hidden]):not([disabled]), a[href]";

/**
 * The photo over the map. `els`: { root, dialog, frame, img, caption, close, retry, failure }. Nothing is fetched until
 * open(): the image has no src before that. Closes by the X, a tap outside the dialog or Escape, and gives focus back.
 */
export function createStopPhotoUi(els, doc = document) {
  const { root, dialog, frame, img, caption, close, retry } = els;
  let opener = null;
  let photo = null;
  let tries = 0;

  const setState = (state) => { frame.dataset.state = state; };
  const load = () => {
    setState("loading");
    img.removeAttribute("hidden");
    img.src = tries === 0 ? photo.url : `${photo.url}?retry=${tries}`;
  };
  // The Try again button goes away once it is tapped; focus must not fall out of the dialog with it.
  const keepFocusInside = () => { if (!root.hidden && (!dialog.contains(doc.activeElement) || doc.activeElement === retry)) close.focus({ preventScroll: true }); };
  img.addEventListener("load", () => { setState("ready"); keepFocusInside(); });
  img.addEventListener("error", () => { if (photo) setState("failed"); });
  retry.addEventListener("click", () => { tries += 1; load(); keepFocusInside(); });

  function open(next, from) {
    photo = next;
    tries = 0;
    opener = from ?? null;
    img.alt = photo.name;
    caption.textContent = captionFor(photo);
    root.hidden = false;
    load();
    close.focus({ preventScroll: true });
  }

  function shut() {
    if (root.hidden) return;
    root.hidden = true;
    photo = null;
    img.removeAttribute("src"); // the loading stops, the image is let go
    setState("loading");
    const fallback = typeof els.fallbackFocus === "function" ? els.fallbackFocus() : els.fallbackFocus;
    const back = opener && opener.isConnected && !opener.closest("[hidden]") ? opener : fallback;
    opener = null;
    back?.focus({ preventScroll: true });
  }

  close.addEventListener("click", shut);
  root.addEventListener("click", (event) => { if (!dialog.contains(event.target)) shut(); });
  doc.addEventListener("keydown", (event) => {
    if (root.hidden) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); shut(); return; }
    if (event.key !== "Tab") return;
    const items = [...dialog.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === doc.activeElement);
    if (!items.length) { event.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1];
    if (!dialog.contains(doc.activeElement)) { event.preventDefault(); first.focus(); }
    else if (event.shiftKey && doc.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); first.focus(); }
  }, true);

  return { open, close: shut, isOpen: () => !root.hidden };
}
