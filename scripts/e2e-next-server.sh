# Start and stop `next dev` as its own process group.
# The dev lock is held by that process. Killing only an npm parent leaves
# the lock, and the next `next dev` exits with
# "Another next dev server is already running".
# Source this file. Do not execute it.
#
# This script kills the process group it started. It does not trust a
# pid written in the lock file. The port check uses node so a missing lsof
# is not fatal, and it probes both 127.0.0.1 and ::1: a listener on ::
# answers IPv6 while an IPv4 connect still fails. If that listener is still
# a next process after the group is gone, only that process is signalled.

e2e_port_open() {
  node -e '
    const net = require("net")
    const port = Number(process.argv[1])
    function probe(host) {
      return new Promise((resolve) => {
        const socket = net.connect({ port, host, family: host.includes(":") ? 6 : 4 })
        const done = (open) => { socket.destroy(); resolve(open) }
        socket.setTimeout(300, () => done(false))
        socket.once("connect", () => done(true))
        socket.once("timeout", () => done(false))
        socket.once("error", () => done(false))
      })
    }
    Promise.all([probe("127.0.0.1"), probe("::1")]).then((open) => {
      process.exit(open.some(Boolean) ? 0 : 1)
    })
  ' "$1" >/dev/null 2>&1
}

e2e_port_free() {
  ! e2e_port_open "$1"
}

e2e_wait_port_free() {
  local port="$1"
  local _
  for _ in $(seq 1 50); do
    if e2e_port_free "$port"; then
      return 0
    fi
    sleep 0.1
  done
  return 1
}

e2e_start_next() {
  local port="$1"
  if [[ -z "${E2E_NEXT_LOG:-}" ]]; then
    E2E_NEXT_LOG="$(mktemp "${TMPDIR:-/tmp}/e2e-next-${port}.XXXXXX.log")"
    export E2E_NEXT_LOG
  fi
  : >"$E2E_NEXT_LOG"
  # setsid makes this process the group leader. Bind IPv4 only so a
  # leftover :: socket is not this server. Prefer the local binary: npx
  # can exit and leave a child outside the group.
  local next_bin="${PWD}/node_modules/.bin/next"
  if [[ -x "$next_bin" ]]; then
    setsid "$next_bin" dev --hostname 127.0.0.1 --port "$port" >>"$E2E_NEXT_LOG" 2>&1 &
  else
    setsid npx next dev --hostname 127.0.0.1 --port "$port" >>"$E2E_NEXT_LOG" 2>&1 &
  fi
  E2E_NEXT_PID=$!
}

e2e_stop_next_listeners() {
  local port="$1"
  command -v ss >/dev/null 2>&1 || return 0
  local pids pid args
  pids="$(ss -lptn "sport = :${port}" 2>/dev/null | sed -n 's/.*pid=\([0-9][0-9]*\).*/\1/p' | sort -u)"
  for pid in $pids; do
    args="$(ps -o args= -p "$pid" 2>/dev/null || true)"
    case "$args" in
      *next*) kill -TERM "$pid" 2>/dev/null || true ;;
    esac
  done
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
  if ! e2e_port_free "$port"; then
    e2e_stop_next_listeners "$port"
  fi
  for _ in $(seq 1 50); do
    if e2e_port_free "$port"; then
      return 0
    fi
    sleep 0.1
  done
  echo "FAIL: next dev group ${pid} did not free port ${port}" >&2
  return 1
}
