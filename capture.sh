#!/usr/bin/env bash
# Capture desktop and mobile screenshots of the running preview.
# Inputs:  CAPTURE_URL (exact URL to open), CAPTURE_DIR (output dir outside the project).
# Outputs: final-desktop.png and final-mobile.png inside CAPTURE_DIR.
# Exit:    0 success, 75 temporary navigation/browser infrastructure failure, 1 script or rendering defect.
set -euo pipefail

CAPTURE_URL="${CAPTURE_URL:-}"
CAPTURE_DIR="${CAPTURE_DIR:-}"
if [[ -z "$CAPTURE_URL" || -z "$CAPTURE_DIR" ]]; then
  echo "capture.sh: CAPTURE_URL and CAPTURE_DIR must both be set" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
cd "$SCRIPT_DIR"

/usr/bin/time -p mkdir -p -- "$CAPTURE_DIR"
exec /usr/bin/time -p node "$SCRIPT_DIR/capture.mjs"
