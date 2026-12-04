# shellcheck shell=bash
# Host paths, SteamCMD, HLDS, and engine-stack provisioning. Definitions only.

# shellcheck source=scripts/lib/paths.sh
source "$ROOT_DIR/scripts/lib/paths.sh"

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
    else
        stack_args+=(--no-yapb)
    fi
    if [[ "$FORCE_CONFIGS" -eq 1 ]]; then
        stack_args+=(--force-configs)
    fi
    python3 "$ASSET_HELPER" "${stack_args[@]}"
}
