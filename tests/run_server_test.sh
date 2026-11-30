#!/usr/bin/env bash
# ReZE Automated Server Test Harness
# Boots ./start.sh on an isolated port, executes a test scenario (or ad-hoc commands),
# captures server stdout + AMXX log/error/perflog deltas, and evaluates assertions.
#
# NOTE (v1.0.0 checklist §4): a live FastDL<->HLDS RPG bridge scenario
# (tests/reze_fastdl_bridge.scenario) is NOT implementable with the current
# scenario DSL. The harness can only send console CMDs and grep the server's
# stdout — it has no HTTP client directive, and a bridge test would need to
# curl the sidecar's /api/rpg/state, drive web_base_url.txt / req_*.json /
# res_*.json round-trips, and manage the FastDL sidecar lifecycle (start.sh
# launches it via FASTDL=1 on the shared FASTDL port) on an isolated port.
# The extracted-tarball FastDL boot + /healthz + /rpg endpoints are covered by
# the CI `package-smoke` job instead (it curls 127.0.0.1:18080 after extracting
# reze-native-*.tar.gz into a temp hlds/cstrike/).
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
START_SH="$ROOT_DIR/start.sh"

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
AMXX_LOGS_DIR="$HLDS_ROOT/hlds/cstrike/addons/amxmodx/logs"
AMXX_CONFIGS_DIR="$HLDS_ROOT/hlds/cstrike/addons/amxmodx/configs"
METAMOD_DIR="$HLDS_ROOT/hlds/cstrike/addons/metamod"
TEMP_PLUGINS_INI=""
TEMP_METAMOD_INI=""
TEMP_METAMOD_REL=""

# Defaults (overridable via env, scenario directives, or CLI flags)
PORT="${PORT:-27099}"
CLI_MAP=""
SCENARIO_MAP=""
DEFAULT_MAP="${MAP:-de_dust2}"
CLI_TIMEOUT=""
SCENARIO_TIMEOUT=""
DEFAULT_TIMEOUT="${TIMEOUT:-60}"
CLI_PERF_MS=""
SCENARIO_PERF_MS=""
DEFAULT_PERF_MS="${PERFLOG_MAX_MS:-1.0}"
MAXPLAYERS="${MAXPLAYERS:-32}"
TICRATE="${TICRATE:-1000}"
LOG_DIR=""
KEEP_LOGS=0
VERBOSE=0
SCENARIO_FILE=""
METAMOD_REPLACE=0
declare -a ADHOC_CMDS=()
declare -a EXTRA_PLUGINS=()
declare -a EXTRA_METAMOD=()

usage() {
    cat <<'EOF'
Usage: tests/run_server_test.sh [options] [scenario_file]

Options:
  --port <port>        Server UDP port (default: 27099, env: PORT)
  --map <map>          Map to load (overrides scenario MAP, default: de_dust2)
  --timeout <sec>      Overall test timeout in seconds (default: 60)
  --perf-ms <ms>       Fail on amx_perflog_ms spikes >= <ms> (0 to warn only; default: 1.0)
  --log-dir <dir>      Copy captured stdout and AMXX log deltas into <dir>
  --keep-logs          Keep temporary working directory even when test passes
  --load-plugin <spec> Temporarily load an extra AMXX plugin via plugins-reze-test.ini
  --load-metamod <so>  Temporarily load a Metamod plugin via +localinfo mm_pluginsfile
  --metamod-replace    Use ONLY LOAD_METAMOD plugins (do not merge production plugins.ini)
  --cmd <command>      Add an ad-hoc console command (repeatable, when no scenario file is given)
  -v, --verbose        Print commands as they are sent and extra diagnostics
  -h, --help           Show this help message

Scenario Directives:
  MAP <mapname>
  TIMEOUT <seconds>
  PERFLOG_MAX_MS <float>
  LOAD_PLUGIN <plugin.amxx [debug]>
  LOAD_METAMOD <[linux] addons/.../plugin.so>
  METAMOD_REPLACE                 Load ONLY LOAD_METAMOD plugins (standalone / zero AMXX)
  WAIT_FOR <ere_regex> [timeout_sec]
  SLEEP <seconds>
  CMD <console command>
  EXPECT <ere_regex>
  EXPECT_NOT <ere_regex>
  EXPECT_PASS <ere_regex>         Matches "[REZE_TEST] PASS:.*<regex>"
  REQUIRE_PASS_COUNT <n>          Requires at least <n> "[REZE_TEST] PASS:" lines
  EXPECT_NATIVE_PASS <ere_regex>  Matches "[REZE_NATIVE_TEST] PASS:.*<regex>"
  REQUIRE_NATIVE_PASS_COUNT <n>   Requires at least <n> "[REZE_NATIVE_TEST] PASS:" lines
  ALLOW_PERFLOG <ere_regex>       Ignore matching perflog line(s)
  ALLOW_JS_ERROR <ere_regex>      Ignore matching "[ReZE-JS ERROR]" line(s)
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --port)        PORT="$2"; shift 2 ;;
        --map)         CLI_MAP="$2"; shift 2 ;;
        --timeout)     CLI_TIMEOUT="$2"; shift 2 ;;
        --perf-ms)     CLI_PERF_MS="$2"; shift 2 ;;
        --log-dir)     LOG_DIR="$2"; shift 2 ;;
        --keep-logs)   KEEP_LOGS=1; shift ;;
        --load-plugin)     EXTRA_PLUGINS+=("$2"); shift 2 ;;
        --load-metamod)    EXTRA_METAMOD+=("$2"); shift 2 ;;
        --metamod-replace) METAMOD_REPLACE=1; shift ;;
        --cmd)             ADHOC_CMDS+=("$2"); shift 2 ;;
        -v|--verbose)  VERBOSE=1; shift ;;
        -h|--help)     usage; exit 0 ;;
        -*)            echo "ERROR: Unknown option: $1" >&2; usage >&2; exit 2 ;;
        *)
            if [[ -n "$SCENARIO_FILE" ]]; then
                echo "ERROR: Multiple scenario files specified: $SCENARIO_FILE and $1" >&2
                exit 2
            fi
            SCENARIO_FILE="$1"
            shift
            ;;
    esac
done

# Safety guard: automated tests must never run against the live server port.
if [[ "$PORT" == "27015" ]]; then
    echo "[harness] ERROR: refusing to run tests on live port 27015 (use default 27099)." >&2
    exit 2
fi

if [[ -z "$SCENARIO_FILE" && ${#ADHOC_CMDS[@]} -eq 0 ]]; then
    echo "ERROR: Provide a scenario file or at least one --cmd." >&2
    usage >&2
    exit 2
fi

if [[ -n "$SCENARIO_FILE" && ! -f "$SCENARIO_FILE" ]]; then
    echo "ERROR: Scenario file not found: $SCENARIO_FILE" >&2
    exit 2
fi

if [[ ! -x "$START_SH" ]]; then
    echo "ERROR: Server launcher not found or not executable: $START_SH" >&2
    exit 2
fi

# Parse scenario into action queue and assertion lists
declare -a ACTIONS=()
declare -a EXPECTS=()
declare -a EXPECT_NOTS=()
declare -a EXPECT_PASSES=()
declare -a EXPECT_NATIVE_PASSES=()
declare -a ALLOW_PERFLOGS=()
declare -a ALLOW_JS_ERRORS=()
REQUIRE_PASS_COUNT=0
REQUIRE_NATIVE_PASS_COUNT=0
SCENARIO_HAS_QUIT=0

if [[ -n "$SCENARIO_FILE" ]]; then
    line_no=0
    while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
        line_no=$((line_no + 1))
        # Strip trailing CR and leading/trailing whitespace
        line="${raw_line%$'\r'}"
        line="${line#"${line%%[![:space:]]*}"}"
        line="${line%"${line##*[![:space:]]}"}"
        [[ -z "$line" || "$line" == \#* ]] && continue

        directive="${line%%[[:space:]]*}"
        if [[ "$line" == "$directive" ]]; then
            arg=""
        else
            arg="${line#"$directive"}"
            arg="${arg#"${arg%%[![:space:]]*}"}"
        fi

        case "$directive" in
            MAP)                SCENARIO_MAP="$arg" ;;
            TIMEOUT)            SCENARIO_TIMEOUT="$arg" ;;
            PERFLOG_MAX_MS)     SCENARIO_PERF_MS="$arg" ;;
            LOAD_PLUGIN)               EXTRA_PLUGINS+=("$arg") ;;
            LOAD_METAMOD)              EXTRA_METAMOD+=("$arg") ;;
            METAMOD_REPLACE|ONLY_METAMOD) METAMOD_REPLACE=1 ;;
            WAIT_FOR|SLEEP|CMD)
                ACTIONS+=("${directive}"$'\t'"${arg}")
                if [[ "$directive" == "CMD" && "$arg" == "quit" ]]; then
                    SCENARIO_HAS_QUIT=1
                fi
                ;;
            EXPECT)                    EXPECTS+=("$arg") ;;
            EXPECT_NOT)                EXPECT_NOTS+=("$arg") ;;
            EXPECT_PASS)               EXPECT_PASSES+=("$arg") ;;
            REQUIRE_PASS_COUNT)        REQUIRE_PASS_COUNT="$arg" ;;
            EXPECT_NATIVE_PASS)        EXPECT_NATIVE_PASSES+=("$arg") ;;
            REQUIRE_NATIVE_PASS_COUNT) REQUIRE_NATIVE_PASS_COUNT="$arg" ;;
            ALLOW_PERFLOG)             ALLOW_PERFLOGS+=("$arg") ;;
            ALLOW_JS_ERROR)            ALLOW_JS_ERRORS+=("$arg") ;;
            *)
                echo "ERROR: Unknown directive '$directive' at $SCENARIO_FILE:$line_no" >&2
                exit 2
                ;;
        esac
    done < "$SCENARIO_FILE"
else
    ACTIONS+=("WAIT_FOR"$'\t'"Executing AMX Mod X Configuration File 20")
    ACTIONS+=("SLEEP"$'\t'"1")
    for c in "${ADHOC_CMDS[@]}"; do
        ACTIONS+=("CMD"$'\t'"$c")
        ACTIONS+=("SLEEP"$'\t'"1")
        [[ "$c" == "quit" ]] && SCENARIO_HAS_QUIT=1
    done
fi

EFFECTIVE_MAP="${CLI_MAP:-${SCENARIO_MAP:-$DEFAULT_MAP}}"
EFFECTIVE_TIMEOUT="${CLI_TIMEOUT:-${SCENARIO_TIMEOUT:-$DEFAULT_TIMEOUT}}"
EFFECTIVE_PERF_MS="${CLI_PERF_MS:-${SCENARIO_PERF_MS:-$DEFAULT_PERF_MS}}"

WORK_DIR="$(mktemp -d -t reze-test.XXXXXX)"
FIFO="$WORK_DIR/stdin.fifo"
STDOUT_RAW="$WORK_DIR/stdout_raw.log"
STDOUT_CLEAN="$WORK_DIR/stdout.log"
AMXX_DELTA="$WORK_DIR/amxx_delta.log"
AMXX_ERROR_DELTA="$WORK_DIR/amxx_error_delta.log"
mkfifo "$FIFO"
: > "$STDOUT_RAW"
: > "$AMXX_DELTA"
: > "$AMXX_ERROR_DELTA"

SERVER_PID=""
SERVER_PGID=""
FD3_OPEN=0
TEST_FAILED=0

kill_server_group() {
    if [[ -n "$SERVER_PGID" ]]; then
        kill -TERM -- "-$SERVER_PGID" 2>/dev/null || true
        sleep 1
        kill -KILL -- "-$SERVER_PGID" 2>/dev/null || true
    elif [[ -n "$SERVER_PID" ]]; then
        kill -TERM "$SERVER_PID" 2>/dev/null || true
        sleep 1
        kill -KILL "$SERVER_PID" 2>/dev/null || true
    fi
}

cleanup() {
    if [[ $FD3_OPEN -eq 1 ]]; then
        exec 3>&- 2>/dev/null || true
        FD3_OPEN=0
    fi
    if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
        kill_server_group
        wait "$SERVER_PID" 2>/dev/null || true
    fi
    if [[ -n "$TEMP_PLUGINS_INI" && -f "$TEMP_PLUGINS_INI" ]]; then
        rm -f "$TEMP_PLUGINS_INI"
    fi
    if [[ -n "$TEMP_METAMOD_INI" && -f "$TEMP_METAMOD_INI" ]]; then
        rm -f "$TEMP_METAMOD_INI"
    fi
    if [[ -n "$LOG_DIR" ]]; then
        mkdir -p "$LOG_DIR"
        cp -f "$STDOUT_CLEAN" "$LOG_DIR/stdout.log" 2>/dev/null || cp -f "$STDOUT_RAW" "$LOG_DIR/stdout.log" 2>/dev/null || true
        cp -f "$AMXX_DELTA" "$LOG_DIR/amxx_delta.log" 2>/dev/null || true
        cp -f "$AMXX_ERROR_DELTA" "$LOG_DIR/amxx_error_delta.log" 2>/dev/null || true
    fi
    if [[ $TEST_FAILED -ne 0 || $KEEP_LOGS -eq 1 ]]; then
        echo "[harness] Logs preserved at: $WORK_DIR"
    else
        rm -rf "$WORK_DIR"
    fi
}
trap cleanup EXIT
trap 'echo "[harness] Interrupted; shutting down server..." >&2; TEST_FAILED=1; exit 130' INT TERM

# Snapshot existing AMXX log sizes before boot so we inspect ONLY deltas from this run
declare -A LOG_OFFSETS=()
if [[ -d "$AMXX_LOGS_DIR" ]]; then
    shopt -s nullglob
    for f in "$AMXX_LOGS_DIR"/*.log; do
        LOG_OFFSETS["$f"]="$(stat -c%s "$f" 2>/dev/null || echo 0)"
    done
    shopt -u nullglob
fi

SCENARIO_LABEL="${SCENARIO_FILE:-ad-hoc}"
echo "=== ReZE Server Test: $SCENARIO_LABEL ==="
echo "[harness] map=$EFFECTIVE_MAP port=$PORT timeout=${EFFECTIVE_TIMEOUT}s perf_max=${EFFECTIVE_PERF_MS}ms"

if (( ${#EXTRA_PLUGINS[@]} > 0 )); then
    TEMP_PLUGINS_INI="$AMXX_CONFIGS_DIR/plugins-reze-test.ini"
    {
        echo "; Temporary test plugins managed by tests/run_server_test.sh"
        printf '%s\n' "${EXTRA_PLUGINS[@]}"
    } > "$TEMP_PLUGINS_INI"
    echo "[harness] temporary plugins ini: $TEMP_PLUGINS_INI (${#EXTRA_PLUGINS[@]} plugin(s))"
fi

declare -a START_EXTRA_ARGS=()
if (( ${#EXTRA_METAMOD[@]} > 0 || METAMOD_REPLACE == 1 )); then
    TEMP_METAMOD_REL="addons/metamod/plugins-reze-test-$$.ini"
    TEMP_METAMOD_INI="$HLDS_ROOT/hlds/cstrike/$TEMP_METAMOD_REL"
    {
        echo "; Temporary Metamod plugins list managed by tests/run_server_test.sh (production plugins.ini untouched)"
        if [[ $METAMOD_REPLACE -eq 0 && -f "$METAMOD_DIR/plugins.ini" ]]; then
            cat "$METAMOD_DIR/plugins.ini"
            echo ""
        fi
        for mm_spec in "${EXTRA_METAMOD[@]}"; do
            if [[ "$mm_spec" == linux\ * || "$mm_spec" == win32\ * ]]; then
                mm_line="$mm_spec"
                mm_path="${mm_spec#* }"
            else
                mm_line="linux $mm_spec"
                mm_path="$mm_spec"
            fi
            if [[ $METAMOD_REPLACE -eq 1 || ! -f "$METAMOD_DIR/plugins.ini" ]] || ! grep -Fq "$mm_path" "$METAMOD_DIR/plugins.ini"; then
                echo "$mm_line"
            fi
        done
    } > "$TEMP_METAMOD_INI"
    START_EXTRA_ARGS+=(+localinfo mm_pluginsfile "$TEMP_METAMOD_REL")
    if [[ $METAMOD_REPLACE -eq 1 ]]; then
        echo "[harness] standalone metamod ini: $TEMP_METAMOD_REL (${#EXTRA_METAMOD[@]} plugin(s); zero AMXX, production plugins.ini untouched)"
    else
        echo "[harness] temporary metamod ini: $TEMP_METAMOD_REL (${#EXTRA_METAMOD[@]} extra plugin(s); production plugins.ini untouched)"
    fi
fi

START_EPOCH="$(date +%s)"
DEADLINE=$((START_EPOCH + EFFECTIVE_TIMEOUT))

# Start server in its own session/process group so cleanup can never orphan hlds_linux
if command -v setsid >/dev/null 2>&1; then
    setsid env REZE_HLDS_ROOT="$HLDS_ROOT" PORT="$PORT" MAP="$EFFECTIVE_MAP" MAXPLAYERS="$MAXPLAYERS" TICRATE="$TICRATE" FASTDL="${FASTDL:-0}" HLDS_LOG_ON=1 \
        "$START_SH" "${START_EXTRA_ARGS[@]}" < "$FIFO" > "$STDOUT_RAW" 2>&1 &
    SERVER_PID=$!
    SERVER_PGID="$SERVER_PID"
else
    env REZE_HLDS_ROOT="$HLDS_ROOT" PORT="$PORT" MAP="$EFFECTIVE_MAP" MAXPLAYERS="$MAXPLAYERS" TICRATE="$TICRATE" FASTDL="${FASTDL:-0}" HLDS_LOG_ON=1 \
        "$START_SH" "${START_EXTRA_ARGS[@]}" < "$FIFO" > "$STDOUT_RAW" 2>&1 &
    SERVER_PID=$!
fi

# Open write end of FIFO (unblocks server's read open and keeps stdin alive)
exec 3>"$FIFO"
FD3_OPEN=1

TIMED_OUT=0
EARLY_EXIT=0

wait_for_pattern() {
    local pattern="$1"
    local step_timeout="$2"
    local step_deadline=$(( $(date +%s) + step_timeout ))
    if (( step_deadline > DEADLINE )); then
        step_deadline=$DEADLINE
    fi
    [[ $VERBOSE -eq 1 ]] && echo "[harness] WAIT_FOR /$pattern/ (max ${step_timeout}s)"
    while true; do
        if tr -d '\r' < "$STDOUT_RAW" | grep -Eq -- "$pattern"; then
            return 0
        fi
        if ! kill -0 "$SERVER_PID" 2>/dev/null; then
            EARLY_EXIT=1
            echo "[harness] WARN: Server exited while waiting for /$pattern/" >&2
            return 1
        fi
        local now
        now="$(date +%s)"
        if (( now >= step_deadline )); then
            echo "[harness] WARN: Timed out waiting for /$pattern/" >&2
            if (( now >= DEADLINE )); then
                TIMED_OUT=1
            fi
            return 1
        fi
        sleep 0.2
    done
}

sleep_checked() {
    local duration="$1"
    [[ $VERBOSE -eq 1 ]] && echo "[harness] SLEEP ${duration}s"
    # Break long sleeps into 0.5s increments so we detect early exit or overall deadline promptly
    local remaining_ms
    remaining_ms="$(awk -v d="$duration" 'BEGIN { printf "%d", (d * 1000) + 0.5 }')"
    while (( remaining_ms > 0 )); do
        if ! kill -0 "$SERVER_PID" 2>/dev/null; then
            EARLY_EXIT=1
            return 1
        fi
        if (( $(date +%s) >= DEADLINE )); then
            TIMED_OUT=1
            return 1
        fi
        if (( remaining_ms >= 500 )); then
            sleep 0.5
            remaining_ms=$((remaining_ms - 500))
        else
            local frac
            frac="$(awk -v ms="$remaining_ms" 'BEGIN { printf "%.3f", ms / 1000.0 }')"
            sleep "$frac"
            remaining_ms=0
        fi
    done
    return 0
}

send_cmd() {
    local cmd="$1"
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
        EARLY_EXIT=1
        return 1
    fi
    [[ $VERBOSE -eq 1 ]] && echo "[harness] >>> $cmd"
    printf '%s\n' "$cmd" >&3 || true
    return 0
}

# Execute scenario actions
WAIT_FAILURES=0
for entry in "${ACTIONS[@]}"; do
    directive="${entry%%$'\t'*}"
    arg="${entry#*$'\t'}"
    case "$directive" in
        WAIT_FOR)
            # Optional trailing integer timeout: "WAIT_FOR <regex> <seconds>"
            step_to=20
            pattern="$arg"
            if [[ "$arg" =~ ^(.+)[[:space:]]+([0-9]+)$ ]]; then
                pattern="${BASH_REMATCH[1]}"
                step_to="${BASH_REMATCH[2]}"
            fi
            if ! wait_for_pattern "$pattern" "$step_to"; then
                WAIT_FAILURES=$((WAIT_FAILURES + 1))
                [[ $TIMED_OUT -eq 1 || $EARLY_EXIT -eq 1 ]] && break
            fi
            ;;
        SLEEP)
            if ! sleep_checked "$arg"; then
                break
            fi
            ;;
        CMD)
            if ! send_cmd "$arg"; then
                break
            fi
            ;;
    esac
done

# Ensure server receives quit if still running
if kill -0 "$SERVER_PID" 2>/dev/null; then
    if [[ $SCENARIO_HAS_QUIT -eq 0 ]]; then
        send_cmd "quit"
    fi
fi

# Close FIFO write end
if [[ $FD3_OPEN -eq 1 ]]; then
    exec 3>&-
    FD3_OPEN=0
fi

# Wait for clean shutdown (up to 10s after quit, capped by deadline)
SHUTDOWN_DEADLINE=$(( $(date +%s) + 10 ))
if (( SHUTDOWN_DEADLINE > DEADLINE + 5 )); then
    SHUTDOWN_DEADLINE=$((DEADLINE + 5))
fi
while kill -0 "$SERVER_PID" 2>/dev/null; do
    if (( $(date +%s) >= SHUTDOWN_DEADLINE )); then
        TIMED_OUT=1
        echo "[harness] ERROR: Server did not shut down within grace period; terminating process group." >&2
        kill_server_group
        break
    fi
    sleep 0.2
done

SERVER_RC=0
wait "$SERVER_PID" 2>/dev/null || SERVER_RC=$?
SERVER_PID=""
END_EPOCH="$(date +%s)"
ELAPSED=$((END_EPOCH - START_EPOCH))

# Normalize CR/LF in captured stdout
tr -d '\r' < "$STDOUT_RAW" > "$STDOUT_CLEAN"

# Collect AMXX log deltas generated during this test run
if [[ -d "$AMXX_LOGS_DIR" ]]; then
    shopt -s nullglob
    for f in "$AMXX_LOGS_DIR"/*.log; do
        prev="${LOG_OFFSETS[$f]:-0}"
        curr="$(stat -c%s "$f" 2>/dev/null || echo 0)"
        if (( curr > prev )); then
            base="$(basename "$f")"
            if [[ "$base" == error_*.log ]]; then
                tail -c "+$((prev + 1))" "$f" | tr -d '\r' >> "$AMXX_ERROR_DELTA"
            else
                tail -c "+$((prev + 1))" "$f" | tr -d '\r' >> "$AMXX_DELTA"
            fi
        fi
    done
    shopt -u nullglob
fi

# ==============================================================================
# Assertions
# ==============================================================================
declare -a FAILURES=()
PASS_CHECKS=0

check_pass() {
    PASS_CHECKS=$((PASS_CHECKS + 1))
    echo "[PASS] $1"
}

check_fail() {
    FAILURES+=("$1")
    echo "[FAIL] $1" >&2
}

# 1. Clean boot & clean shutdown
# Note: hlds_run's `quit 0` prints "Server Quit" and intentionally ends with `kill -2 $$` (exit 130).
CRASH_REGEX='Server Failed|Segmentation fault|core dumped|Aborted \(core dumped\)|FATAL ERROR|Sys_Error|SZ_GetSpace|ED_Alloc: no free edicts|Assertion .* failed|double free|stack smashing detected|terminate called|\[META\] ERROR: dll: (Failed query|Not loading) plugin'
crash_line="$(grep -Ev '\[META\] ERROR: dll: Not loading plugin .*; already loaded \(status=running\)' "$STDOUT_CLEAN" | grep -Em1 "$CRASH_REGEX" || true)"
if [[ $TIMED_OUT -ne 0 ]]; then
    check_fail "Server timed out (limit=${EFFECTIVE_TIMEOUT}s, elapsed=${ELAPSED}s)"
elif [[ $WAIT_FAILURES -ne 0 ]]; then
    check_fail "$WAIT_FAILURES WAIT_FOR step(s) timed out"
elif ! grep -q "Console initialized\." "$STDOUT_CLEAN"; then
    check_fail "Server failed to initialize console"
elif [[ -n "$crash_line" ]]; then
    check_fail "Server crash/fatal error detected: $crash_line"
elif [[ $SERVER_RC -eq 0 ]] || { [[ $SERVER_RC -eq 130 ]] && grep -q "Server Quit" "$STDOUT_CLEAN"; }; then
    check_pass "Server booted and shut down cleanly (rc=$SERVER_RC, elapsed=${ELAPSED}s)"
else
    check_fail "Unexpected server exit code rc=$SERVER_RC (elapsed=${ELAPSED}s)"
fi

# 2. Zero AMXX runtime errors (skipped in standalone METAMOD_REPLACE mode)
if [[ $METAMOD_REPLACE -eq 1 ]]; then
    check_pass "Standalone native mode (AMXX error_*.log check skipped)"
else
    RUNTIME_ERR_REGEX='Run time error|\[AMXX\] Run time error|Displaying debug trace|Load fails:|Plugin file open error|Invalid plugin|Native ".*" is not bound'
    err_file_lines="$(grep -cve '^[[:space:]]*$' "$AMXX_ERROR_DELTA" || true)"
    runtime_err_matches="$(grep -E "$RUNTIME_ERR_REGEX" "$AMXX_DELTA" "$STDOUT_CLEAN" 2>/dev/null || true)"

    if (( err_file_lines > 0 )) || [[ -n "$runtime_err_matches" ]]; then
        check_fail "AMXX runtime/load errors detected (error_*.log lines=$err_file_lines)"
        if (( err_file_lines > 0 )); then
            echo "--- AMXX error_*.log delta ---" >&2
            cat "$AMXX_ERROR_DELTA" >&2
        fi
        if [[ -n "$runtime_err_matches" ]]; then
            echo "--- AMXX runtime/load error lines ---" >&2
            echo "$runtime_err_matches" >&2
        fi
    else
        check_pass "Zero AMXX runtime errors (error_*.log delta empty, no runtime errors)"
    fi
fi

# 3. Zero failed plugin / module loads
bad_load_matches="$(grep -iE 'bad load|bad file' "$STDOUT_CLEAN" || true)"
# Also catch amxx plugins rows ending in error/stopped/unknown
bad_plugin_rows="$(grep -E '^[[:space:]]*\[[[:space:]]*[0-9]+\][[:space:]]+[0-9]+[[:space:]].+[[:space:]](error|stopped|unknown)[[:space:]]*$' "$STDOUT_CLEAN" || true)"
# Also catch metamod plugin rows with fail/badf status (case-insensitive)
bad_meta_rows="$(grep -iE '^[[:space:]]*\[[[:space:]]*[0-9]+\][[:space:]].+[[:space:]](fail|badf)[[:space:]]' "$STDOUT_CLEAN" || true)"

if [[ -n "$bad_load_matches" || -n "$bad_plugin_rows" || -n "$bad_meta_rows" ]]; then
    check_fail "Failed plugin/module load detected"
    [[ -n "$bad_load_matches" ]] && printf '%s\n' "$bad_load_matches" >&2
    [[ -n "$bad_plugin_rows" ]]  && printf '%s\n' "$bad_plugin_rows" >&2
    [[ -n "$bad_meta_rows" ]]    && printf '%s\n' "$bad_meta_rows" >&2
else
    check_pass "Zero failed plugin/module loads"
fi

# 4. Zero amx_perflog_ms spikes above threshold (skipped in standalone METAMOD_REPLACE mode)
if [[ $METAMOD_REPLACE -eq 1 ]]; then
    check_pass "Standalone native mode (AMXX perflog check skipped)"
else
    perf_raw="$(grep -hE 'performance issue\. Function .+ executed more than [0-9]+(\.[0-9]+)?ms' "$AMXX_DELTA" "$STDOUT_CLEAN" 2>/dev/null | sort -u || true)"
    declare -a PERF_VIOLATIONS=()
    declare -a PERF_WARNINGS=()

    if [[ -n "$perf_raw" ]]; then
        while IFS= read -r pline; do
            [[ -z "$pline" ]] && continue
            allowed=0
            for ap in "${ALLOW_PERFLOGS[@]}"; do
                if printf '%s\n' "$pline" | grep -Eq -- "$ap"; then
                    allowed=1
                    break
                fi
            done
            if [[ $allowed -eq 1 ]]; then
                PERF_WARNINGS+=("[allowed] $pline")
                continue
            fi
            ms_val="$(printf '%s\n' "$pline" | sed -nE 's/.*executed more than ([0-9]+(\.[0-9]+)?)ms.*/\1/p')"
            if [[ "$EFFECTIVE_PERF_MS" == "0" || "$EFFECTIVE_PERF_MS" == "0.0" ]]; then
                PERF_WARNINGS+=("$pline")
            elif [[ -n "$ms_val" ]] && awk -v v="$ms_val" -v max="$EFFECTIVE_PERF_MS" 'BEGIN { exit !(v + 0 >= max + 0) }'; then
                PERF_VIOLATIONS+=("$pline")
            else
                PERF_WARNINGS+=("$pline")
            fi
        done <<< "$perf_raw"
    fi

    if (( ${#PERF_WARNINGS[@]} > 0 )); then
        echo "[INFO] Perflog notes (below threshold or allowlisted):"
        printf '  %s\n' "${PERF_WARNINGS[@]}"
    fi

    if (( ${#PERF_VIOLATIONS[@]} > 0 )); then
        check_fail "${#PERF_VIOLATIONS[@]} amx_perflog_ms spike(s) >= ${EFFECTIVE_PERF_MS}ms"
        echo "--- Slow AMXX functions ---" >&2
        printf '  %s\n' "${PERF_VIOLATIONS[@]}" >&2
    else
        check_pass "Zero amx_perflog_ms spikes >= ${EFFECTIVE_PERF_MS}ms"
    fi
fi

# 5. [REZE_TEST] markers (AMXX self-test; skipped when standalone unless explicitly required)
if [[ $METAMOD_REPLACE -eq 0 || $REQUIRE_PASS_COUNT -gt 0 || ${#EXPECT_PASSES[@]} -gt 0 ]]; then
    reze_fail_lines="$(grep -E '\[REZE_TEST\] FAIL:' "$STDOUT_CLEAN" "$AMXX_DELTA" 2>/dev/null || true)"
    reze_pass_lines="$(grep -E '\[REZE_TEST\] PASS:' "$STDOUT_CLEAN" "$AMXX_DELTA" 2>/dev/null || true)"
    reze_pass_count=0
    if [[ -n "$reze_pass_lines" ]]; then
        reze_pass_count="$(printf '%s\n' "$reze_pass_lines" | wc -l)"
    fi

    if [[ -n "$reze_fail_lines" ]]; then
        check_fail "[REZE_TEST] FAIL marker(s) reported"
        printf '%s\n' "$reze_fail_lines" >&2
    else
        check_pass "Zero [REZE_TEST] FAIL markers (PASS count=$reze_pass_count)"
    fi

    if (( REQUIRE_PASS_COUNT > 0 )); then
        if (( reze_pass_count >= REQUIRE_PASS_COUNT )); then
            check_pass "REQUIRE_PASS_COUNT met ($reze_pass_count >= $REQUIRE_PASS_COUNT)"
        else
            check_fail "REQUIRE_PASS_COUNT not met ($reze_pass_count < $REQUIRE_PASS_COUNT)"
        fi
    fi

    for ep in "${EXPECT_PASSES[@]}"; do
        if printf '%s\n' "$reze_pass_lines" | grep -Eq -- "\[REZE_TEST\] PASS:.*$ep"; then
            check_pass "EXPECT_PASS /$ep/"
        else
            check_fail "Missing EXPECT_PASS /[REZE_TEST] PASS:.*$ep/"
        fi
    done
fi

# 5b. [REZE_NATIVE_TEST] & [ReZE-JS ERROR] markers
native_fail_lines="$(grep -E '\[REZE_NATIVE_TEST\] FAIL:' "$STDOUT_CLEAN" 2>/dev/null || true)"
native_pass_lines="$(grep -E '\[REZE_NATIVE_TEST\] PASS:' "$STDOUT_CLEAN" 2>/dev/null || true)"
native_pass_count=0
if [[ -n "$native_pass_lines" ]]; then
    native_pass_count="$(printf '%s\n' "$native_pass_lines" | wc -l)"
fi

if [[ -n "$native_fail_lines" ]]; then
    check_fail "[REZE_NATIVE_TEST] FAIL marker(s) reported"
    printf '%s\n' "$native_fail_lines" >&2
elif (( REQUIRE_NATIVE_PASS_COUNT > 0 || ${#EXPECT_NATIVE_PASSES[@]} > 0 || native_pass_count > 0 )); then
    check_pass "Zero [REZE_NATIVE_TEST] FAIL markers (PASS count=$native_pass_count)"
fi

js_err_raw="$(grep -E '\[ReZE-JS ERROR\]' "$STDOUT_CLEAN" 2>/dev/null || true)"
declare -a JS_ERR_VIOLATIONS=()
if [[ -n "$js_err_raw" ]]; then
    while IFS= read -r jline; do
        [[ -z "$jline" ]] && continue
        allowed=0
        for aj in "${ALLOW_JS_ERRORS[@]}"; do
            if printf '%s\n' "$jline" | grep -Eq -- "$aj"; then
                allowed=1
                break
            fi
        done
        if [[ $allowed -eq 0 ]]; then
            JS_ERR_VIOLATIONS+=("$jline")
        fi
    done <<< "$js_err_raw"
fi
if (( ${#JS_ERR_VIOLATIONS[@]} > 0 )); then
    check_fail "${#JS_ERR_VIOLATIONS[@]} uncaught [ReZE-JS ERROR] exception(s)"
    printf '  %s\n' "${JS_ERR_VIOLATIONS[@]}" >&2
elif (( ${#EXTRA_METAMOD[@]} > 0 || REQUIRE_NATIVE_PASS_COUNT > 0 || ${#EXPECT_NATIVE_PASSES[@]} > 0 )); then
    check_pass "Zero uncaught [ReZE-JS ERROR] exceptions"
fi

if (( REQUIRE_NATIVE_PASS_COUNT > 0 )); then
    if (( native_pass_count >= REQUIRE_NATIVE_PASS_COUNT )); then
        check_pass "REQUIRE_NATIVE_PASS_COUNT met ($native_pass_count >= $REQUIRE_NATIVE_PASS_COUNT)"
    else
        check_fail "REQUIRE_NATIVE_PASS_COUNT not met ($native_pass_count < $REQUIRE_NATIVE_PASS_COUNT)"
    fi
fi

for ep in "${EXPECT_NATIVE_PASSES[@]}"; do
    if printf '%s\n' "$native_pass_lines" | grep -Eq -- "\[REZE_NATIVE_TEST\] PASS:.*$ep"; then
        check_pass "EXPECT_NATIVE_PASS /$ep/"
    else
        check_fail "Missing EXPECT_NATIVE_PASS /[REZE_NATIVE_TEST] PASS:.*$ep/"
    fi
done

# 6. Scenario EXPECT / EXPECT_NOT assertions
for pat in "${EXPECTS[@]}"; do
    if grep -Eq -- "$pat" "$STDOUT_CLEAN"; then
        check_pass "EXPECT /$pat/"
    else
        check_fail "Missing EXPECT /$pat/"
    fi
done

for pat in "${EXPECT_NOTS[@]}"; do
    if grep -Eq -- "$pat" "$STDOUT_CLEAN"; then
        hit="$(grep -Em1 -- "$pat" "$STDOUT_CLEAN")"
        check_fail "Forbidden EXPECT_NOT /$pat/ matched: $hit"
    else
        check_pass "EXPECT_NOT /$pat/"
    fi
done

# Summary
echo "=== Summary: $PASS_CHECKS passed, ${#FAILURES[@]} failed (elapsed=${ELAPSED}s) ==="
if (( ${#FAILURES[@]} > 0 )); then
    TEST_FAILED=1
    if [[ $VERBOSE -eq 1 ]]; then
        echo "--- Last 40 lines of server stdout ---" >&2
        tail -n 40 "$STDOUT_CLEAN" >&2
    fi
    exit 1
fi

exit 0
