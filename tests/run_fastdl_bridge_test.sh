#!/usr/bin/env bash
# End-to-end FastDL / QuickJS / RPG bridge integration test.
#
# Required runtime prerequisites:
#   - an existing HLDS installation with Metamod and YaPB
#   - a ReZE Native binary, either already deployed or at build/native/reze_mm_i386.so
#
# The installed HLDS tree is copied into a disposable root under this checkout;
# current repository JS/configs and the chosen native binary are overlaid only
# in that copy. No live server or source HLDS runtime file is modified.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
START_SH="$ROOT_DIR/start.sh"
GAME_PORT="${PORT:-27099}"
FASTDL_PORT="${FASTDL_PORT:-}"
KEEP_TEST_ROOT="${KEEP_TEST_ROOT:-0}"

usage() {
    cat <<'EOF'
Usage: tests/run_fastdl_bridge_test.sh [--source-hlds-root PATH] [--port PORT] [--http-port PORT]

Runs an isolated HLDS instance on UDP port 27099 and a unique loopback HTTP
port. It starts the real FastDL sidecar, creates a live QuickJS RPG session,
then verifies:

  HTTP POST /api/rpg/action
    -> disposable rpg_bridge/req_<id>.json
    -> live QuickJS pollWebBridge
    -> real RPG profile refresh
    -> disposable rpg_bridge/res_<id>.json
    -> HTTP JSON response

It also checks state retrieval and invalid/expired-session rejection. Set
KEEP_TEST_ROOT=1 to retain the disposable root and logs after success or failure.
HLDS_SOURCE_ROOT is accepted as the environment equivalent of
--source-hlds-root. Existing game installations are read-only.
EOF
}

SOURCE_HLDS_ROOT="${HLDS_SOURCE_ROOT:-${REZE_HLDS_ROOT:-}}"
while [[ $# -gt 0 ]]; do
    case "$1" in
        --source-hlds-root) SOURCE_HLDS_ROOT="$2"; shift 2 ;;
        --port) GAME_PORT="$2"; shift 2 ;;
        --http-port) FASTDL_PORT="$2"; shift 2 ;;
        -h|--help) usage; exit 0 ;;
        *) echo "ERROR: Unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
done

# Safety guard: ports must be base-10 integers in 1..65535, and the 10#$p
# numeric comparison rejects leading-zero forms like "027015" that literal
# string equality would miss.
validate_port() {
    local name="$1" val="$2"
    [[ -n "$val" ]] || return 0
    if ! [[ "$val" =~ ^[0-9]{1,10}$ ]] || (( 10#$val < 1 || 10#$val > 65535 )); then
        echo "[bridge-test] ERROR: invalid $name '$val' (expected a base-10 integer in 1..65535)." >&2
        exit 2
    fi
    if (( 10#$val == 27015 )); then
        echo "[bridge-test] ERROR: refusing live server port 27015." >&2
        exit 2
    fi
}
validate_port "GAME_PORT" "$GAME_PORT"
validate_port "FASTDL_PORT" "$FASTDL_PORT"

if [[ -z "$SOURCE_HLDS_ROOT" ]]; then
    # shellcheck source=scripts/lib/paths.sh
    source "$ROOT_DIR/scripts/lib/paths.sh"
    SOURCE_HLDS_ROOT="$(resolve_hlds_root)"
fi
SOURCE_HLDS="$(cd "$SOURCE_HLDS_ROOT" 2>/dev/null && pwd || true)"
SOURCE_CSTRIKE="$SOURCE_HLDS/hlds/cstrike"
BUILT_PLUGIN="$ROOT_DIR/build/native/reze_mm_i386.so"
SOURCE_PLUGIN="$SOURCE_CSTRIKE/addons/reze/dlls/reze_mm_i386.so"

missing=()
[[ -x "$SOURCE_HLDS/hlds/hlds_run" ]] || missing+=("HLDS launcher $SOURCE_HLDS/hlds/hlds_run")
[[ -f "$SOURCE_CSTRIKE/maps/de_dust2.bsp" ]] || missing+=("stock map $SOURCE_CSTRIKE/maps/de_dust2.bsp")
[[ -f "$SOURCE_CSTRIKE/addons/metamod/metamod_i386.so" ]] ||
    missing+=("Metamod-R $SOURCE_CSTRIKE/addons/metamod/metamod_i386.so")
[[ -f "$SOURCE_CSTRIKE/addons/yapb/bin/yapb.so" ]] || missing+=("YaPB plugin $SOURCE_CSTRIKE/addons/yapb/bin/yapb.so")
[[ -f "$BUILT_PLUGIN" || -f "$SOURCE_PLUGIN" ]] ||
    missing+=("ReZE binary (run scripts/build-native.sh or deploy build/native/reze_mm_i386.so)")
for tool in curl python3 rsync; do
    command -v "$tool" >/dev/null 2>&1 || missing+=("command $tool")
done
if (( ${#missing[@]} > 0 )); then
    echo "[bridge-test] ERROR: prerequisites unavailable:" >&2
    printf '  - %s\n' "${missing[@]}" >&2
    echo "[bridge-test] Set HLDS_SOURCE_ROOT to a disposable/readable runtime root containing hlds/cstrike." >&2
    exit 2
fi

if [[ -z "$FASTDL_PORT" ]]; then
    FASTDL_PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')"
fi
if [[ "$FASTDL_PORT" == "$GAME_PORT" ]]; then
    echo "[bridge-test] ERROR: HTTP and game ports must differ." >&2
    exit 2
fi

# Stage the disposable root under tests/.tmp (already gitignored) instead of
# cluttering the repository root.
mkdir -p "$ROOT_DIR/tests/.tmp"
WORK_DIR="$ROOT_DIR/tests/.tmp/fastdl-bridge-test-$$"
if ! mkdir "$WORK_DIR"; then
    echo "[bridge-test] ERROR: disposable root already exists: $WORK_DIR" >&2
    exit 2
fi
TEST_HLDS="$WORK_DIR/runtime"
TEST_CSTRIKE="$TEST_HLDS/hlds/cstrike"
STDIN_FIFO="$WORK_DIR/hlds.stdin"
HLDS_LOG="$WORK_DIR/hlds.log"
FASTDL_LOG="$WORK_DIR/fastdl.log"
SERVER_PID=""
SIDECAR_PID=""
FD3_OPEN=0
TEST_OK=0

terminate_group() {
    local pid="$1"
    [[ -n "$pid" ]] || return 0
    if kill -0 "$pid" 2>/dev/null; then
        kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
        for _ in {1..20}; do
            kill -0 "$pid" 2>/dev/null || break
            sleep 0.1
        done
        if kill -0 "$pid" 2>/dev/null; then
            kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
        fi
    fi
}

cleanup() {
    if [[ $FD3_OPEN -eq 1 ]]; then
        exec 3>&- 2>/dev/null || true
        FD3_OPEN=0
    fi
    terminate_group "$SERVER_PID"
    terminate_group "$SIDECAR_PID"
    [[ -z "$SERVER_PID" ]] || wait "$SERVER_PID" 2>/dev/null || true
    [[ -z "$SIDECAR_PID" ]] || wait "$SIDECAR_PID" 2>/dev/null || true

    if [[ $TEST_OK -eq 1 && "$KEEP_TEST_ROOT" != "1" ]]; then
        rm -rf "$WORK_DIR"
    else
        echo "[bridge-test] Logs and disposable runtime preserved at: $WORK_DIR" >&2
    fi
}
trap cleanup EXIT
trap 'echo "[bridge-test] Interrupted." >&2; exit 130' INT TERM

echo "[bridge-test] Copying HLDS runtime to disposable root..."
mkdir -p "$TEST_HLDS/hlds"
rsync -aL \
    --exclude '/cstrike/addons/reze/data/' \
    --exclude '/cstrike/addons/reze/logs/' \
    --exclude '/cstrike/logs/' \
    "$SOURCE_HLDS/hlds/" "$TEST_HLDS/hlds/"

REZE_DIR="$TEST_CSTRIKE/addons/reze"
rm -rf "$REZE_DIR"
mkdir -p "$REZE_DIR/configs" "$REZE_DIR/scripts" "$REZE_DIR/dlls"
rsync -a "$ROOT_DIR/configs/reze/" "$REZE_DIR/configs/"
rsync -a "$ROOT_DIR/native/scripts/" "$REZE_DIR/scripts/"
cp "$SCRIPT_DIR/fastdl_bridge_fixture.js" "$REZE_DIR/scripts/tests/fastdl_bridge_fixture.js"
cat >> "$REZE_DIR/scripts/main.js" <<'EOF'

const { registerFastdlBridgeFixture } =
  await import("./tests/fastdl_bridge_fixture.js");
registerFastdlBridgeFixture();
EOF

if [[ -f "$BUILT_PLUGIN" ]]; then
    cp "$BUILT_PLUGIN" "$REZE_DIR/dlls/reze_mm_i386.so"
else
    cp "$SOURCE_PLUGIN" "$REZE_DIR/dlls/reze_mm_i386.so"
fi

TEST_PLUGINS_REL="addons/metamod/plugins-fastdl-bridge-test.ini"
cat > "$TEST_CSTRIKE/$TEST_PLUGINS_REL" <<'EOF'
; Disposable FastDL integration-test plugin list
linux addons/reze/dlls/reze_mm_i386.so
linux addons/yapb/bin/yapb.so
EOF

mkfifo "$STDIN_FIFO"
: > "$HLDS_LOG"
: > "$FASTDL_LOG"

start_isolated_group() {
    python3 -c \
        'import os,sys; os.setsid(); os.execvpe(sys.argv[1], sys.argv[1:], os.environ)' \
        "$@"
}

BASE_URL="http://127.0.0.1:$FASTDL_PORT"
echo "[bridge-test] Starting FastDL at $BASE_URL..."
start_isolated_group python3 -B "$ROOT_DIR/scripts/fastdl.py" \
    --bind 127.0.0.1 \
    --port "$FASTDL_PORT" \
    --cstrike-dir "$TEST_CSTRIKE" \
    > "$FASTDL_LOG" 2>&1 &
SIDECAR_PID=$!

wait_for_http() {
    local attempts=100
    while (( attempts > 0 )); do
        if curl -fsS --max-time 1 "$BASE_URL/healthz" >/dev/null 2>&1 &&
           kill -0 "$SIDECAR_PID" 2>/dev/null; then
            return 0
        fi
        kill -0 "$SIDECAR_PID" 2>/dev/null || return 1
        attempts=$((attempts - 1))
        sleep 0.1
    done
    return 1
}

if ! wait_for_http; then
    echo "[bridge-test] ERROR: FastDL failed its health check." >&2
    cat "$FASTDL_LOG" >&2
    exit 1
fi

echo "[bridge-test] Starting disposable HLDS on UDP $GAME_PORT..."
start_isolated_group env \
    REZE_HLDS_ROOT="$TEST_HLDS" \
    PORT="$GAME_PORT" \
    MAP=de_dust2 \
    MAXPLAYERS=8 \
    TICRATE=1000 \
    FASTDL=0 \
    HLDS_LOG_ON=1 \
    "$START_SH" \
    +localinfo mm_pluginsfile "$TEST_PLUGINS_REL" \
    < "$STDIN_FIFO" > "$HLDS_LOG" 2>&1 &
SERVER_PID=$!
exec 3>"$STDIN_FIFO"
FD3_OPEN=1

wait_for_log() {
    local pattern="$1"
    local seconds="$2"
    local deadline=$(( $(date +%s) + seconds ))
    while (( $(date +%s) < deadline )); do
        tr -d '\r' < "$HLDS_LOG" | grep -Eq -- "$pattern" && return 0
        kill -0 "$SERVER_PID" 2>/dev/null || return 1
        sleep 0.2
    done
    return 1
}

if ! wait_for_log "Log file started" 30; then
    echo "[bridge-test] ERROR: HLDS did not finish booting." >&2
    tail -n 80 "$HLDS_LOG" >&2
    exit 1
fi
printf 'reze_bot_quota 1\n' >&3
if ! wait_for_log "entered the game" 25; then
    echo "[bridge-test] ERROR: YaPB did not connect a player." >&2
    tail -n 80 "$HLDS_LOG" >&2
    exit 1
fi
sleep 1
printf 'reze_fastdl_bridge_fixture\n' >&3
if ! wait_for_log "\\[REZE_FASTDL_BRIDGE\\] TOKEN [a-fA-F0-9]{32}" 10; then
    echo "[bridge-test] ERROR: QuickJS did not create the RPG web session." >&2
    tail -n 100 "$HLDS_LOG" >&2
    exit 1
fi

fixture_line="$(tr -d '\r' < "$HLDS_LOG" |
    grep -E '\[REZE_FASTDL_BRIDGE\] TOKEN [a-fA-F0-9]{32}' | tail -n 1)"
TOKEN="$(printf '%s\n' "$fixture_line" | awk '{for (i=1;i<=NF;i++) if ($i=="TOKEN") print $(i+1)}')"
PLAYER_ID="$(printf '%s\n' "$fixture_line" | awk '{for (i=1;i<=NF;i++) if ($i=="PLAYER") print $(i+1)}')"
if [[ ! "$TOKEN" =~ ^[a-fA-F0-9]{32}$ || ! "$PLAYER_ID" =~ ^[0-9]+$ ]]; then
    echo "[bridge-test] ERROR: could not parse the QuickJS fixture marker." >&2
    exit 1
fi

SESSION_FILE="$TEST_CSTRIKE/addons/reze/data/rpg_bridge/sessions/$TOKEN.json"
if [[ ! -f "$SESSION_FILE" ]]; then
    echo "[bridge-test] ERROR: QuickJS session file was not written." >&2
    exit 1
fi

STATE_STATUS="$(
    curl -sS -o "$WORK_DIR/state.json" -w '%{http_code}' \
        -H "Authorization: Bearer $TOKEN" \
        "$BASE_URL/api/rpg/state"
)"
[[ "$STATE_STATUS" == "200" ]] || {
    echo "[bridge-test] ERROR: state endpoint returned $STATE_STATUS." >&2
    cat "$WORK_DIR/state.json" >&2
    exit 1
}

INITIAL_EXPIRES="$(
    python3 - "$SESSION_FILE" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as fh:
    print(int(json.load(fh)["expiresAt"]))
PY
)"
sleep 1
ACTION_STATUS="$(
    curl -sS -o "$WORK_DIR/action.json" -w '%{http_code}' \
        -H 'Content-Type: application/json' \
        -H "Origin: $BASE_URL" \
        --data "{\"token\":\"$TOKEN\",\"action\":\"refresh\"}" \
        "$BASE_URL/api/rpg/action"
)"
[[ "$ACTION_STATUS" == "200" ]] || {
    echo "[bridge-test] ERROR: refresh action returned $ACTION_STATUS." >&2
    cat "$WORK_DIR/action.json" >&2
    exit 1
}

python3 - \
    "$WORK_DIR/state.json" \
    "$WORK_DIR/action.json" \
    "$SESSION_FILE" \
    "$PLAYER_ID" \
    "$INITIAL_EXPIRES" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as fh:
    state = json.load(fh)
with open(sys.argv[2], encoding="utf-8") as fh:
    action = json.load(fh)
with open(sys.argv[3], encoding="utf-8") as fh:
    refreshed_session = json.load(fh)
player_id = int(sys.argv[4])
initial_expires = int(sys.argv[5])

assert state.get("ok") is True, state
assert state.get("snapshot", {}).get("playerId") == player_id, state
assert action.get("ok") is True, action
assert action.get("reason") == "refreshed", action
snapshot = action.get("snapshot") or {}
assert snapshot.get("playerId") == player_id, action
assert snapshot.get("profile", {}).get("profileId") == "fastdl_bridge_integration", action
assert refreshed_session.get("expiresAt", 0) > initial_expires, refreshed_session
profile = snapshot.get("profile") or {}
assert "salt" not in profile and "passHash" not in profile and "tokenHashes" not in profile
PY

BRIDGE_DIR="$TEST_CSTRIKE/addons/reze/data/rpg_bridge"
if find "$BRIDGE_DIR" -maxdepth 1 -type f \( -name 'req_*.json' -o -name 'res_*.json' \) | grep -q .; then
    echo "[bridge-test] ERROR: bridge request/response files were not consumed and cleaned." >&2
    find "$BRIDGE_DIR" -maxdepth 1 -type f \( -name 'req_*.json' -o -name 'res_*.json' \) -print >&2
    exit 1
fi

EXPIRED_TOKEN="eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
python3 - "$BRIDGE_DIR/sessions/$EXPIRED_TOKEN.json" "$EXPIRED_TOKEN" "$PLAYER_ID" <<'PY'
import json
import sys

path, token, player_id = sys.argv[1], sys.argv[2], int(sys.argv[3])
with open(path, "w", encoding="utf-8") as fh:
    json.dump({
        "token": token,
        "playerId": player_id,
        "profileId": "fastdl_bridge_integration",
        "expiresAt": 0,
        "snapshot": None,
    }, fh)
PY

EXPIRED_STATUS="$(
    curl -sS -o "$WORK_DIR/expired.json" -w '%{http_code}' \
        -H 'Content-Type: application/json' \
        --data "{\"token\":\"$EXPIRED_TOKEN\",\"action\":\"refresh\"}" \
        "$BASE_URL/api/rpg/action"
)"
[[ "$EXPIRED_STATUS" == "401" ]] || {
    echo "[bridge-test] ERROR: expired session returned $EXPIRED_STATUS." >&2
    cat "$WORK_DIR/expired.json" >&2
    exit 1
}
python3 - "$WORK_DIR/expired.json" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as fh:
    response = json.load(fh)
assert response.get("ok") is False, response
assert response.get("reason") == "invalid_or_expired_session", response
PY

INVALID_TOKEN="dddddddddddddddddddddddddddddddd"
INVALID_STATUS="$(
    curl -sS -o "$WORK_DIR/invalid.json" -w '%{http_code}' \
        -H 'Content-Type: application/json' \
        --data "{\"token\":\"$INVALID_TOKEN\",\"action\":\"refresh\"}" \
        "$BASE_URL/api/rpg/action"
)"
[[ "$INVALID_STATUS" == "401" ]] || {
    echo "[bridge-test] ERROR: invalid session returned $INVALID_STATUS." >&2
    exit 1
}

echo "[bridge-test] PASS: HTTP -> req -> live QuickJS -> RPG refresh -> res -> HTTP"
echo "[bridge-test] PASS: state snapshot and invalid/expired session rejection"

printf 'quit\n' >&3
exec 3>&-
FD3_OPEN=0
SERVER_SHUTDOWN_DEADLINE=$(( $(date +%s) + 10 ))
while kill -0 "$SERVER_PID" 2>/dev/null; do
    if (( $(date +%s) >= SERVER_SHUTDOWN_DEADLINE )); then
        echo "[bridge-test] ERROR: HLDS did not stop after quit." >&2
        exit 1
    fi
    sleep 0.2
done
wait "$SERVER_PID" 2>/dev/null || true
SERVER_PID=""
TEST_OK=1
