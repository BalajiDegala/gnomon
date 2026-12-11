#!/usr/bin/env bash
# One-time setup: dependencies, the shared package and the Playwright browser.
. "$(dirname "$0")/env.sh"
cd "$REPO_DIR"
echo "Node $(node --version)"
[ -d node_modules ] || npm install
npm run build --workspace @gnomon/shared
npx playwright install chromium
echo
echo "Setup done. If Chromium later fails to start with missing libraries, ask an admin to run:"
echo "  sudo $(command -v npx) playwright install-deps chromium"
