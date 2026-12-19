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
SKIP_CPP=0

usage() {
    cat <<'EOF'
Usage: scripts/run-coverage.sh [options]

Collects optional code coverage under build/coverage/ (or --out <dir>):
  - Python: coverage.py over tests/test_*.py -> python-coverage.xml (if `coverage` is installed)
  - Node:   node --test LCOV coverage over tests/*_test.mjs -> lcov.info
  - C++:    gcov summary if build/native was compiled with --coverage (*.gcno)

Options:
  --out <dir>   Output directory (default: build/coverage)
  --ci          CI mode (skip optional C++ gcov scan)
  --no-cpp      Skip optional C++ gcov scan
  --dry-run     Print planned coverage steps without executing tests
  -h, --help    Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --out)     OUT_DIR="$2"; shift 2 ;;
        --ci|--no-cpp) SKIP_CPP=1; shift ;;
        --dry-run) DRY_RUN=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *)         echo "[run-coverage.sh] ERROR: Unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
done

echo "[run-coverage.sh] Output directory: $OUT_DIR"

if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[DRY-RUN] Python: python3 -m coverage run --source=scripts --omit='tests/*' --data-file \"$OUT_DIR/.coverage\" -m unittest discover -s tests -p \"test_*.py\""
    echo "[DRY-RUN] Python: python3 -m coverage xml --data-file \"$OUT_DIR/.coverage\" -o \"$OUT_DIR/python-coverage.xml\""
    echo "[DRY-RUN] Node:   node --experimental-vm-modules --test --experimental-test-coverage --test-reporter=lcov --test-coverage-exclude='tests/**' tests/*_test.mjs > \"$OUT_DIR/lcov.info\""
    if [[ "$SKIP_CPP" -eq 1 ]]; then
        echo "[DRY-RUN] C++:    skipped (--ci / --no-cpp)"
    else
        echo "[DRY-RUN] C++:    gcov over build/native/**/*.gcno -> \"$OUT_DIR/gcov/\" (skipped unless built with --coverage)"
    fi
    exit 0
fi

mkdir -p "$OUT_DIR"
OVERALL_RC=0

# 1. Python coverage (optional: requires `coverage` package)
if python3 -m coverage --version >/dev/null 2>&1; then
    echo "[run-coverage.sh] Running Python unittest under coverage.py..."
    if (
        cd "$ROOT_DIR" &&
        python3 -m coverage run --source=scripts --omit='tests/*' --data-file "$OUT_DIR/.coverage" -m unittest discover -s tests -p "test_*.py" &&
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

# 2. Node LCOV coverage across standalone tests/*_test.mjs
if command -v node >/dev/null 2>&1; then
    mapfile -t MJS_TESTS < <(find "$ROOT_DIR/tests" -maxdepth 1 -type f -name '*_test.mjs' | LC_ALL=C sort)
    if [[ "${#MJS_TESTS[@]}" -gt 0 ]]; then
        LCOV_FILE="$OUT_DIR/lcov.info"
        echo "[run-coverage.sh] Running Node LCOV coverage across ${#MJS_TESTS[@]} test file(s)..."
        if (
            cd "$ROOT_DIR" &&
            node --experimental-vm-modules --test --experimental-test-coverage \
                --test-reporter=lcov --test-coverage-exclude='tests/**' \
                "${MJS_TESTS[@]}" > "$LCOV_FILE.tmp" &&
            [[ -s "$LCOV_FILE.tmp" ]] &&
            mv "$LCOV_FILE.tmp" "$LCOV_FILE"
        ); then
            echo "[run-coverage.sh] [PASS] Node LCOV coverage written to $LCOV_FILE"
        else
            rm -f "$LCOV_FILE.tmp"
            echo "[run-coverage.sh] [FAIL] Node LCOV coverage run failed" >&2
            OVERALL_RC=1
        fi
    else
        echo "[INFO] No tests/*_test.mjs files found; skipping Node LCOV coverage."
    fi
else
    echo "[INFO] node not installed; skipping Node LCOV coverage."
fi

# 3. C++ gcov (optional: only when not skipped and build/native contains .gcno artifacts)
if [[ "$SKIP_CPP" -eq 1 ]]; then
    echo "[INFO] Skipping C++ gcov coverage (--ci / --no-cpp)."
    exit "$OVERALL_RC"
fi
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
