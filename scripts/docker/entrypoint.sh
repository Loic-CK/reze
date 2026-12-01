#!/usr/bin/env bash
set -euo pipefail

action="${1:-doctor}"
shift || true
case "$action" in
    doctor|build|check|prepare|provision|test|verify) ;;
    *) echo "[docker] ERROR: unsupported action: $action" >&2; exit 2 ;;
esac

mkdir -p state/home state/scratch state/build state/logs
export CMAKE_BUILD_PARALLEL_LEVEL="${REZE_BUILD_JOBS:-2}"
export MAKEFLAGS="-j${REZE_BUILD_JOBS:-2}"

# Running this probe catches Docker backends that emulate amd64 but not i386.
printf 'int main(void) { return 0; }\n' | gcc -m32 -x c - -o state/scratch/i386-probe
if ! state/scratch/i386-probe; then
    echo "[docker] ERROR: this Docker backend cannot execute i386 ELF binaries." >&2
    echo "[docker] Enable x86 emulation in Docker Desktop, or use a Linux x86_64 Docker context." >&2
    exit 1
fi
rm state/scratch/i386-probe
if [[ "$action" == doctor ]]; then
    echo "[docker] OK: Linux amd64 toolchain and i386 execution; no host ports published."
    exit 0
fi

# Source and .git are disposable; only state/ persists. No host checkout is mounted.
rm -rf source input
tar -xf - --no-same-owner
cd source
ln -s /workspace/state/build build
git init -q
git add --all

provision() {
    ./scripts/install.sh --from-source --no-deps --no-start --no-verify --yes "$@"
}

deploy() {
    ./scripts/fetch-sdk.sh
    ./scripts/deploy.sh --build-native --clean
}

run_tests() {
    if [[ $# -eq 0 ]]; then
        set -- tests/reze_native_standalone.scenario \
            tests/reze_native_jurassicpark4.scenario tests/reze_native_phase_a.scenario
    fi
    local scenario name map
    for scenario in "$@"; do
        [[ -f "$scenario" ]] || { echo "[docker] Missing scenario: $scenario" >&2; return 1; }
        # start.sh normally falls back to de_dust2; tests must fail rather than
        # silently passing an intended map test against the wrong BSP.
        while read -r directive map _; do
            if [[ "$directive" == MAP && ! -f "$REZE_HLDS_ROOT/hlds/cstrike/maps/$map.bsp" ]]; then
                echo "[docker] Missing scenario map $map; run ./scripts/docker.sh provision first." >&2
                return 1
            fi
        done < "$scenario"
        name="$(basename "$scenario" .scenario)"
        FASTDL=0 PORT=27099 ./tests/run_server_test.sh --port 27099 \
            --log-dir "/workspace/state/logs/$name" "$scenario"
    done
}

case "$action" in
    build)
        ./scripts/fetch-sdk.sh
        ./scripts/build-native.sh --release
        ;;
    check) ./scripts/gitops-check.sh --skip-build ;;
    prepare)
        provision "$@"
        deploy
        ./scripts/gitops-check.sh
        ;;
    provision) provision "$@" ;;
    test)
        deploy
        run_tests "$@"
        ;;
    verify)
        provision "$@"
        deploy
        ./scripts/gitops-check.sh
        run_tests
        ;;
esac
