#!/usr/bin/env bash
set -euo pipefail
# Runtime files (pid/hash/log) are sensitive: owner-only by default.
umask 077

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FASTDL_PY="$ROOT_DIR/scripts/fastdl.py"

FASTDL_BIND="${FASTDL_BIND:-0.0.0.0}"
FASTDL_PORT="${FASTDL_PORT:-8080}"
FASTDL_PUBLIC_URL="${FASTDL_PUBLIC_URL:-}"

# Explicit cstrike/ override (honored by fastdl.py via --cstrike-dir too).
CSTRIKE_DIR_ENV="${CSTRIKE_DIR:-}"

# Resolve the cstrike/ directory: explicit $CSTRIKE_DIR first, then REZE_HLDS_ROOT
# / repo layout ($HLDS_ROOT/hlds/cstrike), then the extracted-tarball layout
# where this script sits at <cstrike>/scripts/fastdl.sh (addons/reze under $ROOT_DIR).
resolve_cstrike_dir() {
    if [[ -n "$CSTRIKE_DIR_ENV" ]]; then
        printf '%s\n' "$CSTRIKE_DIR_ENV"
    elif [[ -d "$ROOT_DIR/addons/reze" ]]; then
        printf '%s\n' "$ROOT_DIR"
    elif [[ -f "$ROOT_DIR/scripts/lib/paths.sh" ]]; then
        # shellcheck source=scripts/lib/paths.sh
        source "$ROOT_DIR/scripts/lib/paths.sh"
        printf '%s/hlds/cstrike\n' "$(resolve_hlds_root)"
    else
        printf '%s\n' "$ROOT_DIR/hlds/cstrike"
    fi
}
CSTRIKE_DIR="$(resolve_cstrike_dir)"

# Per-instance runtime dir for pid/hash/log instead of shared /tmp.
FASTDL_RUNTIME_DIR="${FASTDL_RUNTIME_DIR:-$CSTRIKE_DIR/addons/reze/data/fastdl}"
if ! mkdir -p "$FASTDL_RUNTIME_DIR" 2>/dev/null; then
    echo "[fastdl] ERROR: cannot create runtime dir: $FASTDL_RUNTIME_DIR" >&2
    exit 1
fi
chmod 700 "$FASTDL_RUNTIME_DIR"

FASTDL_PID_FILE="${FASTDL_PID_FILE:-$FASTDL_RUNTIME_DIR/fastdl.pid}"
FASTDL_HASH_FILE="${FASTDL_HASH_FILE:-$FASTDL_RUNTIME_DIR/fastdl.sha256}"
FASTDL_LOG="${FASTDL_LOG:-$FASTDL_RUNTIME_DIR/fastdl.log}"

# The runtime files hold instance state: create owner-only (0600) if missing.
for f in "$FASTDL_PID_FILE" "$FASTDL_HASH_FILE" "$FASTDL_LOG"; do
    if [[ ! -e "$f" ]]; then
        : > "$f"
    fi
    chmod 600 "$f" 2>/dev/null || true
done

current_hash() {
    local file config_spec
    local -a files=("$FASTDL_PY")
    if [[ -d "$ROOT_DIR/scripts/fastdl" ]]; then
        for file in "$ROOT_DIR"/scripts/fastdl/*.py; do
            [[ -f "$file" ]] || continue
            files+=("$file")
        done
    fi
    config_spec="$(printf 'bind=%s\nport=%s\npublic=%s\n' "$FASTDL_BIND" "$FASTDL_PORT" "$FASTDL_PUBLIC_URL")"

    if command -v sha256sum >/dev/null 2>&1; then
        { sha256sum "${files[@]}" 2>/dev/null; printf '%s\n' "$config_spec"; } | sha256sum | awk '{print $1}'
    elif command -v shasum >/dev/null 2>&1; then
        { shasum -a 256 "${files[@]}" 2>/dev/null; printf '%s\n' "$config_spec"; } | shasum -a 256 | awk '{print $1}'
    else
        {
            for file in "${files[@]}"; do
                stat -c '%n:%Y' "$file" 2>/dev/null || stat -f '%N:%m' "$file" 2>/dev/null || true
            done
            printf '%s\n' "$config_spec"
        } | cksum | awk '{print $1}'
    fi
}

is_running() {
    if [[ -f "$FASTDL_PID_FILE" ]]; then
        local pid cmdline
        pid="$(cat "$FASTDL_PID_FILE" 2>/dev/null || true)"
        if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
            # Guard against PID recycling: only trust the PID when its cmdline
            # actually runs fastdl.py, so cmd_stop never kills an innocent process.
            cmdline="$({ tr '\0' ' ' < "/proc/$pid/cmdline"; } 2>/dev/null || true)"
            if [[ -z "$cmdline" ]]; then
                # /proc may be unreadable (macOS dev hosts, hardened kernels);
                # fall back to ps for the same PID-recycling guard.
                cmdline="$(ps -p "$pid" -o command= 2>/dev/null || true)"
            fi
            if [[ "$cmdline" == *fastdl.py* ]]; then
                return 0
            fi
        fi
    fi
    return 1
}

health_ok() {
    local probe_host="$FASTDL_BIND"
    if [[ "$probe_host" == "0.0.0.0" || "$probe_host" == "::" ]]; then
        probe_host="127.0.0.1"
    fi
    curl -fsS --max-time 1 "http://${probe_host}:${FASTDL_PORT}/healthz" >/dev/null 2>&1
}

# Retry /healthz a few times before declaring failure: the daemon needs a
# moment after fork before the listening socket answers.
wait_healthy() {
    local i
    for ((i = 0; i < 10; i++)); do
        if health_ok; then
            return 0
        fi
        sleep 0.5
    done
    return 1
}

require_curl() {
    if ! command -v curl >/dev/null 2>&1; then
        echo "[fastdl] ERROR: 'curl' is required for the /healthz check but was not found in PATH." >&2
        echo "[fastdl]        Install curl (e.g. 'apt-get install curl') and retry." >&2
        return 1
    fi
}

cmd_start() {
    require_curl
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
    elif is_running; then
        local pid
        pid="$(cat "$FASTDL_PID_FILE")"
        echo "[fastdl] Stopping existing FastDL daemon (pid=$pid) before restarting on ${FASTDL_BIND}:${FASTDL_PORT}..."
        cmd_stop
    elif health_ok; then
        echo "[fastdl] FastDL endpoint already responding at http://${FASTDL_BIND}:${FASTDL_PORT}/cstrike/"
        return 0
    fi

    rm -f "$FASTDL_PID_FILE"
    local cstrike_arg=()
    if [[ -n "$CSTRIKE_DIR_ENV" ]]; then
        cstrike_arg=(--cstrike-dir "$CSTRIKE_DIR_ENV")
    fi
    local public_origin_arg=()
    if [[ -n "$FASTDL_PUBLIC_URL" ]]; then
        public_origin_arg=(--public-origin "$FASTDL_PUBLIC_URL")
    fi
    python3 "$FASTDL_PY" \
        --bind "$FASTDL_BIND" \
        --port "$FASTDL_PORT" \
        ${public_origin_arg[@]+"${public_origin_arg[@]}"} \
        ${cstrike_arg[@]+"${cstrike_arg[@]}"} \
        --daemon \
        --pid-file "$FASTDL_PID_FILE" \
        --log-file "$FASTDL_LOG"

    if is_running && wait_healthy; then
        local pid
        pid="$(cat "$FASTDL_PID_FILE")"
        printf '%s\n' "$want_hash" > "$FASTDL_HASH_FILE"
        chmod 600 "$FASTDL_HASH_FILE"
        echo "[fastdl] Started (pid=$pid) at http://${FASTDL_BIND}:${FASTDL_PORT}/cstrike/ (log: $FASTDL_LOG)"
        return 0
    fi

    echo "[fastdl] ERROR: FastDL failed health check on http://${FASTDL_BIND}:${FASTDL_PORT}/healthz (10 attempts, 0.5s apart; see log: $FASTDL_LOG)" >&2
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
