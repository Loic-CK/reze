#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FASTDL_PY="$ROOT_DIR/scripts/fastdl.py"

FASTDL_BIND="${FASTDL_BIND:-0.0.0.0}"
FASTDL_PORT="${FASTDL_PORT:-8080}"
FASTDL_PID_FILE="${FASTDL_PID_FILE:-/tmp/reze-fastdl.pid}"
FASTDL_HASH_FILE="${FASTDL_HASH_FILE:-/tmp/reze-fastdl.sha256}"
FASTDL_LOG="${FASTDL_LOG:-/tmp/reze-fastdl.log}"

current_hash() {
    sha256sum "$FASTDL_PY" 2>/dev/null | awk '{print $1}' || stat -c %Y "$FASTDL_PY" 2>/dev/null || echo ""
}

is_running() {
    if [[ -f "$FASTDL_PID_FILE" ]]; then
        local pid cmdline
        pid="$(cat "$FASTDL_PID_FILE" 2>/dev/null || true)"
        if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
            # Guard against PID recycling: only trust the PID when its cmdline
            # actually runs fastdl.py, so cmd_stop never kills an innocent process.
            cmdline="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
            if [[ "$cmdline" == *fastdl.py* ]]; then
                return 0
            fi
        fi
    fi
    return 1
}

health_ok() {
    local probe_host="$FASTDL_BIND"
    if [[ "$probe_host" == "0.0.0.0" ]]; then
        probe_host="127.0.0.1"
    fi
    curl -fsS --max-time 1 "http://${probe_host}:${FASTDL_PORT}/healthz" >/dev/null 2>&1
}

cmd_start() {
    local want_hash
    want_hash="$(current_hash)"
    if is_running && health_ok; then
        local pid running_hash
        pid="$(cat "$FASTDL_PID_FILE")"
        running_hash="$(cat "$FASTDL_HASH_FILE" 2>/dev/null || true)"
        if [[ -n "$want_hash" && "$running_hash" == "$want_hash" ]]; then
            echo "[fastdl] Already running (pid=$pid) at http://${FASTDL_BIND}:${FASTDL_PORT}/cstrike/"
            return 0
        fi
        echo "[fastdl] fastdl.py updated; restarting stale daemon (pid=$pid)..."
        cmd_stop
    elif health_ok; then
        echo "[fastdl] FastDL endpoint already responding at http://${FASTDL_BIND}:${FASTDL_PORT}/cstrike/"
        return 0
    fi

    rm -f "$FASTDL_PID_FILE"
    python3 "$FASTDL_PY" \
        --bind "$FASTDL_BIND" \
        --port "$FASTDL_PORT" \
        --daemon \
        --pid-file "$FASTDL_PID_FILE" \
        --log-file "$FASTDL_LOG"

    if is_running && health_ok; then
        local pid
        pid="$(cat "$FASTDL_PID_FILE")"
        printf '%s\n' "$want_hash" > "$FASTDL_HASH_FILE"
        echo "[fastdl] Started (pid=$pid) at http://${FASTDL_BIND}:${FASTDL_PORT}/cstrike/ (log: $FASTDL_LOG)"
        return 0
    fi

    echo "[fastdl] ERROR: FastDL failed health check on http://${FASTDL_BIND}:${FASTDL_PORT}/healthz" >&2
    return 1
}

cmd_stop() {
    if ! is_running; then
        rm -f "$FASTDL_PID_FILE" "$FASTDL_HASH_FILE"
        echo "[fastdl] Not running."
        return 0
    fi
    local pid
    pid="$(cat "$FASTDL_PID_FILE")"
    echo "[fastdl] Stopping FastDL server (pid=$pid)..."
    kill "$pid" 2>/dev/null || true
    for _ in {1..20}; do
        if ! kill -0 "$pid" 2>/dev/null; then
            break
        fi
        sleep 0.1
    done
    if kill -0 "$pid" 2>/dev/null; then
        kill -9 "$pid" 2>/dev/null || true
    fi
    rm -f "$FASTDL_PID_FILE" "$FASTDL_HASH_FILE"
    echo "[fastdl] Stopped."
}

cmd_status() {
    if is_running && health_ok; then
        local pid
        pid="$(cat "$FASTDL_PID_FILE")"
        echo "[fastdl] RUNNING (pid=$pid) at http://${FASTDL_BIND}:${FASTDL_PORT}/cstrike/"
        return 0
    elif is_running; then
        local pid
        pid="$(cat "$FASTDL_PID_FILE")"
        echo "[fastdl] DEGRADED (pid=$pid exists, but healthz failed on port $FASTDL_PORT)" >&2
        return 1
    else
        echo "[fastdl] STOPPED"
        return 1
    fi
}

ACTION="${1:-start}"
case "$ACTION" in
    start)
        cmd_start
        ;;
    stop)
        cmd_stop
        ;;
    restart)
        cmd_stop
        cmd_start
        ;;
    status)
        cmd_status
        ;;
    -h|--help)
        echo "Usage: scripts/fastdl.sh {start|stop|restart|status}"
        ;;
    *)
        echo "[fastdl] ERROR: Unknown action '$ACTION' (expected start|stop|restart|status)" >&2
        exit 2
        ;;
esac
