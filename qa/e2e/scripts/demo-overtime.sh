#!/usr/bin/env bash
# Adds 25 h and 15 h overtime situations for balajid to the demo database
# (gnomon_demo_e2e). Run again to put them back to the start.
# Option: DEMO_LOGIN=someone for another person from users.csv.
export E2E_PROFILE=demo
. "$(dirname "$0")/env.sh"
cd "$REPO_DIR/apps/api"
# shellcheck disable=SC2086
env $API_ENV E2E_PASSWORD="$E2E_PASSWORD" npx tsx "$E2E_DIR/seed/seed-demo-overtime.ts"
