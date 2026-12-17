#!/usr/bin/env bash
#
# run-beta.sh — launch a BETA ConclaveHub isolated from a production instance.
#
# ConclaveHub's data dir (~/.conclavehub) and tmux socket (-L conclavehub) are process-wide
# and shared by every instance on the machine. The code now DEFAULTS to that
# production layout on port 3155 (safe for master / existing installs), so a beta
# build no longer isolates itself automatically — this wrapper opts it in:
#
#   CONCLAVEHUB_INSTANCE=beta  → data dir ~/.conclavehub-beta + tmux socket conclavehub-beta
#   CONCLAVEHUB_PORT=5000      → listen on 5000 instead of 3155
#
# Result: the beta runs side-by-side with prod and can never discover/attach to
# prod's live tmux sessions or clobber prod's state.json. Override either var to
# run additional named instances, e.g. CONCLAVEHUB_INSTANCE=foo CONCLAVEHUB_PORT=5050.
#
# Usage:  ./scripts/run-beta.sh [extra `conclavehub web` flags]
# Build first (the beta runs the compiled dist):  npm run build

set -euo pipefail

export CONCLAVEHUB_INSTANCE="${CONCLAVEHUB_INSTANCE:-beta}"
export CONCLAVEHUB_PORT="${CONCLAVEHUB_PORT:-5000}"

DIST="$(cd "$(dirname "$0")/.." && pwd)/dist/index.js"
if [ ! -f "$DIST" ]; then
  echo "dist not found at $DIST — run 'npm run build' first." >&2
  exit 1
fi

echo "Starting beta ConclaveHub: instance='$CONCLAVEHUB_INSTANCE' (~/.conclavehub-$CONCLAVEHUB_INSTANCE, -L conclavehub-$CONCLAVEHUB_INSTANCE) on port $CONCLAVEHUB_PORT"
exec node "$DIST" web "$@"
