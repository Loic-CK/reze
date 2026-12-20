#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# shellcheck source=scripts/lib/paths.sh
source "$ROOT_DIR/scripts/lib/paths.sh"

HLDS_ROOT="$(resolve_hlds_root)"
BUILD_NATIVE_SO="$ROOT_DIR/build/native/reze_mm_i386.so"
BUILD_EZ_AMXX_SO="$ROOT_DIR/build/native/reze_ez_amxx_i386.so"
CSTRIKE_DIR="$HLDS_ROOT/hlds/cstrike"
AMXX_DIR="$CSTRIKE_DIR/addons/amxmodx"
DEPLOY_PLUGINS_DIR="$AMXX_DIR/plugins"
DEPLOY_MODULES_DIR="$AMXX_DIR/modules"
DEPLOY_SCRIPTING_DIR="$AMXX_DIR/scripting"
DEPLOY_CONFIGS_DIR="$AMXX_DIR/configs"
DEPLOY_REZE_CONFIGS_DIR="$DEPLOY_CONFIGS_DIR/reze"
DEPLOY_LANG_DIR="$AMXX_DIR/data/lang"
DEPLOY_REZE_NATIVE_DIR="$CSTRIKE_DIR/addons/reze"
DEPLOY_REZE_NATIVE_CONFIGS_DIR="$DEPLOY_REZE_NATIVE_DIR/configs"
YAPB_CFG="$CSTRIKE_DIR/addons/yapb/conf/yapb.cfg"
YAPB_CUSTOM_CFG="$CSTRIKE_DIR/addons/yapb/conf/custom.cfg"

SRC_CONFIGS_REZE="$ROOT_DIR/configs/reze"
SRC_AMXX_XVARS_SMA="$ROOT_DIR/configs/amxx/reze_ez_xvars.sma"
SRC_NATIVE_SCRIPTS="$ROOT_DIR/native/scripts"

RUN_BUILD_NATIVE=0
CLEAN=0
DRY_RUN=0

usage() {
    cat <<'EOF'
Usage: scripts/deploy.sh [OPTIONS]

Declaratively reconciles hlds/cstrike/addons/{reze,amxmodx}/ from Git + build/.

Always (standalone ReZE Native, with or without AMX Mod X):
  - Syncs configs/reze/              -> hlds/.../addons/reze/configs/
    (cascading JSON configs, so zero-AMXX servers get them too)
  - Copies build/native/reze_mm_i386.so -> hlds/.../addons/reze/dlls/ (if built)
  - Syncs native/scripts/            -> hlds/.../addons/reze/scripts/ (if present)
    (metamod/plugins.ini is NEVER modified automatically)

When hlds/cstrike/addons/amxmodx is present (optional third-party AMXX coexistence):
  - Syncs configs/reze/              -> hlds/.../amxmodx/configs/reze/
  - With --clean, removes leftover retired reze_*.amxx, plugins-reze.ini,
    and stale reze.txt / reze_*.txt in hlds/.../amxmodx/data/lang/

Options:
  --build-native  Run scripts/build-native.sh before deploying
  --clean         Remove stale deployed reze_* plugins, plugins-reze.ini, reze*.txt lang files, and extra synced files.
                  Server-local files and custom folders are PROTECTED and always survive --clean:
                    users.ini            per-server admin flags (addons/*/configs/reze/users.ini)
                    *.local.json         per-server global config overlays (e.g. core.local.json)
                    maps/*.local.json    per-server map overrides (loaded after maps/<map>.json)
                    custom/              owner custom scripts & configs (addons/reze/{scripts,configs}/custom/)
  --dry-run       Show what would be deployed/removed without modifying hlds/
  -h, --help      Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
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
    echo "[deploy] AMX Mod X not present; deploying ReZE Native only."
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
# tree, honoring --clean (--delete), --dry-run, and ignoring .gitkeep files.
# Under --clean, server-local files and custom dirs are PROTECTED from deletion:
#   users.ini          per-server admin flags
#   *.local.json       per-server root config overlays (core.local.json, etc.)
#   maps/*.local.json  per-server map overrides (loaded after maps/<map>.json)
#   custom/***         owner custom scripts & configs
PROTECTED_USERS_INI="users.ini"
PROTECTED_LOCAL_ROOT="/*.local.json"
PROTECTED_LOCAL_MAPS="/maps/*.local.json"
PROTECTED_CUSTOM="/custom/***"

# is_protected_rel <rel>: true if a dst-relative path must survive --clean
# (mirrors the rsync "protect" filter patterns above)
is_protected_rel() {
    local rel="$1"
    case "$rel" in
        users.ini|*/users.ini)
            return 0
            ;;
        *.local.json)
            if [[ "$rel" != */* ]]; then
                return 0
            fi
            if [[ "$rel" == maps/*.local.json && "$rel" != maps/*/* ]]; then
                return 0
            fi
            ;;
        custom|custom/*)
            return 0
            ;;
    esac
    return 1
}

sync_tree() {
    local src="$1" dst="$2"
    run_cmd mkdir -p "$dst"
    local opts=(-a --exclude=.gitkeep)
    if [[ "$CLEAN" -eq 1 ]]; then
        opts+=(--delete)
        # 'protect' filters shield matching files from --delete, so server-local
        # files and custom/ dirs present only in dst survive a --clean reconcile
        opts+=(
            --filter="protect $PROTECTED_USERS_INI"
            --filter="protect $PROTECTED_LOCAL_ROOT"
            --filter="protect $PROTECTED_LOCAL_MAPS"
            --filter="protect $PROTECTED_CUSTOM"
        )
    fi
    if [[ "$DRY_RUN" -eq 1 ]]; then
        opts+=(--dry-run --itemize-changes)
    fi
    if command -v rsync >/dev/null 2>&1; then
        rsync "${opts[@]}" "$src/" "$dst/"
    else
        if [[ "$CLEAN" -eq 1 && -d "$dst" ]]; then
            # No rsync: emulate "--delete with protect filters" — remove only
            # files that exist in dst but not in src, skipping protected
            # server-local files, then prune the directories left empty
            while IFS= read -r dst_file; do
                local rel="${dst_file#"$dst/"}"
                is_protected_rel "$rel" && continue
                if [[ ! -e "$src/$rel" ]]; then
                    run_cmd rm -f "$dst_file"
                fi
            done < <(find "$dst" -type f ! -name '.gitkeep')
            if [[ "$DRY_RUN" -eq 1 ]]; then
                while IFS= read -r d; do
                    echo "[deploy][dry-run] rmdir $d"
                done < <(find "$dst" -depth -mindepth 1 -type d -empty ! -path "$dst/custom" ! -path "$dst/custom/*")
            else
                find "$dst" -depth -mindepth 1 -type d -empty ! -path "$dst/custom" ! -path "$dst/custom/*" -delete
            fi
        fi
        while IFS= read -r src_file; do
            local rel="${src_file#"$src/"}"
            run_cmd mkdir -p "$dst/$(dirname "$rel")"
            run_cmd install -m 0644 "$src_file" "$dst/$rel"
        done < <(find "$src" -type f ! -name '.gitkeep' | LC_ALL=C sort)
    fi
}

# ------------------------------------------------------------------------------
# Optional AMXX coexistence steps (clean stale retired reze_* AMXX files + configs + lang)
# ------------------------------------------------------------------------------
PLUGINS_REMOVED=0
CONFIGS_SYNCED=0
MANIFEST_STATUS="absent"
LANG_REMOVED=0
EZ_MODULE_STATUS="not-built"
EZ_XVARS_STATUS="skipped"
DEPLOY_FAILED=0

if [[ "$HAS_AMXX" -eq 1 ]]; then
    shopt -s nullglob

    if [[ "$CLEAN" -eq 1 && -d "$DEPLOY_PLUGINS_DIR" ]]; then
        for deployed in "$DEPLOY_PLUGINS_DIR"/reze_*.amxx; do
            base="$(basename "$deployed")"
            if [[ "$base" == "reze_ez_xvars.amxx" ]]; then
                continue
            fi
            echo "[deploy] Removing retired plugin: $base"
            run_cmd rm -f "$deployed"
            PLUGINS_REMOVED=$((PLUGINS_REMOVED + 1))
        done
    fi

    if [[ -f "$BUILD_EZ_AMXX_SO" ]]; then
        run_cmd mkdir -p "$DEPLOY_MODULES_DIR"
        run_cmd install -m 0755 "$BUILD_EZ_AMXX_SO" "$DEPLOY_MODULES_DIR/reze_ez_amxx_i386.so"
        EZ_MODULE_STATUS="deployed"
        MODULES_INI="$DEPLOY_CONFIGS_DIR/modules.ini"
        if [[ -f "$MODULES_INI" ]] && ! grep -Eq '^[[:space:]]*reze_ez([[:space:]]|$)' "$MODULES_INI"; then
            if [[ "$DRY_RUN" -eq 1 ]]; then
                echo "[deploy][dry-run] Would append 'reze_ez' to $MODULES_INI"
            else
                printf '\nreze_ez\n' >> "$MODULES_INI"
            fi
        fi
    fi

    if [[ -f "$SRC_AMXX_XVARS_SMA" ]]; then
        run_cmd mkdir -p "$DEPLOY_SCRIPTING_DIR" "$DEPLOY_PLUGINS_DIR"
        run_cmd install -m 0644 "$SRC_AMXX_XVARS_SMA" "$DEPLOY_SCRIPTING_DIR/reze_ez_xvars.sma"
        EZ_XVARS_STATUS="source-copied"
        AMXXPC_BIN=""
        if [[ -x "$DEPLOY_SCRIPTING_DIR/amxxpc" ]]; then
            AMXXPC_BIN="$DEPLOY_SCRIPTING_DIR/amxxpc"
        elif command -v amxxpc >/dev/null 2>&1; then
            AMXXPC_BIN="$(command -v amxxpc)"
        fi
        if [[ -n "$AMXXPC_BIN" ]]; then
            AMXXPC_DIR="$(dirname "$AMXXPC_BIN")"
            if [[ "$DRY_RUN" -eq 1 ]]; then
                echo "[deploy][dry-run] Would compile reze_ez_xvars.sma via $AMXXPC_BIN"
                EZ_XVARS_STATUS="dry-run"
            else
                AMXXPC_LOG="$(mktemp)"
                if LD_LIBRARY_PATH="$AMXXPC_DIR:${LD_LIBRARY_PATH:-}" "$AMXXPC_BIN" \
                    -i"$DEPLOY_SCRIPTING_DIR/include" \
                    "$DEPLOY_SCRIPTING_DIR/reze_ez_xvars.sma" \
                    -o"$DEPLOY_PLUGINS_DIR/reze_ez_xvars.amxx" >"$AMXXPC_LOG" 2>&1; then
                    EZ_XVARS_STATUS="compiled"
                else
                    EZ_XVARS_STATUS="compile-failed"
                    DEPLOY_FAILED=1
                    echo "[deploy] ERROR: Failed to compile reze_ez_xvars.sma via $AMXXPC_BIN:" >&2
                    if [[ -s "$AMXXPC_LOG" ]]; then
                        cat "$AMXXPC_LOG" >&2
                    else
                        echo "[deploy] ERROR: amxxpc exited non-zero with no output." >&2
                    fi
                fi
                rm -f "$AMXXPC_LOG"
            fi
        fi
    fi

    if [[ -d "$SRC_CONFIGS_REZE" ]]; then
        sync_tree "$SRC_CONFIGS_REZE" "$DEPLOY_REZE_CONFIGS_DIR"
        CONFIGS_SYNCED="$(find "$SRC_CONFIGS_REZE" -type f ! -name '.gitkeep' | wc -l | tr -d ' ')"
    fi

    if [[ "$CLEAN" -eq 1 && -f "$DEPLOY_CONFIGS_DIR/plugins-reze.ini" ]]; then
        echo "[deploy] Removing stale plugins-reze.ini"
        run_cmd rm -f "$DEPLOY_CONFIGS_DIR/plugins-reze.ini"
        MANIFEST_STATUS="removed"
    fi

    if [[ "$CLEAN" -eq 1 && -d "$DEPLOY_LANG_DIR" ]]; then
        for deployed_lf in "$DEPLOY_LANG_DIR"/reze.txt "$DEPLOY_LANG_DIR"/reze_*.txt; do
            [[ -f "$deployed_lf" ]] || continue
            echo "[deploy] Removing retired lang file: $(basename "$deployed_lf")"
            run_cmd rm -f "$deployed_lf"
            LANG_REMOVED=$((LANG_REMOVED + 1))
        done
    fi
fi

# ------------------------------------------------------------------------------
# Reconcile ReZE Native (ALWAYS runs, even on standalone zero-AMXX servers):
# configs/reze/ -> addons/reze/configs/, reze_mm_i386.so, native/scripts/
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

YAPB_CONFIG_STATUS="absent"
if [[ -f "$YAPB_CFG" || -f "$YAPB_CUSTOM_CFG" ]]; then
    if [[ "$DRY_RUN" -eq 1 ]]; then
        echo "[deploy][dry-run] Would enforce ReZE YaPB behavior and zombie-mode config"
        YAPB_CONFIG_STATUS="dry-run"
    else
        ROOT_DIR="$ROOT_DIR" python3 - "$YAPB_CFG" "$YAPB_CUSTOM_CFG" <<'PY'
import os
import sys

sys.path.insert(0, os.environ["ROOT_DIR"])
from scripts.install._dependencies import patch_yapb_cfg, patch_yapb_custom_cfg

patch_yapb_cfg(sys.argv[1], preserve_quota=True)
patch_yapb_custom_cfg(sys.argv[2])
PY
        YAPB_CONFIG_STATUS="reconciled"
    fi
fi

SPRITES_STATUS="skipped"
if [[ -f "$ROOT_DIR/scripts/generate_hud_sprites.py" ]]; then
    if [[ "$DRY_RUN" -eq 1 ]]; then
        echo "[deploy][dry-run] Would run: python3 $ROOT_DIR/scripts/generate_hud_sprites.py $CSTRIKE_DIR/sprites"
        SPRITES_STATUS="dry-run"
    else
        python3 "$ROOT_DIR/scripts/generate_hud_sprites.py" "$CSTRIKE_DIR/sprites"
        SPRITES_STATUS="generated"
    fi
fi

echo "[deploy] Reconcile complete (dry-run=$DRY_RUN, clean=$CLEAN, amxx=$HAS_AMXX):"
if [[ "$HAS_AMXX" -eq 1 ]]; then
    echo "  - AMXX    : $PLUGINS_REMOVED stale reze plugin(s) removed | manifest=$MANIFEST_STATUS | reze_ez=$EZ_MODULE_STATUS | xvars=$EZ_XVARS_STATUS"
    echo "  - Configs : $CONFIGS_SYNCED file(s) -> amxmodx/configs/reze/"
    echo "  - Lang    : $LANG_REMOVED stale reze*.txt removed"
else
    echo "  - AMXX    : skipped (amxmodx/ not present; ReZE Native only)"
fi
echo "  - Configs : $NATIVE_CONFIGS_SYNCED file(s) -> addons/reze/configs/"
echo "  - Native  : reze_mm_i386.so ($NATIVE_SO_STATUS), $NATIVE_SCRIPTS_SYNCED script file(s) -> addons/reze/scripts/"
echo "  - YaPB    : behavior/custom config ($YAPB_CONFIG_STATUS)"
echo "  - Sprites : HUD/3D Boss UI sprites ($SPRITES_STATUS -> cstrike/sprites/)"
if [[ "$DEPLOY_FAILED" -ne 0 ]]; then
    echo "[deploy] ERROR: Deploy finished with errors (see above)." >&2
    exit 1
fi
