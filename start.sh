#!/usr/bin/env bash
# Build and preview the game in the foreground.
# - installs locked dependencies when needed (stamped by package-lock hash)
# - rebuilds dist/ inside the project
# - writes worker deployment metadata
# - serves dist/ on PORT (default 3000)
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
cd "$PROJECT_ROOT"

WEB_DIR="${OPENCODE_WEB_DIR:-/home/runner/work/_temp/omgithub-web}"
BUILD_DIR="$PROJECT_ROOT/dist"
PORT="${PORT:-3000}"
export PORT
export OPENCODE_WEB_DIR="$WEB_DIR"

echo "[start] project=$PROJECT_ROOT dist=$BUILD_DIR port=$PORT"

# ---- Dependencies (only when node_modules is missing or the lockfile changed) ----
LOCK_HASH="$(/usr/bin/time -p sha256sum package-lock.json | awk '{print $1}')"
DEPS_STAMP="node_modules/.apex-deps-stamp"
INSTALLED_HASH=""
if [[ -f "$DEPS_STAMP" ]]; then
  INSTALLED_HASH="$(cat "$DEPS_STAMP" 2>/dev/null || true)"
fi
if [[ ! -d node_modules/esbuild || ! -d node_modules/three || ! -d node_modules/@fontsource || "$INSTALLED_HASH" != "$LOCK_HASH" ]]; then
  echo "[start] installing dependencies with npm ci"
  /usr/bin/time -p npm ci --no-audit --no-fund
  /usr/bin/time -p bash -c 'printf "%s" "$1" > "$2"' _ "$LOCK_HASH" "$DEPS_STAMP"
else
  echo "[start] dependencies already installed"
fi

# ---- Build static output inside the project ----
/usr/bin/time -p node build.mjs
if [[ ! -f "$BUILD_DIR/index.html" ]]; then
  echo "[start] build did not produce $BUILD_DIR/index.html" >&2
  exit 1
fi

# ---- Deployment metadata for the worker ----
/usr/bin/time -p mkdir -p "$WEB_DIR"
/usr/bin/time -p node -e '
const fs = require("node:fs");
const path = require("node:path");
const [project, directory, out] = process.argv.slice(1);
if (!fs.statSync(path.join(directory, "index.html")).isFile()) {
  console.error("Missing index.html in " + directory);
  process.exit(1);
}
fs.writeFileSync(out, JSON.stringify({ project, directory }));
console.log("[start] wrote " + out);
' "$PROJECT_ROOT" "$BUILD_DIR" "$WEB_DIR/deployment-output.json"
cat "$WEB_DIR/deployment-output.json"
echo

# ---- Serve the built site in the foreground ----
exec /usr/bin/time -p node server.mjs
