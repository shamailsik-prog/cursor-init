# Start and stop `next dev` as its own process group.
# The dev lock is held by that process. Killing only an npm parent leaves
# the lock, and the next `next dev` exits with
# "Another next dev server is already running".
# Source this file. Do not execute it.

e2e_port_listeners() {
  lsof -ti:"$1" 2>/dev/null || true
}

e2e_port_free() {
  [[ -z "$(e2e_port_listeners "$1")" ]]
}

# Stop a next dev left by an earlier step in the same job. The lock file
# names its pid. Killing the process group releases the lock.
e2e_release_stale_next_lock() {
  local lock=".next/dev/lock"
  [[ -f "$lock" ]] || return 0
  local pid
  pid="$(node -e 'const fs=require("fs"); try { const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); if (j && Number.isInteger(j.pid)) process.stdout.write(String(j.pid)); } catch {}' "$lock" 2>/dev/null || true)"
  [[ -n "$pid" ]] || return 0
  kill -0 "$pid" 2>/dev/null || return 0
  kill -TERM -"$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
  local _
  for _ in $(seq 1 50); do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.1
  done
  kill -KILL -"$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
  for _ in $(seq 1 50); do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.1
  done
  echo "FAIL: stale next dev pid ${pid} did not exit" >&2
  return 1
}

e2e_start_next() {
  local port="$1"
  local log="${E2E_NEXT_LOG:-/tmp/e2e-next-dev.log}"
  : >"$log"
  # setsid makes this process the group leader. Its children stay in the group.
  setsid npx next dev --port "$port" >>"$log" 2>&1 &
  E2E_NEXT_PID=$!
}

e2e_stop_next() {
  local port="$1"
  if [[ -z "${E2E_NEXT_PID:-}" ]]; then
    e2e_release_stale_next_lock || true
    return 0
  fi
  local pid="$E2E_NEXT_PID"
  kill -TERM -"$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
  local _
  for _ in $(seq 1 50); do
    if ! kill -0 "$pid" 2>/dev/null && e2e_port_free "$port"; then
      wait "$pid" 2>/dev/null || true
      E2E_NEXT_PID=""
      return 0
    fi
    sleep 0.1
  done
  kill -KILL -"$pid" 2>/dev/null || true
  local listeners
  listeners="$(e2e_port_listeners "$port")"
  if [[ -n "$listeners" ]]; then
    # shellcheck disable=SC2086
    kill -KILL $listeners 2>/dev/null || true
  fi
  wait "$pid" 2>/dev/null || true
  E2E_NEXT_PID=""
  for _ in $(seq 1 50); do
    if e2e_port_free "$port"; then
      return 0
    fi
    sleep 0.1
  done
  echo "FAIL: next dev still holds port ${port}" >&2
  return 1
}
