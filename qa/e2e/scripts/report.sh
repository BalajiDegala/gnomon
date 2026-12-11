#!/usr/bin/env bash
# Opens the HTML report of the last run (screenshots and traces of failures).
. "$(dirname "$0")/env.sh"
cd "$E2E_DIR"
npx playwright show-report "$RUN_DIR/report" --host 0.0.0.0 --port 9323
