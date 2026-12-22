// Colour helpers shared by the dark-map options (variants.mjs), the tuner page (tuner.mjs) and the browser. No imports.
const hex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
const rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const out = (r, g, b) => `#${hex(r)}${hex(g)}${hex(b)}`;
/** Brightness: every channel times k. */
export const bright = (c, k) => { const [r, g, b] = rgb(c); return out(r * k, g * k, b * k); };
/** Saturation: each channel moved toward the colour's gray by (1 - s). */
export const sat = (c, s) => { const [r, g, b] = rgb(c); const y = 0.299 * r + 0.587 * g + 0.114 * b; return out(y + s * (r - y), y + s * (g - y), y + s * (b - y)); };
