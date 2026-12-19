# shellcheck shell=bash
# ReZE Native deployment and Counter-Strike configuration. Definitions only.

install_reze_native() {
    echo "[install] Stage 4/6: Installing & deploying ReZE Native..."
    if git -C "$ROOT_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1 && [[ -d "$ROOT_DIR/.githooks" ]]; then
        git -C "$ROOT_DIR" config core.hooksPath .githooks || true
    fi

    local effective_mode="$MODE"
    if [[ "$effective_mode" == "auto" ]]; then
        if has_multilib_cxx; then
            effective_mode="source"
        else
            echo "[install] 32-bit C++ build toolchain not available; falling back to prebuilt release."
            effective_mode="prebuilt"
        fi
    fi

    if [[ "$effective_mode" == "source" ]]; then
        "$ROOT_DIR/scripts/fetch-sdk.sh"
        if [[ -n "${REZE_BUILD_TYPE:-}" ]]; then
            "$ROOT_DIR/scripts/build-native.sh"
        else
            "$ROOT_DIR/scripts/build-native.sh" --release
        fi
    else
        python3 "$ASSET_HELPER" install-prebuilt-reze \
            --repo-root "$ROOT_DIR" \
            --cache-dir "$CACHE_DIR"
    fi

    REZE_HLDS_ROOT="$HLDS_ROOT" "$ROOT_DIR/scripts/deploy.sh" --clean

    local cfg_args=(
        configure-cstrike
        --repo-root "$ROOT_DIR"
        --hlds-dir "$HLDS_DIR"
    )
    if [[ "$WITH_AMXX" -eq 0 ]]; then
        cfg_args+=(--no-amxx)
    fi
    if [[ "$WITH_YAPB" -eq 1 ]]; then
        cfg_args+=(--with-yapb)
    else
        cfg_args+=(--no-yapb)
    fi
    if [[ "$FORCE_CONFIGS" -eq 1 ]]; then
        cfg_args+=(--force-configs)
    fi
    if [[ -n "$ADMIN_STEAMID" ]]; then
        cfg_args+=(--admin-steamid "$ADMIN_STEAMID")
    fi
    if [[ -n "$PUBLIC_IP" ]]; then
        cfg_args+=(--public-ip "$PUBLIC_IP")
    fi
    if [[ -n "${DEFAULT_LANG:-}" ]]; then
        cfg_args+=(--lang "$DEFAULT_LANG")
    fi
    python3 "$ASSET_HELPER" "${cfg_args[@]}"
}
