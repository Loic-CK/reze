#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAGED_ONLY=0
SKIP_BUILD=0
MAX_FILE_BYTES="${GITOPS_MAX_FILE_BYTES:-524288}" # 512 KiB

usage() {
    cat <<'EOF'
Usage: scripts/gitops-check.sh [OPTIONS]

Validates ReZE repository hygiene and GitOps invariants:
  1. No tracked (or staged) binary/runtime/oversized files
  2. Valid JSON syntax in configs/**/*.json
  3. Shell syntax check (bash -n, plus shellcheck if installed)
  4. Manifest check (configs/plugins-reze.ini -> matching legacy/amxx/**/*.sma)
  5. Clean compiler build via scripts/build.sh (strict zero-warning mode)

Options:
  --staged      Audit staged files instead of full git ls-files (for pre-commit)
  --skip-build  Skip running scripts/build.sh
  -h, --help    Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --staged)
            STAGED_ONLY=1
            shift
            ;;
        --skip-build)
            SKIP_BUILD=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "[gitops-check] ERROR: Unknown option: $1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

cd "$ROOT_DIR"

FAILURES=0
pass() { echo "[PASS] $*"; }
fail() { echo "[FAIL] $*" >&2; FAILURES=$((FAILURES + 1)); }
info() { echo "[INFO] $*"; }

# ------------------------------------------------------------------------------
# 1. No tracked/staged binaries, forbidden paths, or oversized files
# ------------------------------------------------------------------------------
FILES_TO_AUDIT=()
if [[ "$STAGED_ONLY" -eq 1 ]]; then
    while IFS= read -r -d '' f; do
        FILES_TO_AUDIT+=("$f")
    done < <(git diff --cached --name-only --diff-filter=ACMR -z)
else
    while IFS= read -r -d '' f; do
        FILES_TO_AUDIT+=("$f")
    done < <(git ls-files -z)
fi

BINARY_ERRORS=0
for f in "${FILES_TO_AUDIT[@]}"; do
    # Forbidden runtime/vendor prefixes
    if [[ "$f" =~ ^(hlds|steamcmd|sdk|build)/ || "$f" == "plugins/include" ]]; then
        fail "Forbidden runtime/vendor path tracked in Git: $f"
        BINARY_ERRORS=$((BINARY_ERRORS + 1))
        continue
    fi

    # Forbidden binary/asset/runtime extensions
    if [[ "$f" =~ \.(amxx|amx|so|dll|exe|o|a|bsp|wad|mdl|spr|wav|mp3|tga|bmp|dem|ztmp|nav|pwf|log|vault|journal|dat|db|sqlite|sqlite3|zip|tar|gz|tgz|bz2|xz|7z|rar)$ ]]; then
        fail "Forbidden binary/runtime extension tracked in Git: $f"
        BINARY_ERRORS=$((BINARY_ERRORS + 1))
        continue
    fi
done

if [[ ${#FILES_TO_AUDIT[@]} -gt 0 ]]; then
    if ! python3 - "$MAX_FILE_BYTES" "${FILES_TO_AUDIT[@]}" <<'PY'
import os, sys

max_bytes = int(sys.argv[1])
paths = sys.argv[2:]
bad = 0

for p in paths:
    if not os.path.exists(p) or os.path.islink(p) or os.path.isdir(p):
        continue
    size = os.path.getsize(p)
    if size > max_bytes:
        print(f"[FAIL] File exceeds {max_bytes} bytes ({size} bytes): {p}", file=sys.stderr)
        bad += 1
        continue
    with open(p, "rb") as fh:
        chunk = fh.read(8192)
    if b"\x00" in chunk:
        print(f"[FAIL] Binary content (NUL bytes) detected in tracked file: {p}", file=sys.stderr)
        bad += 1

sys.exit(1 if bad else 0)
PY
    then
        BINARY_ERRORS=$((BINARY_ERRORS + 1))
    fi
fi

if [[ "$BINARY_ERRORS" -eq 0 ]]; then
    pass "Binary/hygiene audit (${#FILES_TO_AUDIT[@]} file(s) checked)"
else
    FAILURES=$((FAILURES + 1))
fi

# ------------------------------------------------------------------------------
# 2. Validate JSON files in configs/
# ------------------------------------------------------------------------------
JSON_FILES=()
if [[ -d "$ROOT_DIR/configs" ]]; then
    while IFS= read -r jf; do
        JSON_FILES+=("$jf")
    done < <(find "$ROOT_DIR/configs" -type f -name '*.json' | LC_ALL=C sort)
fi

if [[ ${#JSON_FILES[@]} -eq 0 ]]; then
    pass "JSON validation (no .json files in configs/ yet)"
else
    if python3 - "${JSON_FILES[@]}" <<'PY'
import json, sys

bad = 0
for path in sys.argv[1:]:
    try:
        with open(path, "r", encoding="utf-8") as fh:
            json.load(fh)
    except Exception as exc:
        print(f"[FAIL] Invalid JSON in {path}: {exc}", file=sys.stderr)
        bad += 1

sys.exit(1 if bad else 0)
PY
    then
        pass "JSON validation (${#JSON_FILES[@]} file(s) valid)"
    else
        FAILURES=$((FAILURES + 1))
    fi
fi

# ------------------------------------------------------------------------------
# 3. Shell script syntax & lint check
# ------------------------------------------------------------------------------
shopt -s nullglob
SHELL_SCRIPTS=()
for s in "$ROOT_DIR"/scripts/*.sh "$ROOT_DIR"/.githooks/* "$ROOT_DIR"/compile.sh "$ROOT_DIR"/start.sh "$ROOT_DIR"/update.sh "$ROOT_DIR"/tests/*.sh; do
    [[ -f "$s" ]] && SHELL_SCRIPTS+=("$s")
done

SHELL_ERRORS=0
for s in "${SHELL_SCRIPTS[@]}"; do
    if ! bash -n "$s"; then
        fail "bash -n syntax error in ${s#"$ROOT_DIR/"}"
        SHELL_ERRORS=$((SHELL_ERRORS + 1))
    fi
done

if [[ "$SHELL_ERRORS" -eq 0 ]]; then
    pass "Shell syntax check via bash -n (${#SHELL_SCRIPTS[@]} script(s))"
fi

if command -v shellcheck >/dev/null 2>&1; then
    if [[ ${#SHELL_SCRIPTS[@]} -gt 0 ]]; then
        if shellcheck -S warning "${SHELL_SCRIPTS[@]}"; then
            pass "shellcheck lint (${#SHELL_SCRIPTS[@]} script(s))"
        else
            fail "shellcheck reported warnings/errors"
        fi
    fi
else
    info "shellcheck not installed; skipped static shell lint (bash -n passed)"
fi

# ------------------------------------------------------------------------------
# 4. Plugins manifest cross-check (configs/plugins-reze.ini)
# ------------------------------------------------------------------------------
MANIFEST="$ROOT_DIR/configs/plugins-reze.ini"
if [[ -f "$MANIFEST" ]]; then
    MANIFEST_ERRORS=0
    while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
        line="${raw_line%%;*}"
        line="${line%%//*}"
        line="$(printf '%s' "$line" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
        [[ -z "$line" ]] && continue
        plugin_file="${line%%[[:space:]]*}"
        if [[ "$plugin_file" == reze_*.amxx ]]; then
            sma_name="${plugin_file%.amxx}.sma"
            found="$(find "$ROOT_DIR/legacy/amxx" -type f -name "$sma_name" | head -n 1)"
            if [[ -z "$found" ]]; then
                fail "configs/plugins-reze.ini lists '$plugin_file' but no '$sma_name' found under legacy/amxx/"
                MANIFEST_ERRORS=$((MANIFEST_ERRORS + 1))
            fi
        fi
    done < "$MANIFEST"
    if [[ "$MANIFEST_ERRORS" -eq 0 ]]; then
        pass "Manifest cross-check (configs/plugins-reze.ini)"
    fi
else
    pass "Manifest cross-check (configs/plugins-reze.ini not present yet)"
fi

# ------------------------------------------------------------------------------
# 5. Clean compiler build check
# ------------------------------------------------------------------------------
if [[ "$SKIP_BUILD" -eq 1 ]]; then
    info "Skipped scripts/build.sh (--skip-build)"
else
    if "$ROOT_DIR/scripts/build.sh"; then
        pass "ReZE Pawn build check (zero errors, zero warnings)"
    else
        fail "ReZE Pawn build check failed"
    fi
fi

if [[ "$FAILURES" -gt 0 ]]; then
    echo "[gitops-check] FAILED with $FAILURES error(s)." >&2
    exit 1
fi

echo "[gitops-check] ALL CHECKS PASSED."
