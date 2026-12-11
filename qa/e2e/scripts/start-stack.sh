#!/usr/bin/env bash
# Starts a separate API (port E2E_API_PORT) and website (port E2E_WEB_PORT) on the
# gnomon_e2e database, in the background. Logs: qa/e2e/.run/api.log and web.log.
. "$(dirname "$0")/env.sh"
"$E2E_DIR/scripts/stop-stack.sh" >/dev/null 2>&1 || true
cd "$REPO_DIR"
echo "Building the shared package..."
npm run build --workspace @gnomon/shared >/dev/null

# setsid: each service gets its own process group, fully detached from this shell.
cd "$REPO_DIR/apps/api"
# shellcheck disable=SC2086
setsid nohup env $API_ENV npx tsx src/server.ts >"$RUN_DIR/api.log" 2>&1 </dev/null &
echo $! >"$RUN_DIR/api.pid"
cd "$REPO_DIR"
setsid nohup env E2E_API_URL="$E2E_API_URL" E2E_WEB_PORT="$E2E_WEB_PORT" \
  npx vite --config "$E2E_DIR/vite.e2e.config.ts" >"$RUN_DIR/web.log" 2>&1 </dev/null &
echo $! >"$RUN_DIR/web.pid"

wait_for() {
  local url="$1" name="$2"
  for _ in $(seq 1 90); do
    if curl -fsS -o /dev/null "$url" 2>/dev/null; then echo "$name is up: $url"; return 0; fi
    sleep 2
  done
  echo "$name did not start within 3 minutes. See $RUN_DIR/${name}.log" >&2
  return 1
}
wait_for "$E2E_API_URL/api/v1/health/ready" api
wait_for "$E2E_BASE_URL/" web
echo "Test website: $E2E_BASE_URL  (database ${E2E_MONGODB_URI##*/})"
