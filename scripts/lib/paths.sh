# shellcheck shell=bash
# Shared repository root / HLDS / SDK path resolution helpers.
# Callers must define ROOT_DIR before sourcing this file.

_reze_git_main_root() {
    local git_common
    if git_common="$(git -C "$ROOT_DIR" rev-parse --git-common-dir 2>/dev/null)"; then
        if [[ "$git_common" = /* ]]; then
            (cd "$git_common/.." && pwd)
        else
            (cd "$ROOT_DIR/$git_common/.." && pwd)
        fi
        return 0
    fi
    return 1
}

# Resolve the HLDS root directory (parent of hlds/).
# Optional $1: explicit override path (created if non-empty, used by install.sh).
# Otherwise honors REZE_HLDS_ROOT, $ROOT_DIR/hlds, main worktree hlds/, or $ROOT_DIR.
resolve_hlds_root() {
    local explicit_arg="${1:-}"
    if [[ -n "$explicit_arg" ]]; then
        mkdir -p "$explicit_arg"
        realpath "$explicit_arg"
        return 0
    fi
    if [[ -n "${REZE_HLDS_ROOT:-}" && -d "${REZE_HLDS_ROOT}/hlds" ]]; then
        realpath "$REZE_HLDS_ROOT"
        return 0
    fi
    if [[ -d "$ROOT_DIR/hlds" ]]; then
        printf '%s\n' "$ROOT_DIR"
        return 0
    fi
    local main_root
    if main_root="$(_reze_git_main_root)" && [[ -d "$main_root/hlds" ]]; then
        printf '%s\n' "$main_root"
        return 0
    fi
    printf '%s\n' "$ROOT_DIR"
}

# Resolve the SDK root directory (sdk/).
# Optional $1: pass "create" (used by fetch-sdk.sh) to accept non-existent paths.
resolve_sdk_root() {
    local mode="${1:-existing}"
    if [[ -n "${REZE_SDK_ROOT:-}" ]]; then
        if [[ "$mode" == "create" ]]; then
            printf '%s\n' "$REZE_SDK_ROOT"
            return 0
        elif [[ -d "$REZE_SDK_ROOT" ]]; then
            realpath "$REZE_SDK_ROOT"
            return 0
        fi
    fi
    if [[ -d "$ROOT_DIR/sdk" ]]; then
        printf '%s\n' "$ROOT_DIR/sdk"
        return 0
    fi
    local main_root
    if main_root="$(_reze_git_main_root)"; then
        if [[ "$mode" == "create" || -d "$main_root/sdk" ]]; then
            printf '%s\n' "$main_root/sdk"
            return 0
        fi
    fi
    printf '%s\n' "$ROOT_DIR/sdk"
}
