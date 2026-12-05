# Start and stop `next dev` as its own process group.
# The dev lock is held by that process. Killing only an npm parent leaves
# the lock, and the next `next dev` exits with
# "Another next dev server is already running".
# Source this file. Do not execute it.
#
# This script kills only the process group it started. It does not trust a
# pid written in the lock file, and it does not kill whatever is listening
# on the port. The port check uses node so a missing lsof is not fatal.

e2e_port_open() {
  node -e '
    const net = require("net")
    const port = Number(process.argv[1])
    const socket = net.connect({ port, host: "127.0.0.1" })
    const done = (code) => { socket.destroy(); process.exit(code) }
    socket.once("connect", () => done(0))
    socket.once("error", () => done(1))
  ' "$1" >/dev/null 2>&1
}

e2e_port_free() {
  ! e2e_port_open "$1"
}

e2e_start_next() {
  local port="$1"
  if [[ -z "${E2E_NEXT_LOG:-}" ]]; then
    E2E_NEXT_LOG="$(mktemp "${TMPDIR:-/tmp}/e2e-next-${port}.XXXXXX.log")"
    export E2E_NEXT_LOG
  fi
  : >"$E2E_NEXT_LOG"
  # setsid makes this process the group leader. Its children stay in the group.
  setsid npx next dev --port "$port" >>"$E2E_NEXT_LOG" 2>&1 &
  E2E_NEXT_PID=$!
}

e2e_stop_next() {
  local port="$1"
  if [[ -z "${E2E_NEXT_PID:-}" ]]; then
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
  wait "$pid" 2>/dev/null || true
  E2E_NEXT_PID=""
  for _ in $(seq 1 50); do
    if e2e_port_free "$port"; then
      return 0
    fi
    sleep 0.1
  done
  echo "FAIL: next dev group ${pid} did not free port ${port}" >&2
  return 1
}
