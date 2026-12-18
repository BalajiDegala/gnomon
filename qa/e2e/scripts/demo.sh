#!/usr/bin/env bash
# Builds large demo data from data/users.csv (about 3 months of punches for
# everyone) in the gnomon_demo_e2e database, then serves the production build
# of the website on it, to try pages at realistic size and speed.
#   qa/e2e/scripts/demo.sh          seed + start (http://127.0.0.1:5274, sign in as demo.admin)
#   qa/e2e/scripts/demo.sh start    start again without re-seeding
#   qa/e2e/scripts/demo.sh stop     stop it
# Options: DEMO_DAYS=92 (history length), DEMO_USERS_CSV=/path/to/users.csv
export E2E_PROFILE=demo
. "$(dirname "$0")/env.sh"
if [ "${1:-}" = stop ]; then exec "$E2E_DIR/scripts/stop-stack.sh"; fi
"$E2E_DIR/scripts/stop-stack.sh" >/dev/null 2>&1 || true
cd "$REPO_DIR"
npm run build --workspace @gnomon/shared >/dev/null
if [ "${1:-}" != start ]; then
  cd "$REPO_DIR/apps/api"
  # shellcheck disable=SC2086
  env $API_ENV E2E_PASSWORD="$E2E_PASSWORD" DEMO_DAYS="${DEMO_DAYS:-92}" \
    ${DEMO_USERS_CSV:+DEMO_USERS_CSV="$DEMO_USERS_CSV"} npx tsx "$E2E_DIR/seed/seed-demo.ts"
fi

cd "$REPO_DIR/apps/api"
# shellcheck disable=SC2086
setsid nohup env $API_ENV npx tsx src/server.ts >"$RUN_DIR/api.log" 2>&1 </dev/null &
echo $! >"$RUN_DIR/api.pid"
cd "$REPO_DIR"
echo "Building the website (production)..."
npx vite build --config "$E2E_DIR/vite.demo.config.ts" >"$RUN_DIR/build.log" 2>&1
setsid nohup env E2E_API_URL="$E2E_API_URL" E2E_WEB_PORT="$E2E_WEB_PORT" \
  npx vite preview --config "$E2E_DIR/vite.demo.config.ts" >"$RUN_DIR/web.log" 2>&1 </dev/null &
echo $! >"$RUN_DIR/web.pid"
for _ in $(seq 1 90); do
  curl -fsS -o /dev/null "$E2E_API_URL/api/v1/health/ready" 2>/dev/null &&
    curl -fsS -o /dev/null "$E2E_BASE_URL/" 2>/dev/null && break
  sleep 2
done
echo "Demo: $E2E_BASE_URL/attendance-details  (sign in as demo.admin, password from E2E_PASSWORD)"
