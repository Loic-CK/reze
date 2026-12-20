#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# shellcheck source=scripts/lib/paths.sh
source "$ROOT_DIR/scripts/lib/paths.sh"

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
DISCORD_BOT="${DISCORD_BOT:-auto}"
# -debug is opt-in (DEBUG=1): it attaches gdb and leaves an unrotated
# debug.log, which is unwanted in unattended production.
DEBUG="${DEBUG:-0}"
TASKSET_CPUS="${REZE_TASKSET_CPUS:-}"

resolve_fastdl_url() {
    local url="${FASTDL_URL:-}"
    if [[ -n "$url" ]]; then
        url="${url%/}/"
        if [[ "$url" == https://* ]]; then
            echo "[start] WARNING: sv_downloadurl uses https:// (${url}); legacy CS 1.6 clients often fail HTTPS downloads. Prefer plain http:// (set FASTDL_URL=http://...) unless all clients support HTTPS." >&2
        fi
        printf '%s\n' "$url"
        return 0
    fi
    if [[ -n "${FASTDL_PUBLIC_URL:-}" ]]; then
        url="${FASTDL_PUBLIC_URL%/}"
        if [[ "$url" == https://* ]]; then
            echo "[start] WARNING: sv_downloadurl uses https:// (${url}/cstrike/); legacy CS 1.6 clients often fail HTTPS downloads. Set FASTDL_URL=http://... when running HTTPS /rpg alongside plain HTTP FastDL." >&2
        fi
        printf '%s/cstrike/\n' "$url"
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
        if [[ "$origin" == http://* || "$origin" == https://* ]]; then
            local origin_hostport="${origin#*://}"
            origin_hostport="${origin_hostport%%/*}"
            local origin_host="$origin_hostport"
            if [[ "$origin_hostport" == \[*\]* ]]; then
                origin_host="${origin_hostport#\[}"
                origin_host="${origin_host%%\]*}"
            elif [[ "$origin_hostport" == *:* ]]; then
                origin_host="${origin_hostport%%:*}"
            fi
            # Skip loopback origins (e.g. default web_base_url.txt written when
            # public_origin is unset) so sv_downloadurl uses the reachable host.
            case "$origin_host" in
                [Ll][Oo][Cc][Aa][Ll][Hh][Oo][Ss][Tt]|127.*|::1)
                    origin=""
                    ;;
            esac
            if [[ -n "$origin" ]]; then
                if [[ "$origin" == https://* ]]; then
                    echo "[start] WARNING: sv_downloadurl uses https:// from web_base_url.txt (${origin}/cstrike/); legacy CS 1.6 clients often fail HTTPS downloads. Set FASTDL_URL=http://... when running HTTPS /rpg alongside separate plain HTTP FastDL." >&2
                fi
                printf '%s/cstrike/\n' "$origin"
                return 0
            fi
        fi
    fi

    local bind="${FASTDL_BIND:-0.0.0.0}"
    local fport="${FASTDL_PORT:-}"
    if [[ -z "$fport" ]]; then
        local port_file="${FASTDL_PORT_FILE:-${FASTDL_RUNTIME_DIR:-$CSTRIKE_DIR/addons/reze/data/fastdl}/fastdl.port}"
        if [[ -r "$port_file" ]]; then
            local recorded_port=""
            IFS= read -r recorded_port < "$port_file" || true
            recorded_port="${recorded_port//$'\r'/}"
            if [[ "$recorded_port" =~ ^[0-9]+$ ]] && (( recorded_port >= 1 && recorded_port <= 65535 )); then
                fport="$recorded_port"
            fi
        fi
    fi
    fport="${fport:-8080}"
    if [[ -z "$bind" || "$bind" == "0.0.0.0" || "$bind" == "::" ]]; then
        if command -v python3 >/dev/null 2>&1; then
            bind="$(python3 -c 'import socket; s=socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.connect(("1.1.1.1", 80)); print(s.getsockname()[0]); s.close()' 2>/dev/null || echo "127.0.0.1")"
        else
            bind="127.0.0.1"
        fi
        if [[ "$bind" == 10.* || "$bind" == 127.* || "$bind" == 169.254.* || "$bind" == 192.168.* || "$bind" == 0.* \
              || "$bind" =~ ^172\.(1[6-9]|2[0-9]|3[0-1])\. \
              || "$bind" =~ ^100\.(6[4-9]|[7-9][0-9]|1[0-1][0-9]|12[0-7])\. ]]; then
            echo "[start] WARNING: auto-detected FastDL IP ${bind} is private/link-local/loopback (NAT or airgap); sv_downloadurl=http://${bind}:${fport}/cstrike/ may be unreachable externally. Set FASTDL_URL or FASTDL_PUBLIC_URL explicitly." >&2
        fi
    elif [[ "$bind" == *:* && "${bind:0:1}" != "[" ]]; then
        bind="[${bind}]"
    fi
    printf 'http://%s:%s/cstrike/\n' "$bind" "$fport"
}

FASTDL_STARTED=0
if [[ "$FASTDL" == "1" && -x "$ROOT_DIR/scripts/fastdl.sh" ]]; then
    # A failing FastDL sidecar must not abort the HLDS launch under set -e.
    if CSTRIKE_DIR="$CSTRIKE_DIR" FASTDL_URL="$FASTDL_URL" "$ROOT_DIR/scripts/fastdl.sh" start; then
        FASTDL_STARTED=1
    else
        echo "[start] WARNING: scripts/fastdl.sh start failed; continuing without FastDL (sv_downloadurl unset; clients fall back to slow in-game downloads). Check FASTDL_PORT or FastDL logs above." >&2
    fi
fi

if [[ -x "$ROOT_DIR/scripts/discord-bot.sh" ]]; then
    SHOULD_START_DISCORD_BOT=0
    if [[ "$DISCORD_BOT" == "1" ]]; then
        SHOULD_START_DISCORD_BOT=1
    elif [[ "$DISCORD_BOT" == "auto" ]]; then
        if [[ -n "${REZE_DISCORD_BOT_TOKEN:-}" ]] || [[ -f "$CSTRIKE_DIR/addons/reze/data/discord_bot/bot.secret.json" ]]; then
            SHOULD_START_DISCORD_BOT=1
        fi
    fi
    if [[ "$SHOULD_START_DISCORD_BOT" == "1" ]]; then
        if ! CSTRIKE_DIR="$CSTRIKE_DIR" "$ROOT_DIR/scripts/discord-bot.sh" start; then
            echo "[start] WARNING: scripts/discord-bot.sh start failed; continuing without Discord companion bot" >&2
        fi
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
        if [[ -r "$CSTRIKE_DIR/server.cfg" ]]; then
            cfg_dl_line="$(grep -E '^[[:space:]]*sv_downloadurl[[:space:]]+' "$CSTRIKE_DIR/server.cfg" | tail -n 1 || true)"
            if [[ "$cfg_dl_line" == *YOUR_PUBLIC_IP_OR_HOSTNAME* ]]; then
                echo "[start] WARNING: $CSTRIKE_DIR/server.cfg still has placeholder YOUR_PUBLIC_IP_OR_HOSTNAME in sv_downloadurl, which will override the auto-detected URL" >&2
            elif [[ -n "$cfg_dl_line" && "$cfg_dl_line" != *"$RESOLVED_FASTDL_URL"* ]]; then
                echo "[start] WARNING: $CSTRIKE_DIR/server.cfg sets '$cfg_dl_line', overriding auto-detected sv_downloadurl=${RESOLVED_FASTDL_URL} (comment it out to follow host IP or FASTDL_URL)" >&2
            fi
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
HLDS_COMMAND=(./hlds_run)
if [[ -n "$TASKSET_CPUS" ]]; then
    if ! command -v taskset >/dev/null 2>&1; then
        echo "[start] ERROR: REZE_TASKSET_CPUS requires taskset." >&2
        exit 2
    fi
    HLDS_COMMAND=(taskset -c "$TASKSET_CPUS" ./hlds_run)
fi
exec "${HLDS_COMMAND[@]}" \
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
