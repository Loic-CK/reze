#!/usr/bin/env bash
# ReZE Nightly E2E, FastDL Bridge, and 32-Player Stress Runner
#
# Discovers and executes all non-quarantined tests/*.scenario files against
# an isolated HLDS port (default 27099; NEVER 27015), optionally followed by
# tests/run_fastdl_bridge_test.sh and tests/run_stress_test.sh --fail-on-budget.
# Emits a valid JUnit XML summary at <out>/junit.xml.
set -uo pipefail
export LC_ALL=C

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=tests/lib/port_guard.sh
source "$ROOT_DIR/tests/lib/port_guard.sh"

PORT="${PORT:-27099}"
OUT_DIR="$ROOT_DIR/build/nightly"
QUARANTINE_FILE=""
LIST_ONLY=0
SKIP_STRESS=0
SKIP_FASTDL_BRIDGE=0

usage() {
    cat <<'EOF'
Usage: scripts/run-nightly-e2e.sh [options]

Runs all non-quarantined tests/*.scenario files on an isolated UDP port, plus
tests/run_fastdl_bridge_test.sh and tests/run_stress_test.sh --fail-on-budget,
writing a JUnit XML report to <out>/junit.xml.

Options:
  --list                Print all discovered tests/*.scenario files and exit
  --out <dir>           Output directory for junit.xml and logs (default: build/nightly)
  --port <port>         Isolated HLDS UDP port (default: 27099, env: PORT). NEVER 27015.
  --quarantine <file>   Optional file listing scenario basenames to skip (# comments allowed)
  --skip-stress         Skip tests/run_stress_test.sh --fail-on-budget
  --skip-fastdl-bridge  Skip tests/run_fastdl_bridge_test.sh
  -h, --help            Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --list)               LIST_ONLY=1; shift ;;
        --out)                OUT_DIR="$2"; shift 2 ;;
        --port)               PORT="$2"; shift 2 ;;
        --quarantine)         QUARANTINE_FILE="$2"; shift 2 ;;
        --skip-stress)        SKIP_STRESS=1; shift ;;
        --skip-fastdl-bridge) SKIP_FASTDL_BRIDGE=1; shift ;;
        -h|--help)            usage; exit 0 ;;
        *)                    echo "[run-nightly-e2e.sh] ERROR: Unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
done

assert_safe_test_port "$PORT" "run-nightly-e2e.sh" || exit $?

# Discover scenarios deterministically.
SCENARIOS=()
while IFS= read -r s; do
    [[ -n "$s" ]] && SCENARIOS+=("$s")
done < <(find "$ROOT_DIR/tests" -maxdepth 1 -type f -name '*.scenario' | LC_ALL=C sort)

if [[ "$LIST_ONLY" -eq 1 ]]; then
    for s in "${SCENARIOS[@]}"; do
        printf '%s\n' "${s#"$ROOT_DIR/"}"
    done
    exit 0
fi

# Resolve optional quarantine list (defaults to tests/quarantine.txt if present).
if [[ -z "$QUARANTINE_FILE" && -f "$ROOT_DIR/tests/quarantine.txt" ]]; then
    QUARANTINE_FILE="$ROOT_DIR/tests/quarantine.txt"
fi

QUARANTINED=()
if [[ -n "$QUARANTINE_FILE" ]]; then
    if [[ ! -f "$QUARANTINE_FILE" ]]; then
        echo "[run-nightly-e2e.sh] ERROR: quarantine file not found: $QUARANTINE_FILE" >&2
        exit 2
    fi
    while IFS= read -r line || [[ -n "$line" ]]; do
        line="${line%%#*}"
        line="$(printf '%s' "$line" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
        [[ -n "$line" ]] && QUARANTINED+=("$(basename "$line")")
    done < "$QUARANTINE_FILE"
fi

is_quarantined() {
    local base="$1"
    local q
    for q in "${QUARANTINED[@]}"; do
        if [[ "$q" == "$base" || "${q%.scenario}" == "${base%.scenario}" ]]; then
            return 0
        fi
    done
    return 1
}

mkdir -p "$OUT_DIR/logs"
RESULTS_TSV="$OUT_DIR/results.tsv"
JUNIT_XML="$OUT_DIR/junit.xml"
: > "$RESULTS_TSV"

record_result() {
    local name="$1" status="$2" duration="$3" msg="$4"
    # Strip tabs/newlines so TSV stays well-formed.
    msg="${msg//$'\t'/ }"
    msg="${msg//$'\n'/ }"
    printf '%s\t%s\t%s\t%s\n' "$name" "$status" "$duration" "$msg" >> "$RESULTS_TSV"
}

OVERALL_RC=0

run_timed() {
    local name="$1"
    shift
    local start_ts end_ts dur log_file rc
    log_file="$OUT_DIR/logs/${name}.out.log"
    start_ts="$(date +%s)"
    echo "[run-nightly-e2e.sh] === Running: $name ==="
    if "$@" > "$log_file" 2>&1; then
        rc=0
    else
        rc=$?
    fi
    end_ts="$(date +%s)"
    dur=$(( end_ts - start_ts ))
    if [[ "$rc" -eq 0 ]]; then
        echo "[run-nightly-e2e.sh] [PASS] $name (${dur}s)"
        record_result "$name" "pass" "$dur" ""
    else
        echo "[run-nightly-e2e.sh] [FAIL] $name (${dur}s, rc=$rc) — see $log_file" >&2
        record_result "$name" "fail" "$dur" "exit code $rc (log: $log_file)"
        OVERALL_RC=1
    fi
}

for scenario in "${SCENARIOS[@]}"; do
    base="$(basename "$scenario")"
    name="${base%.scenario}"
    if is_quarantined "$base"; then
        echo "[QUARANTINE] Skipping $base (listed in $QUARANTINE_FILE)"
        record_result "$name" "skip" "0" "quarantined in $QUARANTINE_FILE"
        continue
    fi
    if [[ "$SKIP_STRESS" -eq 0 && "$base" == "reze_stress_32p.scenario" ]]; then
        echo "[run-nightly-e2e.sh] [INFO] Skipping duplicate direct run of $base (covered by run_stress_test.sh)"
        record_result "$name" "skip" "0" "covered by run_stress_test.sh"
        continue
    fi
    run_timed "$name" env FASTDL=0 PORT="$PORT" \
        "$ROOT_DIR/tests/run_server_test.sh" \
        --port "$PORT" \
        --log-dir "$OUT_DIR/logs/$name" \
        "$scenario"
done

if [[ "$SKIP_FASTDL_BRIDGE" -eq 0 ]]; then
    run_timed "fastdl_bridge" env FASTDL=0 PORT="$PORT" \
        "$ROOT_DIR/tests/run_fastdl_bridge_test.sh" --port "$PORT"
else
    echo "[run-nightly-e2e.sh] [INFO] Skipping fastdl_bridge (--skip-fastdl-bridge)"
    record_result "fastdl_bridge" "skip" "0" "skipped via --skip-fastdl-bridge"
fi

if [[ "$SKIP_STRESS" -eq 0 ]]; then
    run_timed "stress_32p" env FASTDL=0 PORT="$PORT" \
        "$ROOT_DIR/tests/run_stress_test.sh" \
        --port "$PORT" \
        --fail-on-budget \
        --out "$OUT_DIR/stress.md" \
        --json-out "$OUT_DIR/stress.json" \
        --log-dir "$OUT_DIR/logs/stress_32p"
else
    echo "[run-nightly-e2e.sh] [INFO] Skipping stress_32p (--skip-stress)"
    record_result "stress_32p" "skip" "0" "skipped via --skip-stress"
fi

python3 - "$RESULTS_TSV" "$JUNIT_XML" <<'PY'
import sys
import xml.etree.ElementTree as ET

tsv_path, xml_path = sys.argv[1], sys.argv[2]
cases = []
total_time = 0.0
failures = 0
skipped = 0

with open(tsv_path, "r", encoding="utf-8") as fh:
    for raw in fh:
        line = raw.rstrip("\n")
        if not line:
            continue
        parts = line.split("\t", 3)
        while len(parts) < 4:
            parts.append("")
        name, status, dur_str, msg = parts
        try:
            dur = float(dur_str)
        except ValueError:
            dur = 0.0
        total_time += dur
        if status == "fail":
            failures += 1
        elif status == "skip":
            skipped += 1
        cases.append((name, status, dur, msg))

suite = ET.Element(
    "testsuite",
    attrib={
        "name": "reze-nightly-e2e",
        "tests": str(len(cases)),
        "failures": str(failures),
        "errors": "0",
        "skipped": str(skipped),
        "time": f"{total_time:.3f}",
    },
)
for name, status, dur, msg in cases:
    tc = ET.SubElement(
        suite,
        "testcase",
        attrib={
            "classname": "reze.nightly",
            "name": name,
            "time": f"{dur:.3f}",
        },
    )
    if status == "fail":
        fail_el = ET.SubElement(tc, "failure", attrib={"message": msg or "failed"})
        fail_el.text = msg or "failed"
    elif status == "skip":
        ET.SubElement(tc, "skipped", attrib={"message": msg or "skipped"})

tree = ET.ElementTree(suite)
ET.indent(tree, space="  ")
tree.write(xml_path, encoding="utf-8", xml_declaration=True)
PY

echo "[run-nightly-e2e.sh] JUnit XML written to: $JUNIT_XML"
exit "$OVERALL_RC"
