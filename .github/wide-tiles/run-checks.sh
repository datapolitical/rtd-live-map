#!/bin/bash
# BRANCH ONLY (wide-tiles). Runs inside the CI job after the sites are built:
#   dist       today's site plus the wide tiles (tiles from the release, wide set overlaid)
#   dist-lite  the page only, no tiles (the spacing and the station bar do not need tiles)
# Serves them inside the runner, then: (1) reproduces the Civic Center reading, (2) runs the changed spacing check on
# dist, (3) shows the check still fails when it should, on copies of dist-lite with the page broken in two ways,
# (4) takes the screenshots. Every result is a line in checks.txt; the script exits 1 if any expectation failed.
mkdir -p out
: > checks.txt
status=0
say() { echo "$*" | tee -a checks.txt; }
expect() { # expect "<what>" <ok 0|1>
  if [ "$2" = 0 ]; then say "PASS  $1"; else say "FAIL  $1"; status=1; fi
}
serve() { node .github/wide-tiles/serve.mjs "$1" "$2" > "out/serve-$2.log" 2>&1 & for _ in $(seq 1 30); do curl -sf "http://127.0.0.1:$2/" > /dev/null && return 0; sleep 1; done; say "FAIL  server on $2 did not start"; status=1; }

serve dist 8080
serve dist-lite 8081

echo "::group::1. the Civic Center reading"
PREVIEW_URL=http://127.0.0.1:8081 node .github/wide-tiles/civic-repro.mjs 2>&1 | tee out/civic-repro.txt
expect "the station bar draws a station's half only while a vehicle is there (reproduced with scripted feeds)" "${PIPESTATUS[0]}"
cat out/civic-repro.txt >> checks.txt
echo "::endgroup::"

echo "::group::2. the spacing check on the site with the wide tiles, fixed data"
PREVIEW_URL=http://127.0.0.1:8080 SPACING_ONLY=1 node scripts/webkit-check.mjs out/spacing 2>&1 | tee out/spacing.txt
expect "spacing check passes at 375, 402 and 430 with fixed data" "${PIPESTATUS[0]}"
grep -c '^PASS spacing' out/spacing.txt | sed 's/^/spacing widths passed: /' | tee -a checks.txt
echo "::endgroup::"

echo "::group::3a. the check still fails when the Civic half is not drawn although the data has vehicles there"
rm -rf dist-mut-civic && cp -r dist-lite dist-mut-civic
f=$(ls dist-mut-civic/map.*.js | head -1)
sed -i 's/return count >= (hub.minVehicles || 1);/return hub.id !== "civic" \&\& count >= (hub.minVehicles || 1);/' "$f"
[ "$(grep -c 'hub.id !== "civic" && count' "$f")" = 1 ]; expect "civic mutation applied to $f" "$?"
serve dist-mut-civic 8082
PREVIEW_URL=http://127.0.0.1:8082 SPACING_ONLY=1 node scripts/webkit-check.mjs out/mut-civic 2>&1 | tee out/mut-civic.txt
rc=${PIPESTATUS[0]}
[ "$rc" = 1 ] && grep -q "missing: civic" out/mut-civic.txt; expect "civic half missing with data at Civic Center -> check exits 1 saying 'missing: civic'" "$?"
echo "::endgroup::"

echo "::group::3b. the check still fails when a gap is wrong"
rm -rf dist-mut-gap && cp -r dist-lite dist-mut-gap
g=$(ls dist-mut-gap/app.*.css | head -1)
sed -i 's/--edge-gap: 8px;/--edge-gap: 11px;/' "$g"
[ "$(grep -c -- '--edge-gap: 11px' "$g")" = 1 ]; expect "gap mutation applied to $g" "$?"
serve dist-mut-gap 8083
PREVIEW_URL=http://127.0.0.1:8083 SPACING_ONLY=1 node scripts/webkit-check.mjs out/mut-gap 2>&1 | tee out/mut-gap.txt
rc=${PIPESTATUS[0]}
[ "$rc" = 1 ] && grep -q "FAIL spacing at 402px" out/mut-gap.txt; expect "an 11px edge gap instead of 8px -> check exits 1 with gap failures" "$?"
echo "::endgroup::"

echo "::group::4. screenshots and tile coverage on screen"
PREVIEW_URL=http://127.0.0.1:8080 node .github/wide-tiles/shots.mjs out/shots 2>&1 | tee out/shots.txt
expect "no missing or failed tile on any screen (zoom 9 and 10, light and dark, 402, 430, 1920)" "${PIPESTATUS[0]}"
echo "::endgroup::"

echo "::group::5. the look of the dark wide tiles, with vehicles (gray land and the softer alternative)"
if [ -d dist-soft ]; then
  serve dist-soft 8084
  PREVIEW_URL=http://127.0.0.1:8080 node .github/wide-tiles/look.mjs out/look-gray light 2>&1 | tee out/look-gray.txt
  expect "pictures taken on the gray land (dark and light)" "${PIPESTATUS[0]}"
  PREVIEW_URL=http://127.0.0.1:8084 node .github/wide-tiles/look.mjs out/look-soft 2>&1 | tee out/look-soft.txt
  expect "pictures taken on the softer dark land" "${PIPESTATUS[0]}"
fi
echo "::endgroup::"

exit "$status"
