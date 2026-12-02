#!/usr/bin/env bash
# shellcheck disable=SC2034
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
    SCRIPT_DIR="$(cd -- "$(dirname -- "$SCRIPT_SOURCE")" && pwd -P)"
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

ROOT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"
INSTALL_HELPERS_DIR="$ROOT_DIR/scripts/install"
ASSET_HELPER="$ROOT_DIR/scripts/install_assets.py"

# Helpers contain definitions only and are deliberately sourced in dependency order.
# shellcheck source=scripts/install/cli.sh
source "$INSTALL_HELPERS_DIR/cli.sh"
# shellcheck source=scripts/install/dependencies.sh
source "$INSTALL_HELPERS_DIR/dependencies.sh"
# shellcheck source=scripts/install/provision.sh
source "$INSTALL_HELPERS_DIR/provision.sh"
# shellcheck source=scripts/install/assets.sh
source "$INSTALL_HELPERS_DIR/assets.sh"
# shellcheck source=scripts/install/config.sh
source "$INSTALL_HELPERS_DIR/config.sh"
# shellcheck source=scripts/install/server.sh
source "$INSTALL_HELPERS_DIR/server.sh"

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

parse_cli_args "$@"

HLDS_ROOT="$(resolve_hlds_root "$HLDS_ROOT_ARG")"
HLDS_DIR="$HLDS_ROOT/hlds"
CSTRIKE_DIR="$HLDS_DIR/cstrike"
STEAMCMD_DIR="$HLDS_ROOT/steamcmd"
CACHE_DIR="$ROOT_DIR/build/installer-cache"

handle_asset_pack_mode

# Keep this public compatibility grouping in the entrypoint. External tests and
# operators can extract and source its exact marker blocks without loading helpers.
has_rar_extractor() {
    command -v unar >/dev/null 2>&1 &&
        { command -v 7z >/dev/null 2>&1 || command -v 7za >/dev/null 2>&1 ||
          command -v bsdtar >/dev/null 2>&1 || command -v unrar >/dev/null 2>&1; }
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
            pkgs+=(p7zip-full unar libarchive-tools)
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
            pkgs+=(p7zip unar bsdtar)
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
            pkgs+=(p7zip unarchiver libarchive)
        fi
        if [[ "$MODE" == "source" || "$MODE" == "auto" ]]; then
            pkgs+=(gcc cmake ninja)
        fi
        run_as_root pacman -Sy --noconfirm --needed "${pkgs[@]}"
    else
        echo "[install] WARN: Unsupported package manager; ensure 32-bit glibc/libstdc++, curl, python3, tar, rsync, 7z/bsdtar, and build tools are installed." >&2
    fi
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

main
