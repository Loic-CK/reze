# shellcheck shell=bash
# shellcheck disable=SC2034
# CLI definitions for scripts/install.sh. This file is sourced for definitions only.

usage() {
    cat <<'EOF'
Usage: scripts/install.sh [OPTIONS]

Full-stack ReZE server installer (OS deps -> SteamCMD -> ReHLDS/ReGameDLL/
Metamod-R/YaPB/optional AMXX -> ReZE Native -> custom models & ZE maps ->
config -> port-27099 smoke verification -> optional ./start.sh).

Modes & Components:
  --mode <auto|source|prebuilt>  ReZE Native binary mode (default: auto)
  --from-source                  Alias for --mode source (fetch SDK + build C++20)
  --prebuilt                     Alias for --mode prebuilt (download verified release .so)
  --with-amxx                    Install AMX Mod X 1.10 + ReAPI coexistence (default)
  --no-amxx                      Pure zero-AMXX standalone stack
  --with-yapb                    Install YaPB bots (default)
  --no-yapb                      Skip YaPB installation; preserve any existing install
  --no-models, --no-custom-assets
                                 Skip custom zombie models, claw viewmodels, and ZE maps
  --assets-archive <file.tar.gz> Install custom models/map from a local tarball
  --admin-steamid <STEAM_0:X:Y>  Add full-access admin to addons/reze/configs/users.ini
  --public-ip <ip>               Override IP written into server.cfg sv_downloadurl
  --lang <code>                  Set default in-game language (en|es|pt|tr|ro|fr)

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

Mirror Environment Overrides:
  REZE_YAPB_MIRROR_URL           Custom YaPB tarball URL tried before the default GitLab mirror
  REZE_ASSETS_URL                Override pre-packed custom assets bundle URL
  REZE_ASSETS_SHA256             Required SHA-256 when REZE_ASSETS_URL overrides the default
EOF
}

parse_cli_args() {
    # YaPB is enabled for fresh installs; explicit CLI flags below still override it.
    WITH_YAPB=1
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
            --lang)
                [[ $# -ge 2 ]] || { echo "[install] ERROR: --lang requires a language code (en|es|pt|tr|ro|fr)" >&2; exit 2; }
                DEFAULT_LANG="$2"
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
    if [[ -n "${DEFAULT_LANG:-}" ]]; then
        case "$DEFAULT_LANG" in
            en|es|pt|tr|ro|fr) ;;
            *)
                echo "[install] ERROR: Invalid --lang '$DEFAULT_LANG' (expected en|es|pt|tr|ro|fr)" >&2
                exit 2
                ;;
        esac
    fi
}
