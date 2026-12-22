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
# The loose tiles live under a version taken from the tar itself (/tiles/img/<version>/<style>/z/x/y.webp), so a new
# set of tiles is a new address and no cache (edge, browser, service worker) can serve the old picture.
version="$(sha256sum "$tmp/tiles.tar" | cut -c1-10)"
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
echo "tiles: $(find "$dist/tiles" -type f | wc -l) files, $(du -sh "$dist/tiles" | cut -f1); whole deploy: $(find "$dist" -type f | wc -l) files"
