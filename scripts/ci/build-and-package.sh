#!/usr/bin/env bash
set -euo pipefail

# Build ReZE Native (32-bit i386, Release, glibc <= 2.31) and stage the
# production release bundle under build/release/.
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-$(git log -1 --format=%ct 2>/dev/null || echo 0)}"

REF_NAME="${1:-${TAG_NAME:-${SHORT_SHA:-}}}"
if [[ -z "$REF_NAME" ]]; then
    REF_NAME="$(git rev-parse --short HEAD)"
fi
if [[ "$REF_NAME" == v* ]]; then
    VERSION_VALUE="$(tr -d '[:space:]' < VERSION)"
    if [[ "$REF_NAME" != "v${VERSION_VALUE}" ]]; then
        echo "[ci-build] ERROR: release tag ${REF_NAME} does not match VERSION ${VERSION_VALUE}" >&2
        exit 1
    fi
fi

PREBAKED_SDK="${REZE_PREBAKED_SDK_DIR:-/opt/reze-sdk}"
FETCH_SHA="$(sha256sum scripts/fetch-sdk.sh scripts/lib/paths.sh | awk '{print $1}' | sha256sum | awk '{print $1}')"

if [[ -f "$PREBAKED_SDK/.fetch-sdk.sha256" && -f "$PREBAKED_SDK/quickjs-ng/LICENSE" ]] \
   && [[ "$(cat "$PREBAKED_SDK/.fetch-sdk.sha256")" == "$FETCH_SHA" ]]; then
    echo "[ci-build] Reusing pre-baked SDKs at $PREBAKED_SDK (scripts/fetch-sdk.sh + scripts/lib/paths.sh unchanged)"
    export REZE_SDK_ROOT="$PREBAKED_SDK"
else
    echo "[ci-build] Fetching SDKs via ./scripts/fetch-sdk.sh ..."
    ./scripts/fetch-sdk.sh
    REZE_SDK_ROOT="$ROOT_DIR/sdk"
    export REZE_SDK_ROOT
fi

# Enable ccache automatically if installed and a cache directory is configured.
if command -v ccache >/dev/null 2>&1 && [[ -n "${CCACHE_DIR:-}" ]]; then
    export PATH="/usr/lib/ccache:$PATH"
fi

./scripts/build-native.sh --release
./scripts/ci/check-glibc.sh build/native/reze_mm_i386.so 2.31
./scripts/ci/check-glibc.sh build/native/reze_ez_amxx_i386.so 2.31

rm -rf build/release stage
mkdir -p \
    build/release \
    stage/addons/reze/dlls \
    stage/addons/reze/scripts \
    stage/addons/reze/configs \
    stage/addons/amxmodx/modules \
    stage/configs \
    stage/configs/amxx \
    stage/scripts/lib \
    stage/scripts/web \
    stage/licenses \
    stage/sprites

cp build/native/reze_mm_i386.so stage/addons/reze/dlls/
# Escapers-Zone AMXX compat module ships for coexistence installs; deploy.sh
# places it under addons/amxmodx/modules/ when AMXX is enabled.
cp build/native/reze_ez_amxx_i386.so stage/addons/amxmodx/modules/
cp configs/amxx/reze_ez_xvars.sma stage/configs/amxx/
# Production bundle: copy native/scripts but EXCLUDE self-test drivers and .d.ts
# type definitions (selftests are gated behind reze_enable_selftests and do not
# ship in release tarballs).
cp -a native/scripts/. stage/addons/reze/scripts/
rm -rf stage/addons/reze/scripts/tests stage/addons/reze/scripts/types
cp -a configs/reze/. stage/addons/reze/configs/
cp configs/plugins-metamod-native.ini configs/plugins-metamod-coexistence.ini stage/configs/
cp scripts/fastdl.py scripts/fastdl.sh stage/scripts/
cp -a scripts/fastdl stage/scripts/
cp scripts/lib/ipc_stats.py scripts/lib/paths.sh stage/scripts/lib/
rm -rf stage/scripts/fastdl/__pycache__ stage/scripts/lib/__pycache__
cp -a scripts/web/. stage/scripts/web/
python3 scripts/generate_hud_sprites.py stage/sprites
cp VERSION stage/

for f in LICENSE CHANGELOG.md; do
    if [[ -f "$f" ]]; then
        cp "$f" stage/
    else
        echo "[ci-build] WARN: $f not present in checkout; skipping bundle copy" >&2
    fi
done

if [[ -f "$REZE_SDK_ROOT/quickjs-ng/LICENSE" ]]; then
    cp "$REZE_SDK_ROOT/quickjs-ng/LICENSE" stage/licenses/quickjs-ng-LICENSE
else
    echo "[ci-build] ERROR: $REZE_SDK_ROOT/quickjs-ng/LICENSE missing" >&2
    exit 1
fi

for ex in configs/users.ini.example configs/server.cfg.example; do
    if [[ -f "$ex" ]]; then
        cp "$ex" stage/configs/
    else
        echo "[ci-build] WARN: $ex not present in checkout; skipping bundle copy" >&2
    fi
done

BUNDLE="reze-native-${REF_NAME}.tar.gz"
tar --sort=name \
    --mtime="@${SOURCE_DATE_EPOCH}" \
    --owner=0 \
    --group=0 \
    --numeric-owner \
    -cf - -C stage . | gzip -n > "build/release/${BUNDLE}"
cp build/native/reze_mm_i386.so build/release/reze_mm_i386.so
(
    cd build/release
    sha256sum "${BUNDLE}" reze_mm_i386.so > SHA256SUMS.txt
    sha256sum "${BUNDLE}" > "${BUNDLE}.sha256"
)

rm -rf stage
echo "[ci-build] Packaged build/release/${BUNDLE}"
ls -lh build/release/
