# shellcheck shell=bash
# Host paths, SteamCMD, HLDS, and engine-stack provisioning. Definitions only.

resolve_hlds_root() {
    if [[ -n "$HLDS_ROOT_ARG" ]]; then
        mkdir -p "$HLDS_ROOT_ARG"
        realpath "$HLDS_ROOT_ARG"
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

base_hlds_present() {
    [[ -f "$HLDS_DIR/hlds_run" ]] \
        && [[ -f "$HLDS_DIR/libsteam_api.so" ]] \
        && [[ -f "$HLDS_DIR/valve/halflife.wad" ]] \
        && [[ -f "$CSTRIKE_DIR/cstrike.wad" ]] \
        && [[ -f "$CSTRIKE_DIR/maps/de_dust2.bsp" ]]
}

install_engine_stack() {
    echo "[install] Stage 3/6: Layering ReHLDS, ReGameDLL_CS, Metamod-R (YaPB=$WITH_YAPB, AMXX=$WITH_AMXX)..."
    local stack_args=(
        install-stack
        --hlds-dir "$HLDS_DIR"
        --cache-dir "$CACHE_DIR"
    )
    if [[ "$WITH_AMXX" -eq 0 ]]; then
        stack_args+=(--no-amxx)
    fi
    if [[ "$WITH_YAPB" -eq 1 ]]; then
        stack_args+=(--with-yapb)
    fi
    if [[ "$FORCE_CONFIGS" -eq 1 ]]; then
        stack_args+=(--force-configs)
    fi
    python3 "$ASSET_HELPER" "${stack_args[@]}"
}
