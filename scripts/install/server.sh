# shellcheck shell=bash
# Verification, reporting, startup, and installer orchestration. Definitions only.

verify_installation() {
    if [[ "$RUN_VERIFY" -eq 0 ]]; then
        echo "[install] Stage 6/6: Verification skipped (--no-verify)."
        return 0
    fi

    echo "[install] Stage 6/6: Verifying server boot on isolated port 27099..."
    local verify_map="de_dust2"
    if [[ -f "$CSTRIKE_DIR/maps/ze_jurassicpark4.bsp" ]]; then
        verify_map="ze_jurassicpark4"
    fi

    local smoke_dir smoke_scenario
    smoke_dir="$(python3 -c 'import sys, tempfile; print(tempfile.mkdtemp(prefix="smoke-", dir=sys.argv[1]))' "$CACHE_DIR")"
    smoke_scenario="$smoke_dir/smoke.scenario"
    cat > "$smoke_scenario" <<EOF
MAP $verify_map
TIMEOUT 45
WAIT_FOR Log file started 25
SLEEP 1
CMD meta list
CMD reze_status
CMD reze_native_status
CMD quit
EXPECT ReZE Native[[:space:]]+RUN
EXPECT_NOT bad load
EXPECT_NOT FATAL ERROR
EXPECT_NOT \[ReZE-JS ERROR\]
EOF
    if REZE_HLDS_ROOT="$HLDS_ROOT" FASTDL=0 "$ROOT_DIR/tests/run_server_test.sh" --port 27099 "$smoke_scenario"; then
        rm -rf "$smoke_dir"
    else
        rm -rf "$smoke_dir"
        echo "[install] ERROR: Smoke verification failed on port 27099!" >&2
        return 1
    fi

    if [[ "$RUN_FULL_TESTS" -eq 1 ]]; then
        echo "[install] Running full isolated port-27099 test suite..."
        REZE_HLDS_ROOT="$HLDS_ROOT" FASTDL=0 "$ROOT_DIR/tests/run_server_test.sh" "$ROOT_DIR/tests/reze_native_standalone.scenario"
        if [[ -f "$CSTRIKE_DIR/maps/ze_jurassicpark4.bsp" ]]; then
            REZE_HLDS_ROOT="$HLDS_ROOT" FASTDL=0 "$ROOT_DIR/tests/run_server_test.sh" "$ROOT_DIR/tests/reze_native_jurassicpark4.scenario"
        fi
        if [[ "$WITH_AMXX" -eq 1 && -d "$CSTRIKE_DIR/addons/amxmodx" ]]; then
            REZE_HLDS_ROOT="$HLDS_ROOT" FASTDL=0 "$ROOT_DIR/tests/run_server_test.sh" "$ROOT_DIR/tests/reze_native_phase_a.scenario"
        fi
    fi
}

port_already_in_use() {
    local check_port="$1"
    if command -v ss >/dev/null 2>&1; then
        ss -lunH "sport = :${check_port}" 2>/dev/null | grep -q .
        return $?
    fi
    return 1
}

print_summary() {
    local version startup_map="de_dust2" display_port="${PORT:-27015}" connect_ip="${PUBLIC_IP:-<YOUR_SERVER_IP>}"
    version="$(tr -d ' \t\r\n' < "$ROOT_DIR/VERSION")"
    if [[ -f "$CSTRIKE_DIR/maps/ze_jurassicpark4.bsp" ]]; then
        startup_map="ze_jurassicpark4"
    fi
    echo ""
    echo "========================================================================"
    echo " ReZE v${version} Installation Complete"
    echo "========================================================================"
    echo "  Repo Root   : $ROOT_DIR"
    echo "  Server Root : $HLDS_DIR"
    echo "  Startup Map : $startup_map"
    echo "  AMX Mod X   : $([[ $WITH_AMXX -eq 1 ]] && echo 'enabled (coexistence)' || echo 'disabled (pure standalone)')"
    echo "  Bots        : YaPB (requested: $WITH_YAPB; existing configs preserved)"
    if [[ -n "${DEFAULT_LANG:-}" ]]; then
        echo "  Language    : $DEFAULT_LANG (in core.local.json)"
    fi
    echo "  Admins File : $CSTRIKE_DIR/addons/reze/configs/users.ini"
    echo "  Server Cfg  : $CSTRIKE_DIR/server.cfg"
    echo "  RCON Lookup : grep '^rcon_password' \"$CSTRIKE_DIR/server.cfg\""
    echo "  Firewall    : sudo ufw allow ${display_port}/udp && sudo ufw allow ${display_port}/tcp"
    echo "  Connect     : connect ${connect_ip}:${display_port}"
    echo "  Start Cmd   : REZE_HLDS_ROOT=\"$HLDS_ROOT\" \"$ROOT_DIR/start.sh\""
    echo "  Background  : Run inside tmux/screen, or install deploy/reze.service (systemd)"
    echo "  Live Reload : reze_reload (JSON) / reze_js_reload (JS)"
    echo "  Port Assets : ./scripts/install.sh --pack-assets"
    echo "========================================================================"
}

main() {
    install_system_deps
    install_steamcmd_and_hlds
    install_engine_stack
    install_reze_native
    install_custom_assets
    verify_installation
    print_summary

    local do_start=0
    if [[ "$START_MODE" == "yes" ]]; then
        do_start=1
    elif [[ "$START_MODE" == "ask" && "$ASSUME_YES" -eq 0 && -t 0 ]]; then
        local ans=""
        read -r -p "[install] Start the ReZE server now? [y/N] " ans || true
        case "$ans" in
            [yY]|[yY][eE][sS]) do_start=1 ;;
        esac
    fi

    if [[ "$do_start" -eq 1 ]]; then
        local target_port="${PORT:-27015}"
        if port_already_in_use "$target_port"; then
            echo "[install] WARN: UDP port $target_port is already in use; refusing to disturb running server." >&2
            echo "[install]       Start manually on another port, e.g. PORT=27016 ./start.sh" >&2
            return 0
        fi
        echo "[install] Booting ReZE server via start.sh on port $target_port..."
        exec env REZE_HLDS_ROOT="$HLDS_ROOT" "$ROOT_DIR/start.sh"
    fi
}
