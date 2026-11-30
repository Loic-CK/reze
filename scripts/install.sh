#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# ReZE Full-Stack Server & Asset Bootstrapper
#
# Installs system dependencies, SteamCMD AppID 90 (steam_legacy), ReHLDS,
# ReGameDLL_CS, Metamod-R, optional YaPB and AMX Mod X + ReAPI, ReZE Native
# (from source or prebuilt release), custom zombie/claw models, and
# ze_jurassicpark4 onto any fresh Linux host.
# ==============================================================================

REZE_REPO_URL="${REZE_REPO_URL:-https://gitlab.com/LoicCK/reze.git}"
REZE_INSTALL_DIR="${REZE_INSTALL_DIR:-$PWD/reze}"

SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"
SCRIPT_DIR=""
if [[ -n "$SCRIPT_SOURCE" && -f "$SCRIPT_SOURCE" ]]; then
    SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_SOURCE")" && pwd)"
fi

# Standalone `curl | bash` bootstrap: clone repo first and re-exec scripts/install.sh
if [[ -z "$SCRIPT_DIR" || ! -f "$SCRIPT_DIR/../VERSION" || ! -x "$SCRIPT_DIR/deploy.sh" ]]; then
    run_pkg_root() {
        if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
            "$@"
        elif command -v sudo >/dev/null 2>&1; then
            sudo "$@"
        else
            echo "[install] ERROR: root or sudo is required to install git/ca-certificates." >&2
            exit 1
        fi
    }
    if ! command -v git >/dev/null 2>&1; then
        if command -v apt-get >/dev/null 2>&1; then
            run_pkg_root apt-get update -qq
            run_pkg_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends git ca-certificates curl
        elif command -v dnf >/dev/null 2>&1; then
            run_pkg_root dnf install -y -q git ca-certificates curl
        elif command -v pacman >/dev/null 2>&1; then
            run_pkg_root pacman -Sy --noconfirm --needed git ca-certificates curl
        else
            echo "[install] ERROR: 'git' is required to clone $REZE_REPO_URL" >&2
            exit 1
        fi
    fi
    if [[ ! -d "$REZE_INSTALL_DIR/.git" ]]; then
        echo "[install] Cloning ReZE into $REZE_INSTALL_DIR ..."
        git clone "$REZE_REPO_URL" "$REZE_INSTALL_DIR"
    else
        echo "[install] Using existing ReZE repository at $REZE_INSTALL_DIR"
    fi
    exec "$REZE_INSTALL_DIR/scripts/install.sh" "$@"
fi

ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ASSET_HELPER="$ROOT_DIR/scripts/install_assets.py"

MODE="auto"            # auto | source | prebuilt
START_MODE="ask"       # ask | yes | no
WITH_AMXX=1
WITH_YAPB=0
WITH_MODELS=1
INSTALL_DEPS="auto"    # auto | yes | no
SKIP_STEAMCMD=0
UPDATE_HLDS=0
FORCE=0
FORCE_CONFIGS=0
RUN_VERIFY=1
RUN_FULL_TESTS=0
ASSUME_YES=0
ASSETS_ARCHIVE=""
PACK_ASSETS=0
PACK_OUTPUT=""
PUBLISH_ASSETS=0
ADMIN_STEAMID=""
PUBLIC_IP=""
HLDS_ROOT_ARG="${REZE_HLDS_ROOT:-}"

usage() {
    cat <<'EOF'
Usage: scripts/install.sh [OPTIONS]

Full-stack ReZE server installer (OS deps -> SteamCMD -> ReHLDS/ReGameDLL/
Metamod-R/optional YaPB/AMXX -> ReZE Native -> custom models & ze_jurassicpark4 ->
config -> port-27099 smoke verification -> optional ./start.sh).

Modes & Components:
  --mode <auto|source|prebuilt>  ReZE Native binary mode (default: auto)
  --from-source                  Alias for --mode source (fetch SDK + build C++20)
  --prebuilt                     Alias for --mode prebuilt (download verified release .so)
  --with-amxx                    Install AMX Mod X 1.10 + ReAPI coexistence (default)
  --no-amxx                      Pure zero-AMXX standalone stack
  --with-yapb                    Install optional YaPB (idle quota; native bots remain available)
  --no-yapb                      Skip YaPB installation (default; preserves existing configs)
  --no-models, --no-custom-assets
                                 Skip custom zombie models / claw viewmodels / ze_jurassicpark4
  --assets-archive <file.tar.gz> Install custom models/map from a local tarball
  --admin-steamid <STEAM_0:X:Y>  Add full-access admin to addons/reze/configs/users.ini
  --public-ip <ip>               Override IP written into server.cfg sv_downloadurl

Paths & Portability:
  --hlds-root <dir>              Directory that will contain hlds/ & steamcmd/
                                 (default: repo root, or REZE_HLDS_ROOT)
  --pack-assets [out.tar.gz]     Bundle local custom models/maps from hlds/cstrike/
                                 into a portable .tar.gz (+ .sha256) and exit
  --publish-assets               Pack assets and upload to GitLab Generic Packages
                                 (uses GITLAB_TOKEN if set, else prints curl cmd)

System & Execution Control:
  --install-deps                 Force installing OS packages (even if tools exist)
  --no-deps                      Do not invoke apt/dnf/pacman
  --skip-steamcmd                Skip SteamCMD base HLDS download/check
  --update-hlds                  Force SteamCMD +app_update 90 validate before layering
  --force                        Re-download/re-extract custom assets even if valid
  --force-configs                Overwrite server.cfg, plugins.ini, yapb.cfg, users.ini
  --verify                       Run isolated port-27099 smoke verification (default)
  --no-verify                    Skip port-27099 smoke verification
  --full-tests                   Also run all 3 isolated port-27099 scenarios
  --start                        Boot ./start.sh automatically when install finishes
  --no-start                     Do not start the server after installation
  -y, --yes                      Non-interactive mode (no prompts; implies --no-start unless --start)
  -h, --help                     Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --mode)
            [[ $# -ge 2 ]] || { echo "[install] ERROR: --mode requires an argument" >&2; exit 2; }
            MODE="$2"
            shift 2
            ;;
        --from-source)
            MODE="source"
            shift
            ;;
        --prebuilt)
            MODE="prebuilt"
            shift
            ;;
        --with-amxx)
            WITH_AMXX=1
            shift
            ;;
        --no-amxx)
            WITH_AMXX=0
            shift
            ;;
        --with-yapb)
            WITH_YAPB=1
            shift
            ;;
        --no-yapb)
            WITH_YAPB=0
            shift
            ;;
        --no-models|--no-custom-assets)
            WITH_MODELS=0
            shift
            ;;
        --assets-archive)
            [[ $# -ge 2 ]] || { echo "[install] ERROR: --assets-archive requires a path" >&2; exit 2; }
            ASSETS_ARCHIVE="$2"
            shift 2
            ;;
        --pack-assets)
            PACK_ASSETS=1
            if [[ $# -ge 2 && "$2" != -* ]]; then
                PACK_OUTPUT="$2"
                shift 2
            else
                shift
            fi
            ;;
        --publish-assets)
            PACK_ASSETS=1
            PUBLISH_ASSETS=1
            shift
            ;;
        --admin-steamid)
            [[ $# -ge 2 ]] || { echo "[install] ERROR: --admin-steamid requires a SteamID" >&2; exit 2; }
            ADMIN_STEAMID="$2"
            shift 2
            ;;
        --public-ip)
            [[ $# -ge 2 ]] || { echo "[install] ERROR: --public-ip requires an IP/hostname" >&2; exit 2; }
            PUBLIC_IP="$2"
            shift 2
            ;;
        --hlds-root)
            [[ $# -ge 2 ]] || { echo "[install] ERROR: --hlds-root requires a directory" >&2; exit 2; }
            HLDS_ROOT_ARG="$2"
            shift 2
            ;;
        --install-deps)
            INSTALL_DEPS="yes"
            shift
            ;;
        --no-deps)
            INSTALL_DEPS="no"
            shift
            ;;
        --skip-steamcmd)
            SKIP_STEAMCMD=1
            shift
            ;;
        --update-hlds)
            UPDATE_HLDS=1
            shift
            ;;
        --force)
            FORCE=1
            shift
            ;;
        --force-configs)
            FORCE_CONFIGS=1
            shift
            ;;
        --verify)
            RUN_VERIFY=1
            shift
            ;;
        --no-verify)
            RUN_VERIFY=0
            shift
            ;;
        --full-tests)
            RUN_VERIFY=1
            RUN_FULL_TESTS=1
            shift
            ;;
        --start)
            START_MODE="yes"
            shift
            ;;
        --no-start)
            START_MODE="no"
            shift
            ;;
        -y|--yes)
            ASSUME_YES=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "[install] ERROR: Unknown option: $1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

case "$MODE" in
    auto|source|prebuilt) ;;
    *)
        echo "[install] ERROR: Invalid --mode '$MODE' (expected auto|source|prebuilt)" >&2
        exit 2
        ;;
esac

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

HLDS_ROOT="$(resolve_hlds_root)"
HLDS_DIR="$HLDS_ROOT/hlds"
CSTRIKE_DIR="$HLDS_DIR/cstrike"
STEAMCMD_DIR="$HLDS_ROOT/steamcmd"
CACHE_DIR="$ROOT_DIR/build/installer-cache"

# Fast-path: portable custom-assets pack/publish mode
if [[ "$PACK_ASSETS" -eq 1 ]]; then
    if [[ -z "$PACK_OUTPUT" ]]; then
        PACK_OUTPUT="$ROOT_DIR/build/reze-assets-1.0.0.tar.gz"
    fi
    pack_args=(pack-assets --cstrike-dir "$CSTRIKE_DIR" --output "$PACK_OUTPUT")
    if [[ "$PUBLISH_ASSETS" -eq 1 ]]; then
        pack_args+=(--publish)
    fi
    python3 "$ASSET_HELPER" "${pack_args[@]}"
    exit 0
fi

run_as_root() {
    if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
        "$@"
    elif command -v sudo >/dev/null 2>&1; then
        sudo "$@"
    else
        echo "[install] ERROR: Root privileges or 'sudo' required to run: $*" >&2
        return 1
    fi
}

has_32bit_loader() {
    [[ -e /lib/ld-linux.so.2 || -e /lib32/ld-linux.so.2 || -e /lib/i386-linux-gnu/ld-linux.so.2 ]]
}

has_multilib_cxx() {
    command -v g++ >/dev/null 2>&1 || return 1
    command -v cmake >/dev/null 2>&1 || return 1
    g++ -m32 -x c++ -c -o /dev/null - <<<'int main() { return 0; }' >/dev/null 2>&1
}

has_rar_extractor() {
    command -v bsdtar >/dev/null 2>&1 || command -v unrar >/dev/null 2>&1
}

needs_system_deps() {
    has_32bit_loader || return 0
    for cmd in curl python3 tar rsync git file; do
        command -v "$cmd" >/dev/null 2>&1 || return 0
    done
    if [[ "$WITH_MODELS" -eq 1 && -z "$ASSETS_ARCHIVE" ]] && ! has_rar_extractor; then
        return 0
    fi
    if [[ "$MODE" == "source" || "$MODE" == "auto" ]] && ! has_multilib_cxx; then
        return 0
    fi
    return 1
}

install_system_deps() {
    if [[ "$INSTALL_DEPS" == "no" ]]; then
        echo "[install] Skipping OS dependency installation (--no-deps)."
        return 0
    fi
    if [[ "$INSTALL_DEPS" == "auto" ]] && ! needs_system_deps; then
        echo "[install] Stage 1/6: System dependencies already satisfied."
        return 0
    fi

    echo "[install] Stage 1/6: Installing 32-bit HLDS & build dependencies..."
    if command -v apt-get >/dev/null 2>&1; then
        local pkgs=(
            libc6:i386
            libstdc++6:i386
            curl
            python3
            tar
            xz-utils
            rsync
            git
            ca-certificates
            file
        )
        if [[ "$WITH_MODELS" -eq 1 && -z "$ASSETS_ARCHIVE" ]]; then
            pkgs+=(libarchive-tools)
        fi
        if [[ "$MODE" == "source" || "$MODE" == "auto" ]]; then
            pkgs+=(g++-multilib gcc-multilib cmake ninja-build)
        fi
        if [[ "$(uname -m)" == "x86_64" ]]; then
            run_as_root dpkg --add-architecture i386
        fi
        run_as_root apt-get update -qq
        run_as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${pkgs[@]}"
    elif command -v dnf >/dev/null 2>&1; then
        local pkgs=(
            glibc.i686
            libstdc++.i686
            libgcc.i686
            curl
            python3
            tar
            xz
            rsync
            git
            ca-certificates
            file
        )
        if [[ "$WITH_MODELS" -eq 1 && -z "$ASSETS_ARCHIVE" ]]; then
            pkgs+=(bsdtar)
        fi
        if [[ "$MODE" == "source" || "$MODE" == "auto" ]]; then
            pkgs+=(gcc-c++ glibc-devel.i686 libstdc++-devel.i686 cmake ninja-build)
        fi
        run_as_root dnf install -y -q "${pkgs[@]}"
    elif command -v pacman >/dev/null 2>&1; then
        local pkgs=(
            lib32-glibc
            lib32-gcc-libs
            curl
            python
            tar
            xz
            rsync
            git
            ca-certificates
            file
        )
        if [[ "$WITH_MODELS" -eq 1 && -z "$ASSETS_ARCHIVE" ]]; then
            pkgs+=(libarchive)
        fi
        if [[ "$MODE" == "source" || "$MODE" == "auto" ]]; then
            pkgs+=(gcc cmake ninja)
        fi
        run_as_root pacman -Sy --noconfirm --needed "${pkgs[@]}"
    else
        echo "[install] WARN: Unsupported package manager; ensure 32-bit glibc/libstdc++, curl, python3, tar, rsync, bsdtar, and build tools are installed." >&2
    fi
}

base_hlds_present() {
    [[ -f "$HLDS_DIR/hlds_run" ]] \
        && [[ -f "$HLDS_DIR/libsteam_api.so" ]] \
        && [[ -f "$HLDS_DIR/valve/halflife.wad" ]] \
        && [[ -f "$CSTRIKE_DIR/cstrike.wad" ]] \
        && [[ -f "$CSTRIKE_DIR/maps/de_dust2.bsp" ]]
}

run_steamcmd() {
    local platform="${STEAM_PLATFORM:-}"
    # The current client ships both architectures. Its i386 Steam API can crash
    # under Apple Silicon QEMU even though the i386 HLDS/toolchain probe succeeds.
    if [[ -z "$platform" && "$(uname -m)" == "x86_64" && -x "$STEAMCMD_DIR/linux64/steamcmd" ]]; then
        platform=linux64
    fi
    if [[ -n "$platform" ]]; then
        STEAM_PLATFORM="$platform" "$STEAMCMD_DIR/steamcmd.sh" "$@"
    else
        "$STEAMCMD_DIR/steamcmd.sh" "$@"
    fi
}

install_steamcmd_and_hlds() {
    if [[ "$SKIP_STEAMCMD" -eq 1 ]]; then
        if ! base_hlds_present; then
            echo "[install] ERROR: --skip-steamcmd specified, but base HLDS is missing under $HLDS_DIR" >&2
            exit 1
        fi
        echo "[install] Stage 2/6: Base HLDS already present (--skip-steamcmd)."
        return 0
    fi

    if base_hlds_present && [[ "$UPDATE_HLDS" -eq 0 ]]; then
        echo "[install] Stage 2/6: Base HLDS already present under $HLDS_DIR (use --update-hlds to re-validate)."
    else
        echo "[install] Stage 2/6: Installing SteamCMD + HLDS AppID 90 (-beta steam_legacy)..."
        if [[ ! -x "$STEAMCMD_DIR/steamcmd.sh" ]]; then
            mkdir -p "$STEAMCMD_DIR"
            curl -fsSL "https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz" \
                | tar -xz -C "$STEAMCMD_DIR"
        fi
        mkdir -p "$HLDS_DIR"
        local attempt ok=0 bootstrap_repaired=0
        local bootstrap_log="$HOME/Steam/logs/bootstrap_log.txt"
        mkdir -p "$CACHE_DIR"
        for attempt in 1 2 3 4 5; do
            echo "[install] SteamCMD AppID 90 attempt $attempt/5..."
            if run_steamcmd \
                +force_install_dir "$HLDS_DIR" \
                +login anonymous \
                +app_set_config 90 mod cstrike \
                +app_update 90 -beta steam_legacy validate \
                +quit 2>&1 | tee "$CACHE_DIR/steamcmd-output.log"; then
                if base_hlds_present; then
                    ok=1
                    break
                fi
            fi
            if [[ "$bootstrap_repaired" -eq 0 && -f "$bootstrap_log" ]] && \
                tail -20 "$bootstrap_log" | grep -q 'http error 404 (client-download.steampowered.com/client/steam_cmd_linux)'; then
                echo "[install] Legacy SteamCMD bootstrap CDN returned HTTP 404; repairing from Valve's HTTPS CDN..."
                python3 "$ASSET_HELPER" install-steamcmd \
                    --steamcmd-dir "$STEAMCMD_DIR" --cache-dir "$CACHE_DIR"
                bootstrap_repaired=1
            fi
            sleep 3
        done
        if [[ "$ok" -ne 1 ]]; then
            echo "[install] ERROR: SteamCMD failed to install base HLDS AppID 90 into $HLDS_DIR" >&2
            echo "[install] Diagnostics: $CACHE_DIR/steamcmd-output.log and $bootstrap_log" >&2
            if [[ -f "$bootstrap_log" ]]; then
                tail -12 "$bootstrap_log" >&2
            fi
            exit 1
        fi
    fi

    if [[ -f "$HLDS_DIR/steamclient.so" && ! -e "$HOME/.steam/sdk32/steamclient.so" ]]; then
        mkdir -p "$HOME/.steam/sdk32"
        ln -sf "$HLDS_DIR/steamclient.so" "$HOME/.steam/sdk32/steamclient.so"
    fi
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
        "$ROOT_DIR/scripts/build-native.sh" --release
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
    python3 "$ASSET_HELPER" "${cfg_args[@]}"
}

install_custom_assets() {
    if [[ "$WITH_MODELS" -eq 0 ]]; then
        echo "[install] Stage 5/6: Skipping custom models and maps (--no-models)."
        return 0
    fi
    echo "[install] Stage 5/6: Installing custom zombie models, claw viewmodels & ze_jurassicpark4..."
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
    fi
    python3 "$ASSET_HELPER" "${asset_args[@]}"

    # Re-run mapcycle sync if ze_jurassicpark4.bsp was newly installed
    local cfg_args=(configure-cstrike --repo-root "$ROOT_DIR" --hlds-dir "$HLDS_DIR")
    if [[ "$WITH_AMXX" -eq 0 ]]; then
        cfg_args+=(--no-amxx)
    fi
    if [[ "$WITH_YAPB" -eq 1 ]]; then
        cfg_args+=(--with-yapb)
    fi
    python3 "$ASSET_HELPER" "${cfg_args[@]}"
}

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
    local version startup_map="de_dust2"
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
    echo "  Bots        : ReZE Native (optional YaPB requested: $WITH_YAPB; existing configs preserved)"
    echo "  Admins File : $CSTRIKE_DIR/addons/reze/configs/users.ini"
    echo "  Server Cfg  : $CSTRIKE_DIR/server.cfg"
    echo "  Start Cmd   : REZE_HLDS_ROOT=\"$HLDS_ROOT\" \"$ROOT_DIR/start.sh\""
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

main
