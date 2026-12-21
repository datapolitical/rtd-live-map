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
rm -rf "$tmp"
echo "tiles: $(find "$dist/tiles" -type f | wc -l) files, $(du -sh "$dist/tiles" | cut -f1); whole deploy: $(find "$dist" -type f | wc -l) files"
