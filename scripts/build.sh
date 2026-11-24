#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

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
SCRIPTING_DIR="$HLDS_ROOT/hlds/cstrike/addons/amxmodx/scripting"
AMXXPC="$SCRIPTING_DIR/amxxpc"
REZE_INC_DIR="$ROOT_DIR/legacy/amxx/include"
AMXX_INC_DIR="$SCRIPTING_DIR/include"
SRC_ROOT="$ROOT_DIR/legacy/amxx"
OUT_DIR="$ROOT_DIR/build/plugins"

DEBUG_LEVEL="${AMXXPC_DEBUG:-2}"
ALLOW_WARNINGS=0
CLEAN_BUILD=0
TARGETS=()

usage() {
    cat <<'EOF'
Usage: scripts/build.sh [OPTIONS] [FILE_OR_PLUGIN ...]

Compiles ReZE Pawn (.sma) plugins under legacy/amxx/ into build/plugins/*.amxx using
the local AMX Mod X 1.10 compiler (amxxpc). Fails on compiler errors and
warnings by default.

Options:
  --clean           Remove existing build/plugins/*.amxx before compiling
  --release         Compile with -d1 instead of -d2 (default: -d2)
  --allow-warnings  Do not fail when amxxpc emits compiler warnings
  -h, --help        Show this help message

Arguments:
  FILE_OR_PLUGIN    Optional list of .sma file paths or plugin names
                    (e.g. reze_core, reze_core.sma, legacy/amxx/core/reze_core.sma).
                    When omitted, compiles all .sma files under legacy/amxx/.
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --clean)
            CLEAN_BUILD=1
            shift
            ;;
        --release)
            DEBUG_LEVEL=1
            shift
            ;;
        --allow-warnings)
            ALLOW_WARNINGS=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        -*)
            echo "[build] ERROR: Unknown option: $1" >&2
            usage >&2
            exit 2
            ;;
        *)
            TARGETS+=("$1")
            shift
            ;;
    esac
done

if [[ ! -x "$AMXXPC" ]]; then
    echo "[build] ERROR: amxxpc compiler not found or not executable at: $AMXXPC" >&2
    exit 1
fi

if [[ ! -d "$AMXX_INC_DIR" ]]; then
    echo "[build] ERROR: AMXX include directory not found at: $AMXX_INC_DIR" >&2
    exit 1
fi

export LD_LIBRARY_PATH="$SCRIPTING_DIR:${LD_LIBRARY_PATH:-}"

mkdir -p "$OUT_DIR"
if [[ "$CLEAN_BUILD" -eq 1 ]]; then
    echo "[build] Cleaning $OUT_DIR ..."
    rm -f "$OUT_DIR"/*.amxx
fi

resolve_target() {
    local arg="$1"
    if [[ -f "$arg" ]]; then
        realpath "$arg"
        return 0
    fi
    if [[ -f "$ROOT_DIR/$arg" ]]; then
        realpath "$ROOT_DIR/$arg"
        return 0
    fi

    local base="${arg%.sma}.sma"
    local matches=()
    while IFS= read -r match; do
        matches+=("$match")
    done < <(find "$SRC_ROOT" -type f -name "$base" | LC_ALL=C sort)

    if [[ ${#matches[@]} -eq 1 ]]; then
        realpath "${matches[0]}"
        return 0
    elif [[ ${#matches[@]} -gt 1 ]]; then
        echo "[build] ERROR: Ambiguous plugin target '$arg' matched multiple files:" >&2
        printf '  %s\n' "${matches[@]}" >&2
        return 1
    else
        echo "[build] ERROR: Plugin source not found: $arg" >&2
        return 1
    fi
}

SMA_FILES=()
if [[ ${#TARGETS[@]} -gt 0 ]]; then
    for target in "${TARGETS[@]}"; do
        resolved="$(resolve_target "$target")"
        SMA_FILES+=("$resolved")
    done
else
    if [[ -d "$SRC_ROOT" ]]; then
        while IFS= read -r sma; do
            SMA_FILES+=("$sma")
        done < <(find "$SRC_ROOT" -type f -name '*.sma' | LC_ALL=C sort)
    fi
fi

if [[ ${#SMA_FILES[@]} -eq 0 ]]; then
    echo "[build] No .sma files found under $SRC_ROOT; nothing to compile."
    exit 0
fi

# Ensure no duplicate plugin basenames collide in build/plugins/
declare -A SEEN_NAMES=()
for sma in "${SMA_FILES[@]}"; do
    name="$(basename "${sma%.sma}")"
    if [[ -n "${SEEN_NAMES[$name]:-}" && "${SEEN_NAMES[$name]}" != "$sma" ]]; then
        echo "[build] ERROR: Duplicate plugin basename '$name.sma':" >&2
        echo "  - ${SEEN_NAMES[$name]}" >&2
        echo "  - $sma" >&2
        exit 1
    fi
    SEEN_NAMES["$name"]="$sma"
done

INCLUDE_ARGS=()
if [[ -d "$REZE_INC_DIR" ]]; then
    INCLUDE_ARGS+=("-i$REZE_INC_DIR")
fi
INCLUDE_ARGS+=("-i$AMXX_INC_DIR")

COMPILED=0
FAILED=0

for sma in "${SMA_FILES[@]}"; do
    name="$(basename "${sma%.sma}")"
    rel_sma="${sma#"$ROOT_DIR/"}"
    out_file="$OUT_DIR/$name.amxx"

    rm -f "$out_file"
    echo "==> Building $rel_sma -> build/plugins/$name.amxx (-d$DEBUG_LEVEL)"

    set +e
    output="$("$AMXXPC" "$sma" "${INCLUDE_ARGS[@]}" "-o$out_file" "-d$DEBUG_LEVEL" 2>&1)"
    rc=$?
    set -e

    printf '%s\n' "$output"

    has_error=0
    has_warning=0
    if [[ $rc -ne 0 ]]; then
        has_error=1
    fi
    if grep -Eq '(fatal )?error [0-9]+:|Compilation aborted' <<< "$output"; then
        has_error=1
    fi
    if grep -Eq 'warning [0-9]+:' <<< "$output"; then
        has_warning=1
    fi

    if [[ $has_error -eq 1 ]]; then
        echo "[build] FAIL: Compilation error in $rel_sma (exit=$rc)" >&2
        rm -f "$out_file"
        FAILED=$((FAILED + 1))
        continue
    fi

    if [[ $has_warning -eq 1 && $ALLOW_WARNINGS -eq 0 ]]; then
        echo "[build] FAIL: Compiler warning(s) in $rel_sma (strict mode; pass --allow-warnings to override)" >&2
        rm -f "$out_file"
        FAILED=$((FAILED + 1))
        continue
    fi

    if [[ ! -f "$out_file" ]]; then
        echo "[build] FAIL: Expected output binary missing: $out_file" >&2
        FAILED=$((FAILED + 1))
        continue
    fi

    COMPILED=$((COMPILED + 1))
done

echo "[build] Summary: $COMPILED succeeded, $FAILED failed (out: $OUT_DIR)"
if [[ $FAILED -gt 0 ]]; then
    exit 1
fi
