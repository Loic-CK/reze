#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Resolve the server root the same way scripts/deploy.sh does: REZE_HLDS_ROOT
# (a directory containing hlds/), the repo's own hlds/, or the main worktree's.
resolve_hlds_root() {
    if [[ -n "${REZE_HLDS_ROOT:-}" && -d "${REZE_HLDS_ROOT}/hlds" ]]; then
        realpath "$REZE_HLDS_ROOT"
        return 0
    fi
    if [[ -d "$ROOT_DIR/hlds" ]]; then
        printf '%s\n' "$ROOT_DIR"
        return 0
    fi
    local git_common main_root
    if git_common="$(git -C "$ROOT_DIR" rev-parse --git-common-dir 2>/dev/null)"; then
        if [[ "$git_common" = /* ]]; then
            main_root="$(cd "$git_common/.." && pwd)"
        else
            main_root="$(cd "$ROOT_DIR/$git_common/.." && pwd)"
        fi
        if [[ -d "$main_root/hlds" ]]; then
            printf '%s\n' "$main_root"
            return 0
        fi
    fi
    printf '%s\n' "$ROOT_DIR"
}

HLDS_ROOT="$(resolve_hlds_root)"
HLDS_DIR="$HLDS_ROOT/hlds"
CSTRIKE_DIR="$HLDS_DIR/cstrike"
MAPS_DIR="$CSTRIKE_DIR/maps"

MAP="${MAP:-ze_jurassicpark4}"
PORT="${PORT:-27015}"
MAXPLAYERS="${MAXPLAYERS:-32}"
TICRATE="${TICRATE:-1000}"
IP="${IP:-0.0.0.0}"
FASTDL="${FASTDL:-1}"
FASTDL_URL="${FASTDL_URL:-}"
# -debug is opt-in (DEBUG=1): it attaches gdb and leaves an unrotated
# debug.log, which is unwanted in unattended production.
DEBUG="${DEBUG:-0}"

resolve_fastdl_url() {
    local url="${FASTDL_URL}"
    if [[ -n "$url" ]]; then
        url="${url%/}/"
        printf '%s\n' "$url"
        return 0
    fi
    if [[ "$FASTDL_STARTED" != "1" ]]; then
        return 0
    fi

    local base_file="$CSTRIKE_DIR/addons/reze/data/rpg_bridge/web_base_url.txt"
    if [[ -r "$base_file" ]]; then
        local origin=""
        IFS= read -r origin < "$base_file" || true
        origin="${origin//$'\r'/}"
        origin="${origin%/}"
        if [[ -n "$origin" ]]; then
            printf '%s/cstrike/\n' "$origin"
            return 0
        fi
    fi

    local bind="${FASTDL_BIND:-0.0.0.0}"
    local fport="${FASTDL_PORT:-8080}"
    if [[ -z "$bind" || "$bind" == "0.0.0.0" || "$bind" == "::" ]]; then
        if command -v python3 >/dev/null 2>&1; then
            bind="$(python3 -c 'import socket; s=socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.connect(("1.1.1.1", 80)); print(s.getsockname()[0]); s.close()' 2>/dev/null || echo "127.0.0.1")"
        else
            bind="127.0.0.1"
        fi
    elif [[ "$bind" == *:* && "${bind:0:1}" != "[" ]]; then
        bind="[${bind}]"
    fi
    printf 'http://%s:%s/cstrike/\n' "$bind" "$fport"
}

FASTDL_STARTED=0
if [[ "$FASTDL" == "1" && -x "$ROOT_DIR/scripts/fastdl.sh" ]]; then
    # A failing FastDL sidecar must not abort the HLDS launch under set -e.
    if CSTRIKE_DIR="$CSTRIKE_DIR" "$ROOT_DIR/scripts/fastdl.sh" start; then
        FASTDL_STARTED=1
    else
        echo "[start] WARNING: scripts/fastdl.sh start failed; continuing without FastDL (clients fall back to slow in-game downloads)" >&2
    fi
fi

FASTDL_ARGS=()
RESOLVED_FASTDL_URL="$(resolve_fastdl_url)"
if [[ -n "$RESOLVED_FASTDL_URL" ]]; then
    if [[ "$RESOLVED_FASTDL_URL" =~ [[:space:]\"] ]]; then
        echo "[start] WARNING: ignoring invalid FASTDL_URL containing whitespace or quotes" >&2
    else
        # Literal quotes prevent hlds_run's unquoted `exec $HL_CMD` and GoldSrc's
        # tokenizer from treating `//` in `http://` as a console comment.
        FASTDL_ARGS=(+sv_allowdownload 1 +sv_downloadurl "\"${RESOLVED_FASTDL_URL}\"")
        echo "[start] FastDL: sv_downloadurl=${RESOLVED_FASTDL_URL} (override via server.cfg or FASTDL_URL)"
        if [[ -r "$CSTRIKE_DIR/server.cfg" ]] && grep -qE '^[[:space:]]*sv_downloadurl[[:space:]].*YOUR_PUBLIC_IP_OR_HOSTNAME' "$CSTRIKE_DIR/server.cfg"; then
            echo "[start] WARNING: $CSTRIKE_DIR/server.cfg still has placeholder YOUR_PUBLIC_IP_OR_HOSTNAME in sv_downloadurl, which will override the auto-detected URL" >&2
        fi
    fi
fi

# Custom maps (ze_*) are not part of stock HLDS: if the requested .bsp is
# missing, warn and fall back to a stock map when its .bsp exists.
if [[ ! -f "$MAPS_DIR/$MAP.bsp" ]]; then
    FALLBACK_MAP="de_dust2"
    echo "[start] WARNING: map '$MAP' not found ($MAPS_DIR/$MAP.bsp is missing)" >&2
    if [[ -f "$MAPS_DIR/$FALLBACK_MAP.bsp" ]]; then
        echo "[start] WARNING: falling back to stock map '$FALLBACK_MAP'" >&2
        MAP="$FALLBACK_MAP"
    else
        echo "[start] WARNING: stock map '$FALLBACK_MAP' missing too; keeping requested map '$MAP' and letting HLDS report the error" >&2
    fi
fi

# Ensure steamclient.so is discoverable by hlds_linux
export LD_LIBRARY_PATH="$HLDS_DIR:${LD_LIBRARY_PATH:-}"

# Supervision: -norestart makes HLDS exit on crash/quit instead of restarting
# itself, so run this script under an external supervisor in production.
# Recommended systemd unit:
#
#   [Unit]
#   Description=ReZE HLDS server
#   After=network.target
#
#   [Service]
#   Type=simple
#   WorkingDirectory=/path/to/reze
#   Environment=MAP=ze_jurassicpark4
#   Environment=PORT=27015
#   ExecStart=/path/to/reze/start.sh
#   Restart=always
#   RestartSec=5
#
#   [Install]
#   WantedBy=multi-user.target

DEBUG_ARGS=()
if [[ "$DEBUG" == "1" ]]; then
    DEBUG_ARGS=(-debug)
fi

LOG_ARGS=()
if [[ "${HLDS_LOG_ON:-0}" == "1" ]]; then
    LOG_ARGS=(+log on)
fi

cd "$HLDS_DIR"
exec ./hlds_run \
    -game cstrike \
    -strictportbind \
    -norestart \
    -pingboost 3 \
    "${DEBUG_ARGS[@]}" \
    +ip "$IP" \
    -port "$PORT" \
    +maxplayers "$MAXPLAYERS" \
    +sys_ticrate "$TICRATE" \
    "${FASTDL_ARGS[@]}" \
    "${LOG_ARGS[@]}" \
    +map "$MAP" \
    "$@"
