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
                  Server-local files are PROTECTED and always survive --clean:
                    users.ini            per-server admin flags (addons/*/configs/reze/users.ini)
                    maps/*.local.json    per-server map overrides (loaded after maps/<map>.json)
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
# Under --clean, server-local files are PROTECTED from deletion:
#   users.ini          per-server admin flags
#   maps/*.local.json  per-server map overrides (loaded after maps/<map>.json)
PROTECTED_USERS_INI="users.ini"
PROTECTED_LOCAL_MAPS="maps/*.local.json"

# is_protected_rel <rel>: true if a dst-relative path must survive --clean
# (mirrors the rsync "protect" filter patterns above)
is_protected_rel() {
    local rel="$1"
    case "$rel" in
        users.ini|*/users.ini)
            return 0
            ;;
        maps/*.local.json)
            # rsync "*" does not cross "/": only direct children of maps/
            [[ "$rel" != maps/*/* ]] && return 0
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
        # files present only in dst survive a --clean reconcile
        opts+=(--filter="protect $PROTECTED_USERS_INI" --filter="protect $PROTECTED_LOCAL_MAPS")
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
                done < <(find "$dst" -depth -mindepth 1 -type d -empty)
            else
                find "$dst" -depth -mindepth 1 -type d -empty -delete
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

if [[ "$HAS_AMXX" -eq 1 ]]; then
    shopt -s nullglob

    if [[ "$CLEAN" -eq 1 && -d "$DEPLOY_PLUGINS_DIR" ]]; then
        for deployed in "$DEPLOY_PLUGINS_DIR"/reze_*.amxx; do
            base="$(basename "$deployed")"
            echo "[deploy] Removing retired plugin: $base"
            run_cmd rm -f "$deployed"
            PLUGINS_REMOVED=$((PLUGINS_REMOVED + 1))
        done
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

echo "[deploy] Reconcile complete (dry-run=$DRY_RUN, clean=$CLEAN, amxx=$HAS_AMXX):"
if [[ "$HAS_AMXX" -eq 1 ]]; then
    echo "  - AMXX    : $PLUGINS_REMOVED stale reze plugin(s) removed | manifest=$MANIFEST_STATUS"
    echo "  - Configs : $CONFIGS_SYNCED file(s) -> amxmodx/configs/reze/"
    echo "  - Lang    : $LANG_REMOVED stale reze*.txt removed"
else
    echo "  - AMXX    : skipped (amxmodx/ not present; ReZE Native only)"
fi
echo "  - Configs : $NATIVE_CONFIGS_SYNCED file(s) -> addons/reze/configs/"
echo "  - Native  : reze_mm_i386.so ($NATIVE_SO_STATUS), $NATIVE_SCRIPTS_SYNCED script file(s) -> addons/reze/scripts/"
