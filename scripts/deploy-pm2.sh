#!/usr/bin/env bash
set -euo pipefail

# PM2 variant for hosts that run the service as `pm2 start ... --name watches`
# (including as root). Chrome refuses to start as root; the service auto-adds
# --no-sandbox when it detects uid 0. Prefer a non-root service user long term.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

git pull --ff-only
npm ci
npm run check
pm2 restart watches --update-env
pm2 describe watches | head -20
