#!/bin/sh
# Puts the pre-rendered map tiles into dist/tiles for deploy. They are drawn by the "tiles" workflow
# (manual and monthly) and kept as the asset tiles.tar of the release "tiles"; nothing is committed.
# Needs GH_TOKEN. Usage: scripts/fetch-tiles.sh [distDir]
set -eu
dist="${1:-dist}"
tmp="$(mktemp -d)"
gh release download tiles --pattern tiles.tar --dir "$tmp"
mkdir -p "$dist/tiles"
tar -xf "$tmp/tiles.tar" -C "$dist/tiles"
# The wider set of the lowest zooms (the tiles-wide workflow, tiles/make-wide.mjs), an optional release asset of its own:
# zoom 9 and zoom 10 tiles over the district and well past it, and wide.json naming them. Its zoom 10 tiles replace the
# district's own (they are redrawn from wider data, so there is no seam at the old edge). WIDE_TAR=<file> uses a local
# copy instead of the release (for a build before the asset is published). Nothing in tiles.tar itself changes.
wide=""
if [ -n "${WIDE_TAR:-}" ]; then cp "$WIDE_TAR" "$tmp/tiles-wide.tar" && wide=1
elif gh release download tiles --pattern tiles-wide.tar --dir "$tmp" 2>/dev/null; then wide=1; fi
if [ -n "$wide" ]; then tar -xf "$tmp/tiles-wide.tar" -C "$dist/tiles"; fi
# Zoom 17 (the tiles-17 workflow, tiles/make-list17.mjs), an optional release asset of its own: PMTiles archives of zoom 17 tiles
# the children of every zoom 16 tile, an index, and manifest/<style>-17.json. It adds files only (pm/<style>/z17-*, manifest/*-17.json);
# without it the map draws zoom 16 stretched past zoom 16. TILES17_TAR=<file> uses a local copy instead of the release.
t17=""
if [ -n "${TILES17_TAR:-}" ]; then cp "$TILES17_TAR" "$tmp/tiles-17.tar" && t17=1
elif gh release download tiles --pattern tiles-17.tar --dir "$tmp" 2>/dev/null; then t17=1; fi
if [ -n "$t17" ]; then tar -xf "$tmp/tiles-17.tar" -C "$dist/tiles"; fi
# The loose tiles live under a version taken from the tar itself (/tiles/img/<version>/<style>/z/x/y.webp), so a new
# set of tiles is a new address and no cache (edge, browser, service worker) can serve the old picture. With the wide
# set the version covers both tars; without it the version is exactly what it was.
if [ -n "$wide" ]; then version="$(cat "$tmp/tiles.tar" "$tmp/tiles-wide.tar" | sha256sum | cut -c1-10)"
else version="$(sha256sum "$tmp/tiles.tar" | cut -c1-10)"; fi
mkdir -p "$dist/tiles/img/$version"
for style in light dark; do [ -d "$dist/tiles/img/$style" ] && mv "$dist/tiles/img/$style" "$dist/tiles/img/$version/$style"; done
printf '%s' "$version" > "$dist/tiles/version.txt"
# Test tiles for the page /dark-options (the tile-variants workflow): /tiles/variants/<id>/<z>/<x>/<y>.webp. Optional.
if gh release download tiles --pattern variants.tar --dir "$tmp" 2>/dev/null; then
  mkdir -p "$dist/tiles/variants"
  tar -xf "$tmp/variants.tar" -C "$dist/tiles/variants"
fi
# The tuner page /dark-tuner (the tuner-data workflow): vector data, MapLibre and fonts under /tuner-data/. Optional.
if gh release download tiles --pattern tuner-data.tar --dir "$tmp" 2>/dev/null; then
  mkdir -p "$dist/tuner-data"
  tar -xf "$tmp/tuner-data.tar" -C "$dist/tuner-data"
fi
rm -rf "$tmp"
if [ -n "$wide" ]; then echo "wide set (zoom 9-11) overlaid"; fi
if [ -n "$t17" ]; then echo "zoom 17 overlaid"; fi
echo "tiles: $(find "$dist/tiles" -type f | wc -l) files, $(du -sh "$dist/tiles" | cut -f1); whole deploy: $(find "$dist" -type f | wc -l) files"
