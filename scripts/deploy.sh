#!/usr/bin/env bash
set -euo pipefail

# Deploy the watches service from a checkout on the target host. The remote
# dash-scripts action should run this from the repo root with a generous
# timeout:
#
#   actions:
#     deploy-watches:
#       description: Pull, test, and restart the watches service
#       command: bash scripts/deploy.sh
#       cwd: /srv/watches
#       timeoutMs: 300000
#
# Secrets live in .env on the host (gitignored); this script never writes them.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SERVICE="${WATCHES_SERVICE:-watches}"

git pull --ff-only
npm ci
npm run check

if command -v systemctl >/dev/null 2>&1; then
  sudo systemctl restart "$SERVICE"
  sudo systemctl --no-pager --lines=0 status "$SERVICE"
else
  echo "systemctl not found; restart the '$SERVICE' service yourself" >&2
fi
