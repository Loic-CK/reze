#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

resolve_sdk_root() {
    if [[ -n "${REZE_SDK_ROOT:-}" ]]; then
        printf '%s\n' "$REZE_SDK_ROOT"
        return 0
    fi
    if [[ -d "$ROOT_DIR/sdk" ]]; then
        printf '%s\n' "$ROOT_DIR/sdk"
        return 0
    fi
    local git_common main_root
    if git_common="$(git -C "$ROOT_DIR" rev-parse --git-common-dir 2>/dev/null)"; then
        if [[ "$git_common" = /* ]]; then
            main_root="$(cd "$git_common/.." && pwd)"
        else
            main_root="$(cd "$ROOT_DIR/$git_common/.." && pwd)"
        fi
        printf '%s\n' "$main_root/sdk"
        return 0
    fi
    printf '%s\n' "$ROOT_DIR/sdk"
}

SDK_DIR="$(resolve_sdk_root)"
FORCE=0
CHECK_ONLY=0

# Pinned upstream SDK commits (override via environment variables).
METAMOD_R_REV="${METAMOD_R_REV:-56590c5c70fa95775051888b7fe0a4e285856ebb}"
QUICKJS_NG_REV="${QUICKJS_NG_REV:-8e7b152cc9749166d3b454ac12eb5e6adb013cf1}"
REGAMEDLL_REV="${REGAMEDLL_REV:-1f16a7f25c14225931f8df1abc51f68d18ded839}"
REHLDS_REV="${REHLDS_REV:-8305936010ccd038af7665a17527df5c53965f58}"

# Fetch exactly one pinned commit from <url> into <dest>, optionally limited
# to the given sparse-checkout paths.
fetch_pinned_repo() {
    local url="$1" rev="$2" dest="$3"
    shift 3
    mkdir -p "$dest"
    git -C "$dest" init -q
    git -C "$dest" remote add origin "$url"
    if [[ $# -gt 0 ]]; then
        git -C "$dest" sparse-checkout init --cone
        git -C "$dest" sparse-checkout set "$@"
    fi
    git -C "$dest" fetch --depth 1 origin "$rev"
    git -C "$dest" checkout --detach FETCH_HEAD
}

usage() {
    cat <<'EOF'
Usage: scripts/fetch-sdk.sh [OPTIONS]

Idempotently fetches and verifies the untracked C/C++ SDKs under sdk/:
  - sdk/metamod-r/  (Metamod-R official headers)
  - sdk/quickjs-ng/ (QuickJS-ng C11 runtime sources, headers & MIT LICENSE)
  - sdk/regamedll/  (ReGameDLL_CS 5.30 public/engine/dlls headers)
  - sdk/rehlds/     (ReHLDS 3.15 public/engine/common headers)

Options:
  --force   Re-fetch and overwrite existing SDK directories
  --check   Only verify that required SDK headers/sources are present
  -h,--help Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --force)
            FORCE=1
            shift
            ;;
        --check)
            CHECK_ONLY=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "[fetch-sdk] ERROR: Unknown option: $1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

check_all() {
    local ok=0
    for req in \
        "$SDK_DIR/metamod-r/meta_api.h" \
        "$SDK_DIR/quickjs-ng/quickjs.c" \
        "$SDK_DIR/quickjs-ng/quickjs.h" \
        "$SDK_DIR/quickjs-ng/LICENSE" \
        "$SDK_DIR/regamedll/public/regamedll/regamedll_api.h"; do
        if [[ ! -f "$req" ]]; then
            echo "[fetch-sdk] MISSING: $req" >&2
            ok=1
        fi
    done
    if [[ ! -f "$SDK_DIR/rehlds/public/rehlds/rehlds_api.h" && ! -f "$SDK_DIR/rehlds/engine/rehlds_api.h" ]]; then
        echo "[fetch-sdk] MISSING: $SDK_DIR/rehlds/public/rehlds/rehlds_api.h (or engine/rehlds_api.h)" >&2
        ok=1
    fi
    if [[ $ok -eq 0 ]]; then
        echo "[fetch-sdk] OK: All SDKs present under $SDK_DIR"
    fi
    return $ok
}

if [[ "$CHECK_ONLY" -eq 1 ]]; then
    check_all
    exit $?
fi

mkdir -p "$SDK_DIR"
TMP_ROOT="$SDK_DIR/.fetch-sdk-$$"
mkdir "$TMP_ROOT"
trap 'rm -rf "$TMP_ROOT"' EXIT

fetch_metamod_r() {
    if [[ "$FORCE" -eq 0 && -f "$SDK_DIR/metamod-r/meta_api.h" ]]; then
        echo "[fetch-sdk] sdk/metamod-r already present (use --force to refresh)"
        return 0
    fi
    echo "[fetch-sdk] Fetching Metamod-R headers (rev $METAMOD_R_REV)..."
    fetch_pinned_repo \
        https://github.com/theAsmodai/metamod-r.git "$METAMOD_R_REV" "$TMP_ROOT/metamod-r" \
        metamod/src
    rm -rf "$SDK_DIR/metamod-r"
    mkdir -p "$SDK_DIR/metamod-r"
    cp -a "$TMP_ROOT/metamod-r/metamod/src"/*.h "$SDK_DIR/metamod-r/"
}

fetch_quickjs_ng() {
    if [[ "$FORCE" -eq 0 && -f "$SDK_DIR/quickjs-ng/quickjs.c" && -f "$SDK_DIR/quickjs-ng/LICENSE" ]]; then
        echo "[fetch-sdk] sdk/quickjs-ng already present (use --force to refresh)"
        return 0
    fi
    echo "[fetch-sdk] Fetching QuickJS-ng sources (rev $QUICKJS_NG_REV)..."
    fetch_pinned_repo \
        https://github.com/quickjs-ng/quickjs.git "$QUICKJS_NG_REV" "$TMP_ROOT/quickjs-ng"
    # The QuickJS-ng MIT LICENSE is bundled in every release tarball — fail
    # loudly if the pinned upstream revision does not carry it.
    if [[ ! -f "$TMP_ROOT/quickjs-ng/LICENSE" ]]; then
        echo "[fetch-sdk] ERROR: QuickJS-ng LICENSE missing at pinned rev $QUICKJS_NG_REV" >&2
        echo "[fetch-sdk] ERROR: release tarballs bundle sdk/quickjs-ng/LICENSE; refusing to continue" >&2
        return 1
    fi
    rm -rf "$SDK_DIR/quickjs-ng"
    mkdir -p "$SDK_DIR/quickjs-ng"
    cp -a "$TMP_ROOT/quickjs-ng"/*.c "$TMP_ROOT/quickjs-ng"/*.h \
        "$TMP_ROOT/quickjs-ng/LICENSE" "$TMP_ROOT/quickjs-ng/CMakeLists.txt" \
        "$SDK_DIR/quickjs-ng/"
    if [[ ! -f "$SDK_DIR/quickjs-ng/LICENSE" ]]; then
        echo "[fetch-sdk] ERROR: QuickJS-ng LICENSE was not copied to $SDK_DIR/quickjs-ng/LICENSE" >&2
        return 1
    fi
}

fetch_regamedll() {
    if [[ "$FORCE" -eq 0 && -f "$SDK_DIR/regamedll/public/regamedll/regamedll_api.h" ]]; then
        echo "[fetch-sdk] sdk/regamedll (5.30) already present (use --force to refresh)"
        return 0
    fi
    echo "[fetch-sdk] Fetching ReGameDLL_CS 5.30 headers (rev $REGAMEDLL_REV)..."
    fetch_pinned_repo \
        https://github.com/s1lentq/ReGameDLL_CS.git "$REGAMEDLL_REV" "$TMP_ROOT/regamedll" \
        regamedll/common regamedll/dlls regamedll/engine \
        regamedll/game_shared regamedll/pm_shared regamedll/public
    rm -rf "$SDK_DIR/regamedll"
    mkdir -p "$SDK_DIR/regamedll"
    rsync -a --include='*/' --include='*.h' --include='*.hpp' \
        --include='public/interface.cpp' --exclude='*' \
        "$TMP_ROOT/regamedll/regamedll/" "$SDK_DIR/regamedll/"
}

fetch_rehlds() {
    if [[ "$FORCE" -eq 0 && ( -f "$SDK_DIR/rehlds/public/rehlds/rehlds_api.h" || -f "$SDK_DIR/rehlds/engine/rehlds_api.h" ) ]]; then
        echo "[fetch-sdk] sdk/rehlds already present (use --force to refresh)"
        return 0
    fi
    echo "[fetch-sdk] Fetching ReHLDS headers (rev $REHLDS_REV)..."
    fetch_pinned_repo \
        https://github.com/rehlds/ReHLDS.git "$REHLDS_REV" "$TMP_ROOT/rehlds" \
        rehlds/common rehlds/dlls rehlds/engine rehlds/pm_shared rehlds/public
    rm -rf "$SDK_DIR/rehlds"
    mkdir -p "$SDK_DIR/rehlds"
    rsync -a --include='*/' --include='*.h' --include='*.hpp' \
        --include='public/interface.cpp' --exclude='*' \
        "$TMP_ROOT/rehlds/rehlds/" "$SDK_DIR/rehlds/"
}

fetch_metamod_r
fetch_quickjs_ng
fetch_regamedll
fetch_rehlds

check_all
