#!/usr/bin/env bash
# Stops the test API and website started by start-stack.sh.
. "$(dirname "$0")/env.sh"
for name in api web; do
  pid_file="$RUN_DIR/$name.pid"
  if [ -f "$pid_file" ]; then
    pid="$(cat "$pid_file")"
    # The whole process group (npx -> tsx/vite -> node).
    kill -TERM -- "-$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
    rm -f "$pid_file"
    echo "Stopped $name"
  fi
done
sleep 1
# Anything still listening on the test ports (e.g. started by an older version of this script).
for port in "$E2E_API_PORT" "$E2E_WEB_PORT"; do
  pids="$(ss -ltnpH "sport = :$port" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u || true)"
  if [ -n "$pids" ]; then kill $pids 2>/dev/null || true; fi
done
