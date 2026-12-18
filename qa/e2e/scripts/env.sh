#!/usr/bin/env bash
# Shared settings for the e2e scripts. Sourced, not run.
set -euo pipefail
E2E_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_DIR="$(cd "$E2E_DIR/../.." && pwd)"
RUN_DIR="$E2E_DIR/.run"
mkdir -p "$RUN_DIR"

# Node 22 (installed under ~/.local/opt on this server).
if [ -d "$HOME/.local/opt/node22/bin" ]; then export PATH="$HOME/.local/opt/node22/bin:$PATH"; fi

set -a
# shellcheck disable=SC1091
. "$E2E_DIR/e2e.env"
if [ -f "$E2E_DIR/e2e.local.env" ]; then . "$E2E_DIR/e2e.local.env"; fi
set +a

# Demo profile (scripts/demo.sh): a separate database and ports with large demo data.
if [ "${E2E_PROFILE:-}" = demo ]; then
  E2E_MONGODB_URI="${E2E_MONGODB_URI%/*}/gnomon_demo_e2e"
  E2E_API_PORT=4200
  E2E_WEB_PORT=5274
  RUN_DIR="$E2E_DIR/.run-demo"
  mkdir -p "$RUN_DIR"
fi

case "${E2E_MONGODB_URI##*/}" in
  *_e2e) ;;
  *) echo "E2E_MONGODB_URI must end in a database named *_e2e (got ${E2E_MONGODB_URI##*/})" >&2; exit 1 ;;
esac

export E2E_BASE_URL="http://127.0.0.1:${E2E_WEB_PORT}"
export E2E_API_URL="http://127.0.0.1:${E2E_API_PORT}"
# API settings for the test stack only (throwaway secrets, never used in production).
export API_ENV="NODE_ENV=development PORT=${E2E_API_PORT} MONGODB_URI=${E2E_MONGODB_URI} WEB_ORIGIN=${E2E_BASE_URL} ACCESS_TOKEN_SECRET=e2e-access-secret-0123456789-abcdefghij REFRESH_TOKEN_SECRET=e2e-refresh-secret-0123456789-abcdefghij TRUST_PROXY_HOPS=1"
