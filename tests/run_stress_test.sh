#!/usr/bin/env bash
# ReZE Native — Automated 32-Player HLDS Stress-Test Harness
#
# Boots ./start.sh on an ISOLATED port via tests/run_server_test.sh with
# tests/reze_stress_32p.scenario, samples the hlds_linux /proc CPU/RSS in the
# background, then runs tests/analyze_stress.py over the captured stdout.
#
# SAFETY: this script refuses to run against the live server port 27015.
set -uo pipefail
export LC_ALL=C

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# Defaults (overridable via env or CLI flags)
PORT="${PORT:-27099}"
MAXPLAYERS="${MAXPLAYERS:-32}"
TICRATE="${TICRATE:-1000}"
SCENARIO="${SCENARIO:-tests/reze_stress_32p.scenario}"
MAP_ARG=""
OUT_MD=""
OUT_JSON=""
LOG_DIR=""
KEEP_LOGS=0
FAIL_ON_BUDGET=0
MAX_JS_AVG_MS=""
MAX_JS_P99_MS=""
VERBOSE=0

usage() {
    cat <<'EOF'
Usage: tests/run_stress_test.sh [options]

Runs the 32-player ReZE Native stress scenario on an isolated port and
analyzes the captured telemetry with tests/analyze_stress.py.

Options:
  --port <port>            Server UDP port (default: 27099, env: PORT). NEVER 27015.
  --map <map>              Override the scenario MAP (default: ze_jurassicpark4)
  --ticrate <rate>         sys_ticrate (default: 1000, env: TICRATE)
  --scenario <file>        Scenario file (default: tests/reze_stress_32p.scenario)
  --out <markdown>         Write the Markdown telemetry report to <markdown>
  --json-out <json>        Write the JSON telemetry summary to <json>
  --log-dir <dir>          Use <dir> for stdout.log + proc_metrics.csv (kept)
  --keep-logs              Keep the temporary log dir even on success
  --fail-on-budget         Exit non-zero if JS errors/watchdogs/JS budgets fail
  --max-js-avg-ms <float>  JS avg budget in ms (default: 0.5)
  --max-js-p99-ms <float>  JS p99 budget in ms (default: 3.0)
  -v, --verbose            Verbose harness + server test output
  -h, --help               Show this help message

Environment:
  PORT, MAXPLAYERS, TICRATE, SCENARIO   Same meaning as the CLI flags.
  FASTDL is always forced to 0 for the test run.
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --port)            PORT="$2"; shift 2 ;;
        --map)             MAP_ARG="$2"; shift 2 ;;
        --ticrate)         TICRATE="$2"; shift 2 ;;
        --scenario)        SCENARIO="$2"; shift 2 ;;
        --out)             OUT_MD="$2"; shift 2 ;;
        --json-out)        OUT_JSON="$2"; shift 2 ;;
        --log-dir)         LOG_DIR="$2"; shift 2 ;;
        --keep-logs)       KEEP_LOGS=1; shift ;;
        --fail-on-budget)  FAIL_ON_BUDGET=1; shift ;;
        --max-js-avg-ms)   MAX_JS_AVG_MS="$2"; shift 2 ;;
        --max-js-p99-ms)   MAX_JS_P99_MS="$2"; shift 2 ;;
        -v|--verbose)      VERBOSE=1; shift ;;
        -h|--help)         usage; exit 0 ;;
        *)                 echo "ERROR: Unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
done

# Hard safety guard: PORT must be a base-10 integer in 1..65535, and the
# 10#$PORT numeric comparison also rejects leading-zero forms like "027015"
# that literal string equality would miss.
if ! [[ "$PORT" =~ ^[0-9]{1,10}$ ]] || (( 10#$PORT < 1 || 10#$PORT > 65535 )); then
    echo "[stress] ERROR: invalid PORT '$PORT' (expected a base-10 integer in 1..65535)." >&2
    exit 2
fi
if (( 10#$PORT == 27015 )); then
    echo "[stress] ERROR: refusing to run the stress test on live port 27015 (use 27099)." >&2
    exit 2
fi

# Resolve the scenario path (relative paths are tried against CWD, then repo root).
SCENARIO_PATH="$SCENARIO"
if [[ "$SCENARIO_PATH" != /* ]]; then
    if [[ -f "$SCENARIO_PATH" ]]; then
        SCENARIO_PATH="$(cd "$(dirname "$SCENARIO_PATH")" && pwd)/$(basename "$SCENARIO_PATH")"
    elif [[ -f "$ROOT_DIR/$SCENARIO_PATH" ]]; then
        SCENARIO_PATH="$ROOT_DIR/$SCENARIO_PATH"
    else
        echo "ERROR: Scenario file not found: $SCENARIO (looked in CWD and $ROOT_DIR)" >&2
        exit 2
    fi
fi

if [[ ! -x "$SCRIPT_DIR/run_server_test.sh" ]]; then
    echo "ERROR: tests/run_server_test.sh not found or not executable" >&2
    exit 2
fi

# Log dir: explicit --log-dir (always kept) or a fresh temp dir.
OWN_DIR=0
if [[ -n "$LOG_DIR" ]]; then
    mkdir -p "$LOG_DIR"
    STRESS_DIR="$(cd "$LOG_DIR" && pwd)"
else
    STRESS_DIR="$(mktemp -d -t reze-stress.XXXXXX)"
    OWN_DIR=1
fi
STDOUT_LOG="$STRESS_DIR/stdout.log"
PROC_CSV="$STRESS_DIR/proc_metrics.csv"

SAMPLER_PID=""
RUN_PID=""
cleanup() {
    # Forward termination to the backgrounded server-test harness so its own
    # cleanup can shut the HLDS process group down instead of orphaning it.
    if [[ -n "$RUN_PID" ]]; then
        kill -TERM "$RUN_PID" 2>/dev/null || true
        wait "$RUN_PID" 2>/dev/null || true
        RUN_PID=""
    fi
    if [[ -n "$SAMPLER_PID" ]] && kill -0 "$SAMPLER_PID" 2>/dev/null; then
        kill "$SAMPLER_PID" 2>/dev/null || true
        wait "$SAMPLER_PID" 2>/dev/null || true
        SAMPLER_PID=""
    fi
    if [[ "$OWN_DIR" -eq 1 && "$KEEP_LOGS" -eq 0 && -n "$STRESS_DIR" ]]; then
        rm -rf "$STRESS_DIR"
    fi
}
trap cleanup EXIT
trap 'echo "[stress] Interrupted; shutting down..." >&2; exit 130' INT TERM

# ------------------------------------------------------------------------------
# Background /proc sampler for the hlds_linux process on $PORT.
# NEVER matches port 27015: $PORT is guarded above and re-checked here.
# ------------------------------------------------------------------------------
CLK_TCK="$(getconf CLK_TCK 2>/dev/null || echo 100)"

find_hlds_pid() {
    local port="$1" p cmd
    (( 10#$port == 27015 )) && return 1
    for p in /proc/[0-9]*; do
        [[ -r "$p/cmdline" ]] || continue
        cmd="$(tr '\0' ' ' < "$p/cmdline" 2>/dev/null)" || continue
        case "$cmd" in
            *hlds_linux*) ;;
            *) continue ;;
        esac
        if printf '%s' "$cmd" | grep -Eq -- "(^|[[:space:]])-port[[:space:]]+${port}([[:space:]]|$)"; then
            basename "$p"
            return 0
        fi
    done
    return 1
}

proc_sampler() {
    local port="$1" csv="$2" hz="$3"
    echo "timestamp_sec,pid,cpu_pct,rss_mb,threads" > "$csv"
    local prev_pid="" prev_jiffies="" prev_ts=""
    while true; do
        local pid ts
        pid="$(find_hlds_pid "$port" || true)"
        ts="$(date +%s)"
        if [[ -n "$pid" ]]; then
            # cpu stays empty on the baseline sample (no prev_jiffies yet) so
            # analyze_stress skips it instead of averaging an artificial 0.00
            # that would bias cpuPctAvg downward.
            local stat_line rest utime stime jiffies cpu=""
            stat_line="$(cat "/proc/$pid/stat" 2>/dev/null)" || stat_line=""
            if [[ -n "$stat_line" ]]; then
                # Strip "pid (comm)" — comm may contain spaces/parens.
                rest="${stat_line##*) }"
                # shellcheck disable=SC2086
                set -- $rest
                # rest starts at field 3 (state); utime=field 14 -> $12, stime=field 15 -> $13
                utime="${12:-0}"; stime="${13:-0}"
                jiffies=$(( utime + stime ))
                if [[ -n "$prev_pid" && "$prev_pid" == "$pid" && -n "$prev_jiffies" && -n "$prev_ts" ]]; then
                    cpu="$(awk -v dj=$(( jiffies - prev_jiffies )) -v dt=$(( ts - prev_ts )) -v h="$hz" \
                        'BEGIN { if (dt > 0) printf "%.2f", (dj * 100.0) / (dt * h); else printf "0.00" }')"
                fi
                prev_pid="$pid"; prev_jiffies="$jiffies"; prev_ts="$ts"
            fi
            local rss_kb threads rss_mb
            rss_kb="$(awk '/^VmRSS:/ {print $2; exit}' "/proc/$pid/status" 2>/dev/null)"
            threads="$(awk '/^Threads:/ {print $2; exit}' "/proc/$pid/status" 2>/dev/null)"
            rss_mb="$(awk -v kb="${rss_kb:-0}" 'BEGIN { printf "%.2f", kb / 1024.0 }')"
            printf '%s,%s,%s,%s,%s\n' "$ts" "$pid" "$cpu" "$rss_mb" "${threads:-0}" >> "$csv"
        fi
        sleep 1
    done
}

echo "=== ReZE Stress Test: scenario=$SCENARIO_PATH port=$PORT maxplayers=$MAXPLAYERS ticrate=$TICRATE ==="
echo "[stress] logs: $STRESS_DIR (stdout.log, proc_metrics.csv)"

proc_sampler "$PORT" "$PROC_CSV" "$CLK_TCK" &
SAMPLER_PID=$!

# ------------------------------------------------------------------------------
# Run the server test harness (isolated port only).
# ------------------------------------------------------------------------------
RUN_ARGS=(--port "$PORT" --log-dir "$STRESS_DIR")
if [[ -n "$MAP_ARG" ]]; then
    RUN_ARGS+=(--map "$MAP_ARG")
fi
if [[ "$VERBOSE" -eq 1 ]]; then
    RUN_ARGS+=(-v)
fi
if [[ "$KEEP_LOGS" -eq 1 ]]; then
    RUN_ARGS+=(--keep-logs)
fi

# Backgrounded + waited so cleanup() can forward SIGTERM to this child on
# interruption (its own TERM trap then tears down the server process group).
FASTDL=0 PORT="$PORT" MAXPLAYERS="$MAXPLAYERS" TICRATE="$TICRATE" \
    "$SCRIPT_DIR/run_server_test.sh" "${RUN_ARGS[@]}" "$SCENARIO_PATH" &
RUN_PID=$!
wait "$RUN_PID"
RUN_RC=$?
RUN_PID=""

# Stop the background sampler strictly via the recorded PID.
if [[ -n "$SAMPLER_PID" ]] && kill -0 "$SAMPLER_PID" 2>/dev/null; then
    kill "$SAMPLER_PID" 2>/dev/null || true
    wait "$SAMPLER_PID" 2>/dev/null || true
    SAMPLER_PID=""
fi

echo "[stress] run_server_test.sh exit code: $RUN_RC"

# ------------------------------------------------------------------------------
# Analyze the captured telemetry.
# ------------------------------------------------------------------------------
ANALYZE_RC=0
if [[ -f "$STDOUT_LOG" ]]; then
    ANALYZE_ARGS=(--log "$STDOUT_LOG" --proc-csv "$PROC_CSV")
    if [[ -n "$OUT_MD" ]]; then
        ANALYZE_ARGS+=(--markdown-out "$OUT_MD")
    fi
    if [[ -n "$OUT_JSON" ]]; then
        ANALYZE_ARGS+=(--json-out "$OUT_JSON")
    fi
    if [[ "$FAIL_ON_BUDGET" -eq 1 ]]; then
        ANALYZE_ARGS+=(--fail-on-budget)
    fi
    if [[ -n "$MAX_JS_AVG_MS" ]]; then
        ANALYZE_ARGS+=(--max-js-avg-ms "$MAX_JS_AVG_MS")
    fi
    if [[ -n "$MAX_JS_P99_MS" ]]; then
        ANALYZE_ARGS+=(--max-js-p99-ms "$MAX_JS_P99_MS")
    fi
    python3 -B "$SCRIPT_DIR/analyze_stress.py" "${ANALYZE_ARGS[@]}"
    ANALYZE_RC=$?
else
    echo "[stress] ERROR: $STDOUT_LOG not found; cannot analyze telemetry." >&2
    ANALYZE_RC=1
fi

# Preserve the stress test exit status: harness failure OR budget failure.
if [[ "$RUN_RC" -ne 0 ]]; then
    exit "$RUN_RC"
fi
exit "$ANALYZE_RC"
