#!/usr/bin/env bash
# ReZE Optional Coverage Runner (Python coverage, Node V8 coverage, C++ gcov)
#
# Runs whichever coverage tools are installed and gracefully skips missing ones
# with [INFO] messages. Exits 0 on clean skip/pass, non-zero if an executed test fails.
set -uo pipefail
export LC_ALL=C

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

OUT_DIR="$ROOT_DIR/build/coverage"
DRY_RUN=0

usage() {
    cat <<'EOF'
Usage: scripts/run-coverage.sh [options]

Collects optional code coverage under build/coverage/ (or --out <dir>):
  - Python: coverage.py over tests/test_*.py (if `coverage` module is installed)
  - Node:   NODE_V8_COVERAGE over standalone tests/escape_controller_test.mjs
  - C++:    gcov summary if build/native was compiled with --coverage (*.gcno)

Options:
  --out <dir>   Output directory (default: build/coverage)
  --dry-run     Print planned coverage steps without executing tests
  -h, --help    Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --out)     OUT_DIR="$2"; shift 2 ;;
        --dry-run) DRY_RUN=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *)         echo "[run-coverage.sh] ERROR: Unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
done

echo "[run-coverage.sh] Output directory: $OUT_DIR"

if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[DRY-RUN] Python: python3 -m coverage run --data-file \"$OUT_DIR/.coverage\" -m unittest discover -s tests -p \"test_*.py\""
    echo "[DRY-RUN] Python: python3 -m coverage xml --data-file \"$OUT_DIR/.coverage\" -o \"$OUT_DIR/python-coverage.xml\""
    echo "[DRY-RUN] Node:   NODE_V8_COVERAGE=\"$OUT_DIR/node-v8\" node tests/escape_controller_test.mjs"
    echo "[DRY-RUN] C++:    gcov over build/native/**/*.gcno -> \"$OUT_DIR/gcov/\" (skipped unless built with --coverage)"
    exit 0
fi

mkdir -p "$OUT_DIR"
OVERALL_RC=0

# 1. Python coverage (optional: requires `coverage` package)
if python3 -m coverage --version >/dev/null 2>&1; then
    echo "[run-coverage.sh] Running Python unittest under coverage.py..."
    if (
        cd "$ROOT_DIR" &&
        python3 -m coverage run --data-file "$OUT_DIR/.coverage" -m unittest discover -s tests -p "test_*.py" &&
        python3 -m coverage xml --data-file "$OUT_DIR/.coverage" -o "$OUT_DIR/python-coverage.xml" &&
        python3 -m coverage report --data-file "$OUT_DIR/.coverage" > "$OUT_DIR/python-coverage.txt"
    ); then
        echo "[run-coverage.sh] [PASS] Python coverage written to $OUT_DIR/python-coverage.xml"
    else
        echo "[run-coverage.sh] [FAIL] Python coverage run failed" >&2
        OVERALL_RC=1
    fi
else
    echo "[INFO] Python 'coverage' module not installed; skipping Python coverage (install with: pip install coverage)."
fi

# 2. Node V8 coverage on standalone .mjs test(s)
if command -v node >/dev/null 2>&1; then
    NODE_COV_DIR="$OUT_DIR/node-v8"
    mkdir -p "$NODE_COV_DIR"
    MJS_TEST="$ROOT_DIR/tests/escape_controller_test.mjs"
    if [[ -f "$MJS_TEST" ]]; then
        echo "[run-coverage.sh] Running Node V8 coverage on tests/escape_controller_test.mjs..."
        if (cd "$ROOT_DIR" && NODE_V8_COVERAGE="$NODE_COV_DIR" node "$MJS_TEST"); then
            echo "[run-coverage.sh] [PASS] Node V8 coverage JSON written under $NODE_COV_DIR"
        else
            echo "[run-coverage.sh] [FAIL] Node V8 coverage test failed" >&2
            OVERALL_RC=1
        fi
    else
        echo "[INFO] tests/escape_controller_test.mjs not found; skipping Node V8 coverage."
    fi
else
    echo "[INFO] node not installed; skipping Node V8 coverage."
fi

# 3. C++ gcov (optional: only when build/native contains .gcno artifacts)
GCNO_COUNT=0
if [[ -d "$ROOT_DIR/build/native" ]]; then
    GCNO_COUNT="$(find "$ROOT_DIR/build/native" -type f -name '*.gcno' | wc -l | tr -d ' ')"
fi

if [[ "$GCNO_COUNT" -eq 0 ]]; then
    echo "[INFO] No *.gcno files found under build/native; skipping gcov."
    echo "[INFO] To enable C++ coverage, rebuild with coverage flags (e.g. -DCMAKE_CXX_FLAGS='--coverage' -DCMAKE_EXE_LINKER_FLAGS='--coverage') and run tests to emit *.gcda files."
elif ! command -v gcov >/dev/null 2>&1; then
    echo "[INFO] gcov not installed; skipping C++ coverage report ($GCNO_COUNT .gcno file(s) present)."
else
    GCOV_DIR="$OUT_DIR/gcov"
    mkdir -p "$GCOV_DIR"
    echo "[run-coverage.sh] Generating gcov summaries from $GCNO_COUNT .gcno file(s)..."
    while IFS= read -r gcno; do
        (cd "$GCOV_DIR" && gcov -o "$(dirname "$gcno")" "$gcno" >/dev/null 2>&1) || true
    done < <(find "$ROOT_DIR/build/native" -type f -name '*.gcno' | LC_ALL=C sort)
    echo "[run-coverage.sh] [PASS] gcov output written under $GCOV_DIR"
fi

exit "$OVERALL_RC"
