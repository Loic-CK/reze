#!/usr/bin/env bash
set -euo pipefail

# Fresh-install smoke test of the staged release tarball:
#   - verifies SHA256SUMS.txt
#   - extracts into a temporary hlds/cstrike/ layout
#   - asserts dev-only scripts/tests and scripts/types are excluded
#   - asserts FastDL sidecar, modular /rpg web assets, and HUD sprites exist
#   - boots fastdl.py on loopback and checks /healthz, /rpg, /rpg/assets/core.js
#   - re-asserts max GLIBC_* <= 2.31 on the EXTRACTED bundle binaries
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

BUNDLE="$(find build/release -maxdepth 1 -name 'reze-native-*.tar.gz' | head -1)"
if [[ -z "$BUNDLE" ]]; then
    echo "[ci-smoke] ERROR: no reze-native-*.tar.gz in build/release" >&2
    exit 1
fi
echo "[ci-smoke] Smoke-testing bundle: $BUNDLE"

(cd build/release && sha256sum -c SHA256SUMS.txt --ignore-missing)

TMP="$(mktemp -d)"
FASTDL_PID=""
cleanup() {
    if [[ -n "$FASTDL_PID" ]]; then
        kill "$FASTDL_PID" 2>/dev/null || true
        wait "$FASTDL_PID" 2>/dev/null || true
    fi
    rm -rf "$TMP"
}
trap cleanup EXIT

mkdir -p "$TMP/hlds/cstrike"
tar -xzf "$BUNDLE" -C "$TMP/hlds/cstrike"

[[ ! -e "$TMP/hlds/cstrike/addons/reze/scripts/tests" ]] || {
    echo "[ci-smoke] ERROR: scripts/tests shipped in production bundle" >&2
    exit 1
}
[[ ! -e "$TMP/hlds/cstrike/addons/reze/scripts/types" ]] || {
    echo "[ci-smoke] ERROR: scripts/types shipped in production bundle" >&2
    exit 1
}
[[ -f "$TMP/hlds/cstrike/scripts/fastdl.py" ]] || {
    echo "[ci-smoke] ERROR: scripts/fastdl.py missing from bundle" >&2
    exit 1
}
[[ -f "$TMP/hlds/cstrike/scripts/fastdl/fastdl_http.py" ]] || {
    echo "[ci-smoke] ERROR: scripts/fastdl/ helpers missing from bundle" >&2
    exit 1
}
[[ -f "$TMP/hlds/cstrike/scripts/lib/ipc_stats.py" ]] || {
    echo "[ci-smoke] ERROR: scripts/lib/ipc_stats.py missing from bundle" >&2
    exit 1
}
for rpg_entry in core.js chrome.css; do
    [[ -f "$TMP/hlds/cstrike/scripts/web/rpg/$rpg_entry" ]] || {
        echo "[ci-smoke] ERROR: required /rpg entrypoint $rpg_entry missing from bundle" >&2
        exit 1
    }
done
RPG_COUNT="$(find "$TMP/hlds/cstrike/scripts/web/rpg" -type f | wc -l | tr -d ' ')"
if [[ "$RPG_COUNT" -lt 10 ]]; then
    echo "[ci-smoke] ERROR: expected at least 10 modular /rpg assets, found $RPG_COUNT" >&2
    exit 1
fi
[[ -f "$TMP/hlds/cstrike/sprites/reze_boss_hp.spr" ]] || {
    echo "[ci-smoke] ERROR: sprites/reze_boss_hp.spr missing from bundle" >&2
    exit 1
}
[[ -f "$TMP/hlds/cstrike/sprites/reze_dmg_digits.spr" ]] || {
    echo "[ci-smoke] ERROR: sprites/reze_dmg_digits.spr missing from bundle" >&2
    exit 1
}

python3 "$TMP/hlds/cstrike/scripts/fastdl.py" --port 18080 --bind 127.0.0.1 >"$TMP/fastdl.log" 2>&1 &
FASTDL_PID=$!

ok=0
for _ in $(seq 1 20); do
    if curl -fsS http://127.0.0.1:18080/healthz >/dev/null 2>&1; then
        ok=1
        break
    fi
    sleep 0.5
done
if [[ "$ok" != "1" ]]; then
    echo "[ci-smoke] ERROR: fastdl.py /healthz not ready on 127.0.0.1:18080" >&2
    cat "$TMP/fastdl.log" >&2
    exit 1
fi

echo -n "[ci-smoke] /healthz -> "
curl -fsS http://127.0.0.1:18080/healthz
echo
CODE="$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:18080/rpg)"
echo "[ci-smoke] /rpg -> HTTP $CODE"
ASSET_CODE="$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:18080/rpg/assets/core.js)"
echo "[ci-smoke] /rpg/assets/core.js -> HTTP $ASSET_CODE"

[[ "$CODE" == "200" ]] || {
    echo "[ci-smoke] ERROR: /rpg did not return 200 (got $CODE)" >&2
    exit 1
}
[[ "$ASSET_CODE" == "200" ]] || {
    echo "[ci-smoke] ERROR: /rpg asset did not return 200 (got $ASSET_CODE)" >&2
    exit 1
}

# Verify the shipped (extracted) binaries, not the unpackaged build tree.
[[ -f "$TMP/hlds/cstrike/addons/reze/dlls/reze_mm_i386.so" ]] || {
    echo "[ci-smoke] ERROR: addons/reze/dlls/reze_mm_i386.so missing from bundle" >&2
    exit 1
}
./scripts/ci/check-glibc.sh "$TMP/hlds/cstrike/addons/reze/dlls/reze_mm_i386.so" 2.31
EZ_SO="$TMP/hlds/cstrike/addons/amxmodx/modules/reze_ez_amxx_i386.so"
if [[ -f "$EZ_SO" ]]; then
    ./scripts/ci/check-glibc.sh "$EZ_SO" 2.31
fi
echo "[ci-smoke] ALL SMOKE CHECKS PASSED."
