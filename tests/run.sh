#!/usr/bin/env bash
# Pocket Ledger test harness — see tests/README.md.
# Usage: tests/run.sh            # unit checks + browser regression tests
#        tests/run.sh bench      # also run the performance benchmark (~5 min)
set -euo pipefail
T="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(dirname "$T")"; PORT="${PORT:-8765}"

# 1. Local copies of the CDN libs (the browser tests serve these instead of the CDN).
if [ ! -f "$T/.deps/node_modules/dexie/dist/dexie.js" ]; then
  mkdir -p "$T/.deps" && (cd "$T/.deps" && echo "{\"name\":\"pl-test-deps\",\"private\":true}" > package.json && npm install --silent dexie@3.2.4 chart.js@4.4.0)
fi
# 2. Playwright: reuse a global install (cloud sessions have one preinstalled).
# (ES modules ignore NODE_PATH, so link it into tests/node_modules.)
if [ ! -e "$T/node_modules/playwright" ]; then
  G="$(npm root -g)"; mkdir -p "$T/node_modules"
  ln -sfn "$G/playwright" "$T/node_modules/playwright"; ln -sfn "$G/playwright-core" "$T/node_modules/playwright-core"
fi

echo "== syntax"; for f in "$ROOT"/js/*.js "$ROOT"/sw.js; do node --check "$f"; done; echo ok
echo "== known-money-unit"; node "$T/known-money-unit.mjs" "$ROOT/js/bankimport.js"
echo "== bg-series-unit";   node "$T/bg-series-unit.mjs" "$ROOT/js/app.js"

python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$ROOT" >/dev/null 2>&1 & SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT; sleep 1
BASE="http://127.0.0.1:$PORT"
TESTS=(nw-test ignore-test moved-test taxexp-test entry-test deals-test autosync-test); [ "${1:-}" = bench ] && TESTS+=(bench)
for t in "${TESTS[@]}"; do
  echo "== $t"; node "$T/$t.mjs" "$BASE" "$T/stubs" "$T/.deps" "${2:-run}"
done
