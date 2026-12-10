#!/usr/bin/env sh
# update-lib.sh - copies bonneteer's browser build into lib/.
#
#   sh update-lib.sh [PATH_TO_BONNETEER]      (default: ../bonneteer)
#
# Build it there first: sh web/build.sh (needs Emscripten). lib/VERSION records the commit.
set -eu
cd "$(dirname "$0")"
B="${1:-../bonneteer}"
for f in bonneteer.mjs viewer.mjs viewer.wasm; do cp "$B/web/$f" lib/; done
cp "$B/LICENSE" lib/LICENSE.bonneteer
git -C "$B" log -1 --format='bonneteer %h (%cs)' > lib/VERSION
if [ -n "$(git -C "$B" status --porcelain -- src data mods viewer web)" ]; then echo "  (with uncommitted changes)" >> lib/VERSION; fi
cat lib/VERSION
