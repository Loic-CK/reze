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
# An explicitly set REZE_HLDS_ROOT is authoritative and returned directly:
# never fall back to $ROOT_DIR/hlds or the main worktree (e.g. Docker data
# dirs or fresh install targets that exist before hlds/ is populated).
# Otherwise honors $ROOT_DIR/hlds, main worktree hlds/, or $ROOT_DIR.
resolve_hlds_root() {
    local explicit_arg="${1:-}"
    if [[ -n "$explicit_arg" ]]; then
        mkdir -p "$explicit_arg"
        realpath "$explicit_arg"
        return 0
    fi
    if [[ -n "${REZE_HLDS_ROOT:-}" ]]; then
        printf '%s\n' "$REZE_HLDS_ROOT"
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
# An explicitly set REZE_SDK_ROOT is authoritative and returned directly in
# every mode: never silently fall back to the checkout or main worktree sdk/.
resolve_sdk_root() {
    local mode="${1:-existing}"
    if [[ -n "${REZE_SDK_ROOT:-}" ]]; then
        printf '%s\n' "$REZE_SDK_ROOT"
        return 0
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
