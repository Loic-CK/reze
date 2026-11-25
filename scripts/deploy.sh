#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

resolve_hlds_root() {
    if [[ -n "${REZE_HLDS_ROOT:-}" && -d "${REZE_HLDS_ROOT}/hlds" ]]; then
        realpath "$REZE_HLDS_ROOT"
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
BUILD_PLUGINS_DIR="$ROOT_DIR/build/plugins"
BUILD_NATIVE_SO="$ROOT_DIR/build/native/reze_mm_i386.so"
CSTRIKE_DIR="$HLDS_ROOT/hlds/cstrike"
AMXX_DIR="$CSTRIKE_DIR/addons/amxmodx"
DEPLOY_PLUGINS_DIR="$AMXX_DIR/plugins"
DEPLOY_CONFIGS_DIR="$AMXX_DIR/configs"
DEPLOY_REZE_CONFIGS_DIR="$DEPLOY_CONFIGS_DIR/reze"
DEPLOY_LANG_DIR="$AMXX_DIR/data/lang"
DEPLOY_REZE_NATIVE_DIR="$CSTRIKE_DIR/addons/reze"
DEPLOY_REZE_NATIVE_CONFIGS_DIR="$DEPLOY_REZE_NATIVE_DIR/configs"

SRC_CONFIGS_REZE="$ROOT_DIR/configs/reze"
SRC_PLUGINS_INI="$ROOT_DIR/configs/plugins-reze.ini"
SRC_LANG_DIR="$ROOT_DIR/data/lang"
SRC_NATIVE_SCRIPTS="$ROOT_DIR/native/scripts"

RUN_BUILD=0
RUN_BUILD_NATIVE=0
CLEAN=0
DRY_RUN=0
VERIFY=1

usage() {
    cat <<'EOF'
Usage: scripts/deploy.sh [OPTIONS]

Declaratively reconciles hlds/cstrike/addons/{amxmodx,reze}/ from Git + build/.

When hlds/cstrike/addons/amxmodx is present (AMX Mod X installed):
  - Copies build/plugins/reze_*.amxx -> hlds/.../amxmodx/plugins/
  - Syncs configs/reze/              -> hlds/.../amxmodx/configs/reze/
  - Syncs configs/plugins-reze.ini   -> hlds/.../amxmodx/configs/plugins-reze.ini
    (AMXX 1.10 auto-loads plugins-*.ini; base plugins.ini is NEVER touched)
  - Syncs data/lang/reze*.txt        -> hlds/.../amxmodx/data/lang/

Always (standalone ReZE Native v2, with or without AMX Mod X):
  - Syncs configs/reze/              -> hlds/.../addons/reze/configs/
    (cascading JSON configs, so zero-AMXX servers get them too)
  - Copies build/native/reze_mm_i386.so -> hlds/.../addons/reze/dlls/ (if built)
  - Syncs native/scripts/            -> hlds/.../addons/reze/scripts/ (if present)
    (metamod/plugins.ini is NEVER modified automatically)

If amxmodx/ is missing, only the ReZE Native v2 steps above run.

Options:
  --build         Run scripts/build.sh before deploying
  --build-native  Run scripts/build-native.sh before deploying
  --clean         Remove stale deployed reze_* plugins, configs, lang, and scripts
  --dry-run       Show what would be deployed/removed without modifying hlds/
  --no-verify     Skip verifying plugins listed in configs/plugins-reze.ini exist
  -h, --help      Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --build)
            RUN_BUILD=1
            shift
            ;;
        --build-native)
            RUN_BUILD_NATIVE=1
            shift
            ;;
        --clean)
            CLEAN=1
            shift
            ;;
        --dry-run)
            DRY_RUN=1
            shift
            ;;
        --no-verify)
            VERIFY=0
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "[deploy] ERROR: Unknown option: $1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

if [[ ! -d "$CSTRIKE_DIR" ]]; then
    echo "[deploy] ERROR: cstrike directory not found at: $CSTRIKE_DIR (set REZE_HLDS_ROOT to the server root containing hlds/cstrike)" >&2
    exit 1
fi

HAS_AMXX=0
if [[ -d "$AMXX_DIR" ]]; then
    HAS_AMXX=1
else
    echo "[deploy] AMX Mod X not present; deploying ReZE Native v2 only."
fi

if [[ "$RUN_BUILD" -eq 1 ]]; then
    if [[ "$DRY_RUN" -eq 1 ]]; then
        echo "[deploy][dry-run] Would run: $ROOT_DIR/scripts/build.sh"
    else
        "$ROOT_DIR/scripts/build.sh"
    fi
fi

if [[ "$RUN_BUILD_NATIVE" -eq 1 ]]; then
    if [[ "$DRY_RUN" -eq 1 ]]; then
        echo "[deploy][dry-run] Would run: $ROOT_DIR/scripts/build-native.sh"
    else
        "$ROOT_DIR/scripts/build-native.sh"
    fi
fi

run_cmd() {
    if [[ "$DRY_RUN" -eq 1 ]]; then
        echo "[deploy][dry-run] $*"
    else
        "$@"
    fi
}

# sync_tree <src_dir> <dst_dir>: rsync (or install fallback) a whole directory
# tree, honoring --clean (--delete), --dry-run, and ignoring .gitkeep files
sync_tree() {
    local src="$1" dst="$2"
    run_cmd mkdir -p "$dst"
    local opts=(-a --exclude=.gitkeep)
    if [[ "$CLEAN" -eq 1 ]]; then
        opts+=(--delete)
    fi
    if [[ "$DRY_RUN" -eq 1 ]]; then
        opts+=(--dry-run --itemize-changes)
    fi
    if command -v rsync >/dev/null 2>&1; then
        rsync "${opts[@]}" "$src/" "$dst/"
    else
        if [[ "$CLEAN" -eq 1 ]]; then
            run_cmd rm -rf "$dst"
            run_cmd mkdir -p "$dst"
        fi
        while IFS= read -r src_file; do
            local rel="${src_file#"$src/"}"
            run_cmd mkdir -p "$dst/$(dirname "$rel")"
            run_cmd install -m 0644 "$src_file" "$dst/$rel"
        done < <(find "$src" -type f ! -name '.gitkeep' | LC_ALL=C sort)
    fi
}

# ------------------------------------------------------------------------------
# AMXX deployment steps 1-4 (skipped entirely when AMX Mod X is not installed)
# ------------------------------------------------------------------------------
PLUGINS_DEPLOYED=0
PLUGINS_REMOVED=0
CONFIGS_SYNCED=0
MANIFEST_STATUS="absent"
LANG_DEPLOYED=0
LANG_REMOVED=0

if [[ "$HAS_AMXX" -eq 1 ]]; then
    # --------------------------------------------------------------------------
    # 1. Reconcile compiled reze_*.amxx plugins
    # --------------------------------------------------------------------------
    run_cmd mkdir -p "$DEPLOY_PLUGINS_DIR"

    shopt -s nullglob
    BUILT_PLUGINS=()
    if [[ -d "$BUILD_PLUGINS_DIR" ]]; then
        BUILT_PLUGINS=("$BUILD_PLUGINS_DIR"/reze_*.amxx)
    fi

    declare -A BUILT_MAP=()
    for bin in "${BUILT_PLUGINS[@]}"; do
        base="$(basename "$bin")"
        BUILT_MAP["$base"]=1
        run_cmd install -m 0644 "$bin" "$DEPLOY_PLUGINS_DIR/$base"
        PLUGINS_DEPLOYED=$((PLUGINS_DEPLOYED + 1))
    done

    if [[ "$CLEAN" -eq 1 ]]; then
        for deployed in "$DEPLOY_PLUGINS_DIR"/reze_*.amxx; do
            base="$(basename "$deployed")"
            if [[ -z "${BUILT_MAP[$base]:-}" ]]; then
                echo "[deploy] Removing stale plugin: $base"
                run_cmd rm -f "$deployed"
                PLUGINS_REMOVED=$((PLUGINS_REMOVED + 1))
            fi
        done
    fi

    # --------------------------------------------------------------------------
    # 2. Reconcile configs/reze/ -> hlds/.../amxmodx/configs/reze/
    # --------------------------------------------------------------------------
    if [[ -d "$SRC_CONFIGS_REZE" ]]; then
        sync_tree "$SRC_CONFIGS_REZE" "$DEPLOY_REZE_CONFIGS_DIR"
        CONFIGS_SYNCED="$(find "$SRC_CONFIGS_REZE" -type f ! -name '.gitkeep' | wc -l | tr -d ' ')"
    fi

    # --------------------------------------------------------------------------
    # 3. Reconcile configs/plugins-reze.ini (NEVER touch base plugins.ini)
    # --------------------------------------------------------------------------
    if [[ -f "$SRC_PLUGINS_INI" ]]; then
        if [[ "$VERIFY" -eq 1 ]]; then
            MISSING_MANIFEST_PLUGINS=0
            while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
                # Strip comments (; or //) and leading/trailing whitespace
                line="${raw_line%%;*}"
                line="${line%%//*}"
                line="$(printf '%s' "$line" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
                [[ -z "$line" ]] && continue
                plugin_file="${line%%[[:space:]]*}"
                if [[ "$plugin_file" == reze_*.amxx && -z "${BUILT_MAP[$plugin_file]:-}" ]]; then
                    echo "[deploy] ERROR: plugins-reze.ini enables '$plugin_file' but build/plugins/$plugin_file does not exist." >&2
                    MISSING_MANIFEST_PLUGINS=$((MISSING_MANIFEST_PLUGINS + 1))
                fi
            done < "$SRC_PLUGINS_INI"
            if [[ "$MISSING_MANIFEST_PLUGINS" -gt 0 ]]; then
                echo "[deploy] Aborting manifest deploy ($MISSING_MANIFEST_PLUGINS missing plugin(s)). Run scripts/build.sh or pass --no-verify." >&2
                exit 1
            fi
        fi
        run_cmd install -m 0644 "$SRC_PLUGINS_INI" "$DEPLOY_CONFIGS_DIR/plugins-reze.ini"
        MANIFEST_STATUS="synced"
    elif [[ "$CLEAN" -eq 1 && -f "$DEPLOY_CONFIGS_DIR/plugins-reze.ini" ]]; then
        echo "[deploy] Removing stale plugins-reze.ini"
        run_cmd rm -f "$DEPLOY_CONFIGS_DIR/plugins-reze.ini"
        MANIFEST_STATUS="removed"
    fi

    # --------------------------------------------------------------------------
    # 4. Reconcile data/lang/reze*.txt -> hlds/.../amxmodx/data/lang/
    # --------------------------------------------------------------------------
    run_cmd mkdir -p "$DEPLOY_LANG_DIR"
    LANG_FILES=()
    if [[ -d "$SRC_LANG_DIR" ]]; then
        for f in "$SRC_LANG_DIR"/reze.txt "$SRC_LANG_DIR"/reze_*.txt; do
            [[ -f "$f" ]] && LANG_FILES+=("$f")
        done
    fi

    declare -A LANG_MAP=()
    for lf in "${LANG_FILES[@]}"; do
        base="$(basename "$lf")"
        LANG_MAP["$base"]=1
        run_cmd install -m 0644 "$lf" "$DEPLOY_LANG_DIR/$base"
        LANG_DEPLOYED=$((LANG_DEPLOYED + 1))
    done

    if [[ "$CLEAN" -eq 1 ]]; then
        for deployed_lf in "$DEPLOY_LANG_DIR"/reze.txt "$DEPLOY_LANG_DIR"/reze_*.txt; do
            [[ -f "$deployed_lf" ]] || continue
            base="$(basename "$deployed_lf")"
            if [[ -z "${LANG_MAP[$base]:-}" ]]; then
                echo "[deploy] Removing stale lang file: $base"
                run_cmd rm -f "$deployed_lf"
                LANG_REMOVED=$((LANG_REMOVED + 1))
            fi
        done
    fi
fi

# ------------------------------------------------------------------------------
# 5. Reconcile ReZE Native v2 (ALWAYS runs, even on standalone zero-AMXX servers):
#    configs/reze/ -> addons/reze/configs/, reze_mm_i386.so, native/scripts/
# ------------------------------------------------------------------------------
NATIVE_CONFIGS_SYNCED=0
if [[ -d "$SRC_CONFIGS_REZE" ]]; then
    sync_tree "$SRC_CONFIGS_REZE" "$DEPLOY_REZE_NATIVE_CONFIGS_DIR"
    NATIVE_CONFIGS_SYNCED="$(find "$SRC_CONFIGS_REZE" -type f ! -name '.gitkeep' | wc -l | tr -d ' ')"
fi

NATIVE_SO_STATUS="not-built"
if [[ -f "$BUILD_NATIVE_SO" ]]; then
    run_cmd mkdir -p "$DEPLOY_REZE_NATIVE_DIR/dlls"
    run_cmd install -m 0755 "$BUILD_NATIVE_SO" "$DEPLOY_REZE_NATIVE_DIR/dlls/reze_mm_i386.so"
    NATIVE_SO_STATUS="deployed"
fi

NATIVE_SCRIPTS_SYNCED=0
if [[ -d "$SRC_NATIVE_SCRIPTS" ]]; then
    sync_tree "$SRC_NATIVE_SCRIPTS" "$DEPLOY_REZE_NATIVE_DIR/scripts"
    NATIVE_SCRIPTS_SYNCED="$(find "$SRC_NATIVE_SCRIPTS" -type f ! -name '.gitkeep' | wc -l | tr -d ' ')"
fi

echo "[deploy] Reconcile complete (dry-run=$DRY_RUN, clean=$CLEAN, amxx=$HAS_AMXX):"
if [[ "$HAS_AMXX" -eq 1 ]]; then
    echo "  - Plugins : $PLUGINS_DEPLOYED deployed, $PLUGINS_REMOVED stale removed"
    echo "  - Configs : $CONFIGS_SYNCED file(s) -> amxmodx/configs/reze/"
    echo "  - Manifest: plugins-reze.ini ($MANIFEST_STATUS; base plugins.ini untouched)"
    echo "  - Lang    : $LANG_DEPLOYED deployed, $LANG_REMOVED stale removed"
else
    echo "  - AMXX    : skipped (amxmodx/ not present; ReZE Native v2 only)"
fi
echo "  - Configs : $NATIVE_CONFIGS_SYNCED file(s) -> addons/reze/configs/"
echo "  - Native  : reze_mm_i386.so ($NATIVE_SO_STATUS), $NATIVE_SCRIPTS_SYNCED script file(s) -> addons/reze/scripts/"
