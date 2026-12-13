#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

PROFILE="${REZE_MAC_PROFILE:-reze-x86-hybrid}"
RUNTIME_CONTEXT="${REZE_MAC_CONTEXT:-lima-$PROFILE}"
BUILD_CONTEXT="${REZE_MAC_BUILD_CONTEXT:-desktop-linux}"
VOLUME="$("$ROOT_DIR/scripts/docker.sh" volume)"
JOBS="${REZE_BUILD_JOBS:-6}"
WATCHDOG_SCALE="${REZE_MAC_WATCHDOG_SCALE:-16}"
CACHE_ROOT="${XDG_CACHE_HOME:-$HOME/.cache}/reze"
HYBRID_SOURCE="${REZE_MAC_HYBRID_SOURCE:-$CACHE_ROOT/lima-hybrid-hypervisor}"
HYBRID_PREFIX="${REZE_MAC_HYBRID_PREFIX:-$CACHE_ROOT/hybrid}"
HYBRID_COMMIT="671dc50b19009ebc8d6907a27eb1278090526907"
GAME_PORT="${REZE_MAC_GAME_PORT:-27123}"
CROSS_IMAGE="${REZE_CROSS_IMAGE:-reze-cross:bullseye}"

usage() {
    cat <<'EOF'
Usage: scripts/mac-dev.sh <command> [args...]

Fast Apple Silicon development for ReZE. Build the i386 plugin natively with
an ARM64 i686 cross-compiler, then run HLDS inside a persistent accelerated
x86_64 Lima/Docker VM. No command switches the global Docker context.

Commands:
  setup                      Install/build pinned tools, create VM, provision HLDS
  start                      Start the prepared x86_64 VM
  build                      Cross-compile and import the current ReZE binary
  deploy                     Build and deploy current source without recompiling in VM
  test [scenario...]         Build, deploy, and run scenarios (all by default)
  server                     Build, deploy, and launch on REZE_MAC_GAME_PORT (27123)
  logs [--follow]            Show the persistent server logs
  stop                       Stop the ReZE server container
  shutdown                   Stop server container and x86_64 VM
  status                     Show VM, Docker, and server state
  help                       Show this help

Environment:
  REZE_MAC_BUILD_CONTEXT     ARM64 Docker context (default: desktop-linux)
  REZE_MAC_CONTEXT           Lima Docker context (default: lima-<profile>)
  REZE_MAC_PROFILE           Lima profile (default: reze-x86-hybrid)
  REZE_MAC_WATCHDOG_SCALE    Local emulation watchdog multiplier (default: 16)
  REZE_MAC_GAME_PORT         Persistent server port (default: 27123)
  REZE_BUILD_JOBS            Cross-build parallelism (default: 6)
  REZE_MAC_INCLUDE_UNTRACKED Include nonignored untracked source (default: unset)
  REZE_MAC_HYBRID_PREFIX     Existing Hybrid Hypervisor install prefix (optional)

The local VM is functional validation. Native x86_64 remains required for the
authoritative release/performance gate.
EOF
}

fail() {
    echo "[mac-dev] ERROR: $*" >&2
    exit 1
}

require_command() {
    command -v "$1" >/dev/null 2>&1 || fail "Missing required command: $1"
}

require_host() {
    [[ "$(uname -s)" == "Darwin" ]] || fail "This workflow requires macOS."
    [[ "$(uname -m)" == "arm64" ]] || fail "This workflow requires Apple Silicon."
    require_command docker
    require_command limactl
}

ensure_homebrew_dependencies() {
    require_command brew
    require_command git
    require_command swift
    local packages=(glib pixman libslirp ninja pkgconf lima lima-additional-guestagents)
    local missing=()
    local package
    for package in "${packages[@]}"; do
        brew list --formula "$package" >/dev/null 2>&1 || missing+=("$package")
    done
    if (( ${#missing[@]} > 0 )); then
        echo "[mac-dev] Installing Hybrid Hypervisor build dependencies: ${missing[*]}"
        brew install "${missing[@]}"
    fi
}

ensure_hybrid() {
    if [[ -x "$HYBRID_PREFIX/bin/qemu-system-x86_64.hybrid" ]]; then
        return
    fi

    ensure_homebrew_dependencies
    mkdir -p "$CACHE_ROOT"
    if [[ ! -d "$HYBRID_SOURCE/.git" ]]; then
        git clone https://github.com/lima-vm/lima-hybrid-hypervisor.git "$HYBRID_SOURCE"
    fi
    git -C "$HYBRID_SOURCE" fetch --depth=1 origin "$HYBRID_COMMIT"
    git -C "$HYBRID_SOURCE" checkout --detach "$HYBRID_COMMIT"
    (
        cd "$HYBRID_SOURCE"
        ./build.sh --prefix="$HYBRID_PREFIX"
        ./install.sh --prefix="$HYBRID_PREFIX"
    )
}

profile_exists() {
    limactl list 2>/dev/null | awk 'NR > 1 { print $1 }' | grep -Fxq "$PROFILE"
}

profile_running() {
    limactl list 2>/dev/null | awk -v p="$PROFILE" '$1 == p && $2 == "Running" { found=1 } END { exit !found }'
}

verify_profile_config() {
    local config="$HOME/.lima/$PROFILE/lima.yaml"
    [[ -f "$config" ]] || fail "Missing Lima configuration for $PROFILE."
    grep -q '^arch: x86_64$' "$config" ||
        fail "$PROFILE is not an x86_64 Lima VM."
    grep -q '^vmType: qemu$' "$config" ||
        fail "$PROFILE is not a QEMU Lima VM."
    grep -q '^mounts: null$' "$config" ||
        fail "$PROFILE has host mounts. Delete/recreate it with './scripts/mac-dev.sh setup'."
}

create_context() {
    local socket="$HOME/.lima/$PROFILE/sock/docker.sock"
    if ! docker context inspect "$RUNTIME_CONTEXT" >/dev/null 2>&1; then
        docker context create "$RUNTIME_CONTEXT" --docker "host=unix://$socket" >/dev/null
    else
        local actual
        actual="$(docker context inspect "$RUNTIME_CONTEXT" --format '{{json .Endpoints.docker.Host}}')"
        [[ "$actual" == "\"unix://$socket\"" ]] ||
            fail "$RUNTIME_CONTEXT points to $actual, expected unix://$socket."
    fi
}

verify_runtime() {
    local platform
    platform="$(docker --context "$RUNTIME_CONTEXT" info --format '{{.OSType}}/{{.Architecture}}' 2>/dev/null)"
    [[ "$platform" == "linux/x86_64" || "$platform" == "linux/amd64" ]] ||
        fail "$RUNTIME_CONTEXT is not an x86_64 Docker daemon (reported: ${platform:-unavailable})."
    [[ -f "$HOME/.lima/$PROFILE/ha.stderr.log" ]] &&
        grep -q 'hvdbt: the engine takes over' "$HOME/.lima/$PROFILE/ha.stderr.log" ||
        fail "Hybrid Hypervisor did not take over $PROFILE. Recreate the profile with 'setup'."
}

start_vm() {
    require_host
    ensure_hybrid
    export QEMU_SYSTEM_X86_64="$HYBRID_PREFIX/bin/qemu-system-x86_64.hybrid"
    if ! profile_exists; then
        limactl start --name="$PROFILE" --arch=x86_64 --vm-type=qemu \
            --mount-none --cpus=4 --memory=8 --disk=50 template:docker
    elif ! profile_running; then
        limactl start "$PROFILE"
    fi
    verify_profile_config
    create_context
    verify_runtime
}

set_docker_args() {
    local mode="$1"
    DOCKER_CMD_ARGS=(--volume "$VOLUME" --jobs "$JOBS")
    if [[ "${REZE_MAC_INCLUDE_UNTRACKED:-0}" == "1" ]]; then
        DOCKER_CMD_ARGS+=(--include-untracked)
    fi
    if [[ "$mode" == "cross" ]]; then
        DOCKER_CMD_ARGS+=(--cross-image "$CROSS_IMAGE")
    elif [[ "$mode" == "runtime" ]]; then
        DOCKER_CMD_ARGS+=(--watchdog-scale "$WATCHDOG_SCALE")
    fi
}

ensure_images() {
    set_docker_args cross
    DOCKER_CONTEXT="$BUILD_CONTEXT" "$ROOT_DIR/scripts/docker.sh" \
        "${DOCKER_CMD_ARGS[@]}" cross-image
    set_docker_args runtime
    DOCKER_CONTEXT="$RUNTIME_CONTEXT" "$ROOT_DIR/scripts/docker.sh" \
        "${DOCKER_CMD_ARGS[@]}" image
}

has_runtime_state() {
    docker --context "$RUNTIME_CONTEXT" run --rm \
        --mount "type=volume,source=$VOLUME,target=/workspace" \
        --entrypoint sh reze-dev:bullseye \
        -c 'test -x /workspace/state/hlds/hlds_run' >/dev/null 2>&1
}

setup() {
    start_vm
    ensure_images
    if ! has_runtime_state; then
        set_docker_args runtime
        DOCKER_CONTEXT="$RUNTIME_CONTEXT" "$ROOT_DIR/scripts/docker.sh" \
            "${DOCKER_CMD_ARGS[@]}" provision
    else
        echo "[mac-dev] Existing HLDS/runtime state preserved in volume $VOLUME."
    fi
    echo "[mac-dev] Ready. Next: ./scripts/mac-dev.sh test"
}

cross_build() {
    ensure_images
    set_docker_args cross
    DOCKER_CONTEXT="$BUILD_CONTEXT" "$ROOT_DIR/scripts/docker.sh" \
        "${DOCKER_CMD_ARGS[@]}" cross-build
}

import_binary() {
    local cross_volume="${VOLUME}-cross"
    docker --context "$BUILD_CONTEXT" run --rm \
        --mount "type=volume,source=$cross_volume,target=/workspace" \
        --entrypoint sh "$CROSS_IMAGE" \
        -c 'cd /workspace/state/build/native &&
            tar -cf - reze_mm_i386.so reze-source-tree.txt \
                $(test -f reze_ez_amxx_i386.so && echo reze_ez_amxx_i386.so)' |
        docker --context "$RUNTIME_CONTEXT" run --rm -i \
            --mount "type=volume,source=$VOLUME,target=/workspace" \
            --entrypoint sh reze-dev:bullseye \
            -c 'mkdir -p /workspace/state/build/native &&
                tar -xf - -C /workspace/state/build/native'
}

build_current() {
    cross_build
    import_binary
    echo "[mac-dev] Imported source-fingerprinted reze_mm_i386.so into $RUNTIME_CONTEXT."
}

prepare_current() {
    start_vm
    ensure_images
    has_runtime_state || fail "Runtime is not provisioned. Run ./scripts/mac-dev.sh setup first."
    build_current
}

deploy_current() {
    prepare_current
    set_docker_args runtime
    DOCKER_CONTEXT="$RUNTIME_CONTEXT" "$ROOT_DIR/scripts/docker.sh" \
        "${DOCKER_CMD_ARGS[@]}" deploy
}

run_tests() {
    prepare_current
    set_docker_args runtime
    DOCKER_CONTEXT="$RUNTIME_CONTEXT" "$ROOT_DIR/scripts/docker.sh" \
        "${DOCKER_CMD_ARGS[@]}" test --no-native-build "$@"
}

start_server() {
    prepare_current
    if ! [[ "$GAME_PORT" =~ ^[0-9]+$ ]] ||
       (( GAME_PORT < 1 || GAME_PORT > 65535 || GAME_PORT == 27015 )); then
        fail "REZE_MAC_GAME_PORT must be 1..65535 and must not be 27015."
    fi
    set_docker_args runtime
    DOCKER_CONTEXT="$RUNTIME_CONTEXT" "$ROOT_DIR/scripts/docker.sh" \
        "${DOCKER_CMD_ARGS[@]}" server --no-prepare --game-port "$GAME_PORT"
}

show_logs() {
    start_vm
    DOCKER_CONTEXT="$RUNTIME_CONTEXT" "$ROOT_DIR/scripts/docker.sh" logs "$@"
}

stop_server() {
    if profile_running; then
        DOCKER_CONTEXT="$RUNTIME_CONTEXT" "$ROOT_DIR/scripts/docker.sh" stop 2>/dev/null || true
    fi
}

shutdown() {
    stop_server
    if profile_running; then
        limactl stop "$PROFILE"
    fi
}

status() {
    limactl list
    if profile_running; then
        docker --context "$RUNTIME_CONTEXT" ps \
            --format 'container={{.Names}} status={{.Status}} ports={{.Ports}}'
        docker --context "$RUNTIME_CONTEXT" info \
            --format 'docker=linux/{{.Architecture}} cpus={{.NCPU}} memory={{.MemTotal}}'
    fi
}

command="${1:-help}"
shift || true
case "$command" in
    setup) setup ;;
    start) start_vm ;;
    build) start_vm; build_current ;;
    deploy) deploy_current ;;
    test) run_tests "$@" ;;
    server) start_server ;;
    logs) show_logs "$@" ;;
    stop) stop_server ;;
    shutdown) shutdown ;;
    status) status ;;
    help|-h|--help) usage ;;
    *) usage >&2; fail "Unknown command: $command" ;;
esac
