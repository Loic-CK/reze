# shellcheck shell=bash
# Portable bundle and custom-asset installation. Definitions only.

handle_asset_pack_mode() {
    if [[ "$PACK_ASSETS" -ne 1 ]]; then
        return 0
    fi
    if [[ -z "$PACK_OUTPUT" ]]; then
        PACK_OUTPUT="$ROOT_DIR/build/reze-assets-1.0.0.tar.gz"
    fi
    pack_args=(pack-assets --cstrike-dir "$CSTRIKE_DIR" --output "$PACK_OUTPUT")
    if [[ "$PUBLISH_ASSETS" -eq 1 ]]; then
        pack_args+=(--publish)
    fi
    python3 "$ASSET_HELPER" "${pack_args[@]}"
    exit 0
}

install_custom_assets() {
    if [[ "$WITH_MODELS" -eq 0 ]]; then
        echo "[install] Stage 5/6: Skipping custom models and maps (--no-models)."
        return 0
    fi
    echo "[install] Stage 5/6: Installing custom zombie models, claw viewmodels & ZE maps..."
    local asset_args=(
        install-assets
        --cstrike-dir "$CSTRIKE_DIR"
        --cache-dir "$CACHE_DIR"
    )
    if [[ -n "$ASSETS_ARCHIVE" ]]; then
        asset_args+=(--assets-archive "$ASSETS_ARCHIVE")
    fi
    if [[ "$FORCE" -eq 1 ]]; then
        asset_args+=(--force)
    fi
    if [[ "$WITH_YAPB" -eq 1 ]]; then
        asset_args+=(--with-yapb)
    else
        asset_args+=(--no-yapb)
    fi
    python3 "$ASSET_HELPER" "${asset_args[@]}"

    # Re-run mapcycle sync for every installed ze_*.bsp.
    local cfg_args=(configure-cstrike --repo-root "$ROOT_DIR" --hlds-dir "$HLDS_DIR")
    if [[ "$WITH_AMXX" -eq 0 ]]; then
        cfg_args+=(--no-amxx)
    fi
    if [[ "$WITH_YAPB" -eq 1 ]]; then
        cfg_args+=(--with-yapb)
    else
        cfg_args+=(--no-yapb)
    fi
    python3 "$ASSET_HELPER" "${cfg_args[@]}"
}
