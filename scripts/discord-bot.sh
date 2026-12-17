#!/usr/bin/env bash
set -euo pipefail
# Runtime files (pid/hash/log) are sensitive: owner-only by default.
umask 077

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DISCORD_BOT_PY="$ROOT_DIR/scripts/discord_bot.py"
CSTRIKE_DIR_ENV="${CSTRIKE_DIR:-}"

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

BOT_RUNTIME_DIR="${DISCORD_BOT_RUNTIME_DIR:-$CSTRIKE_DIR/addons/reze/data/discord_bot}"
if ! mkdir -p "$BOT_RUNTIME_DIR" 2>/dev/null; then
    echo "[discord-bot] ERROR: cannot create runtime dir: $BOT_RUNTIME_DIR" >&2
    exit 1
fi
chmod 700 "$BOT_RUNTIME_DIR"

BOT_PID_FILE="${DISCORD_BOT_PID_FILE:-$BOT_RUNTIME_DIR/bot.pid}"
BOT_HASH_FILE="${DISCORD_BOT_HASH_FILE:-$BOT_RUNTIME_DIR/bot.sha256}"
BOT_LOG="${DISCORD_BOT_LOG:-$BOT_RUNTIME_DIR/bot.log}"

for f in "$BOT_PID_FILE" "$BOT_HASH_FILE" "$BOT_LOG"; do
    if [[ ! -e "$f" ]]; then
        : > "$f"
    fi
    chmod 600 "$f" 2>/dev/null || true
done

current_hash() {
    local file
    local -a files=("$DISCORD_BOT_PY")
    if [[ -d "$ROOT_DIR/scripts/discord_bot" ]]; then
        for file in "$ROOT_DIR"/scripts/discord_bot/*.py; do
            [[ -f "$file" ]] || continue
            files+=("$file")
        done
    fi
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "${files[@]}" 2>/dev/null | sha256sum | awk '{print $1}'
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "${files[@]}" 2>/dev/null | shasum -a 256 | awk '{print $1}'
    else
        for file in "${files[@]}"; do
            stat -c '%n:%Y' "$file" 2>/dev/null || stat -f '%N:%m' "$file" 2>/dev/null || true
        done | cksum | awk '{print $1}'
    fi
}

is_running() {
    if [[ -f "$BOT_PID_FILE" ]]; then
        local pid cmdline
        pid="$(cat "$BOT_PID_FILE" 2>/dev/null || true)"
        if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
            cmdline="$({ tr '\0' ' ' < "/proc/$pid/cmdline"; } 2>/dev/null || true)"
            if [[ -z "$cmdline" ]]; then
                cmdline="$(ps -p "$pid" -o command= 2>/dev/null || true)"
            fi
            if [[ "$cmdline" == *discord_bot.py* ]]; then
                return 0
            fi
        fi
    fi
    return 1
}

cmd_start() {
    local -a cstrike_arg=()
    if [[ -n "$CSTRIKE_DIR_ENV" ]]; then
        cstrike_arg=(--cstrike-dir "$CSTRIKE_DIR_ENV")
    fi

    if ! python3 "$DISCORD_BOT_PY" \
        ${cstrike_arg[@]+"${cstrike_arg[@]}"} \
        --check-config; then
        return 1
    fi

    local want_hash
    want_hash="$(current_hash)"
    if is_running; then
        local pid running_hash
        pid="$(cat "$BOT_PID_FILE")"
        running_hash="$(cat "$BOT_HASH_FILE" 2>/dev/null || true)"
        if [[ -n "$want_hash" && "$running_hash" == "$want_hash" ]]; then
            echo "[discord-bot] Already running (pid=$pid)"
            return 0
        fi
        echo "[discord-bot] discord_bot.py updated; restarting stale daemon (pid=$pid)..."
        cmd_stop
    fi

    rm -f "$BOT_PID_FILE"
    python3 "$DISCORD_BOT_PY" \
        ${cstrike_arg[@]+"${cstrike_arg[@]}"} \
        --daemon \
        --pid-file "$BOT_PID_FILE" \
        --log-file "$BOT_LOG"

    sleep 0.2
    if is_running; then
        local pid
        pid="$(cat "$BOT_PID_FILE")"
        printf '%s\n' "$want_hash" > "$BOT_HASH_FILE"
        chmod 600 "$BOT_HASH_FILE"
        echo "[discord-bot] Started (pid=$pid, log: $BOT_LOG)"
        return 0
    fi

    echo "[discord-bot] ERROR: Companion bot failed to stay running (see log: $BOT_LOG)" >&2
    return 1
}

cmd_stop() {
    if ! is_running; then
        rm -f "$BOT_PID_FILE" "$BOT_HASH_FILE"
        echo "[discord-bot] Not running."
        return 0
    fi
    local pid
    pid="$(cat "$BOT_PID_FILE")"
    echo "[discord-bot] Stopping Discord companion bot (pid=$pid)..."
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
    rm -f "$BOT_PID_FILE" "$BOT_HASH_FILE"
    echo "[discord-bot] Stopped."
}

cmd_status() {
    if is_running; then
        local pid
        pid="$(cat "$BOT_PID_FILE")"
        echo "[discord-bot] RUNNING (pid=$pid, log: $BOT_LOG)"
        return 0
    else
        echo "[discord-bot] STOPPED"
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
        echo "Usage: scripts/discord-bot.sh {start|stop|restart|status}"
        ;;
    *)
        echo "[discord-bot] ERROR: Unknown action '$ACTION' (expected start|stop|restart|status)" >&2
        exit 2
        ;;
esac
