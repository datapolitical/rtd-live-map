// Ratings for the dark map options page (/dark-options): 1 to 10 per variant, kept in localStorage.
// Everything here is plain functions on plain data, so node can test it; the page (dark-options.js) does the drawing.

export const KEY = "rtd-dark-options-ratings-v1";
export const MIN = 1;
export const MAX = 10;

const validScore = (n) => Number.isInteger(n) && n >= MIN && n <= MAX;

/** Saved ratings as { id: score }, only ids in `ids` with a whole score 1 to 10. Anything unreadable is an empty set. */
export function loadRatings(storage, ids) {
  try {
    const raw = storage && storage.getItem(KEY);
    if (!raw) return {};
    const data = JSON.parse(raw);
    const out = {};
    if (data && typeof data === "object") for (const id of ids) if (validScore(data[id])) out[id] = data[id];
    return out;
  } catch { return {}; }
}

/** Saves; false when the browser refuses (private mode, full, blocked). */
export function saveRatings(storage, ratings) {
  try { storage.setItem(KEY, JSON.stringify(ratings)); return true; } catch { return false; }
}

/** A new set of ratings after a tap on `score` for `id`: tapping the current score clears it, any other score replaces it. */
export function tap(ratings, id, score) {
  if (!validScore(score)) return { ...ratings };
  const next = { ...ratings };
  if (next[id] === score) delete next[id]; else next[id] = score;
  return next;
}

/**
 * The rated variants best first, as [{ id, score, rank, tie }]. Ties share a rank (1, 2, 2, 4) and are listed by letter.
 * `ids` is the list of every variant id, in the order the page shows them.
 */
export function ranking(ratings, ids) {
  const rated = ids.filter((id) => validScore(ratings[id])).map((id) => ({ id, score: ratings[id] }));
  rated.sort((a, b) => b.score - a.score || ids.indexOf(a.id) - ids.indexOf(b.id));
  return rated.map((r, i) => {
    const rank = rated.findIndex((o) => o.score === r.score) + 1;
    return { ...r, rank, tie: rated.filter((o) => o.score === r.score).length > 1 };
  });
}

export const rankLabel = (r) => (r.tie ? `T${r.rank}` : String(r.rank));

/** The plain text a person pastes into a chat: each letter, name and score, best first. `names` maps id to title. */
export function ratingsText(ratings, ids, names) {
  const ranked = ranking(ratings, ids);
  const head = `Dark map ratings, ${ranked.length} of ${ids.length} rated (10 is best)`;
  if (!ranked.length) return `${head}\nNothing rated yet.`;
  const lines = ranked.map((r) => `${rankLabel(r)}. ${r.id.toUpperCase()} - ${names[r.id]} - ${r.score}/10`);
  const unrated = ids.filter((id) => !validScore(ratings[id])).map((id) => id.toUpperCase());
  return [head, ...lines, ...(unrated.length ? [`Not rated: ${unrated.join(", ")}`] : [])].join("\n");
}
