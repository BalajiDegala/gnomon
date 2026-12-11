#!/usr/bin/env bash
# Re-seeds the test database, then runs the Playwright tests against the test stack.
# Extra arguments go to Playwright, e.g.:
#   scripts/run-tests.sh tests/02-timecard-continuation.spec.ts
#   scripts/run-tests.sh --headed --project=desktop
#   scripts/run-tests.sh --ui
. "$(dirname "$0")/env.sh"
if ! curl -fsS -o /dev/null "$E2E_API_URL/api/v1/health/ready"; then
  echo "The test stack is not running. Start it first: qa/e2e/scripts/start-stack.sh" >&2
  exit 1
fi
"$E2E_DIR/scripts/seed.sh"
cd "$E2E_DIR"
npx playwright test -c "$E2E_DIR/playwright.config.ts" "$@"
