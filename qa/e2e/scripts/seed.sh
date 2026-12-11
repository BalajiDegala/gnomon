#!/usr/bin/env bash
# Drops and refills the gnomon_e2e database with known test people and timecards.
. "$(dirname "$0")/env.sh"
cd "$REPO_DIR/apps/api"
env $API_ENV E2E_PASSWORD="$E2E_PASSWORD" npx tsx "$E2E_DIR/seed/seed-e2e.ts"
