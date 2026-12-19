#!/usr/bin/env bash
set -euo pipefail

IMAGE_BASE="${REZE_TEST_IMAGE_BASE:-registry.gitlab.com/reze-cs/reze/server}"
TAG="${REZE_TEST_TAG:-latest}"
IMAGE_OVERRIDE="${REZE_TEST_IMAGE:-}"
CLI_TAG=0
CLI_IMAGE=0
CONTAINER="${REZE_TEST_CONTAINER:-reze-test}"
VOLUME="${REZE_TEST_VOLUME:-reze-test-data}"
HOST_IP="${REZE_TEST_HOST_IP:-0.0.0.0}"
HOST_PORT="${REZE_TEST_PORT:-27099}"
ENV_FILE="${REZE_TEST_ENV_FILE:-}"
MAP="${REZE_TEST_MAP:-}"
MAXPLAYERS="${REZE_TEST_MAXPLAYERS:-}"
STARTUP_WAIT="${REZE_TEST_STARTUP_WAIT:-10}"
EXTRA_ARGS=()
DRY_RUN=0

usage() {
    cat <<'EOF'
Usage: scripts/update-test-server.sh [OPTIONS] [-- HLDS_ARGS...]

Pull the latest ReZE server image, replace only the named test container, and
restart it with its existing Docker volume.

Options:
  --tag TAG          Image tag (default: latest)
  --image IMAGE      Full image reference; overrides --tag
  --name NAME        Container name (default: reze-test)
  --volume NAME      Persistent Docker volume (default: reze-test-data)
  --host-ip IP       Host bind address (default: 0.0.0.0)
  --port PORT        Host game port (default: 27099; 27015 is refused)
  --env-file FILE    Pass an additional Docker env file
  --map MAP          Set the server map
  --maxplayers N     Set maxplayers (1..32)
  --dry-run          Print the Docker commands without changing anything
  -h, --help         Show this help

Environment:
  REZE_TEST_TAG, REZE_TEST_IMAGE, REZE_TEST_CONTAINER, REZE_TEST_VOLUME,
  REZE_TEST_HOST_IP, REZE_TEST_PORT, REZE_TEST_ENV_FILE, REZE_TEST_MAP,
  REZE_TEST_MAXPLAYERS, REZE_TEST_STARTUP_WAIT
EOF
}

fail() {
    echo "[reze-test] ERROR: $*" >&2
    exit 2
}

print_command() {
    printf '  '
    printf '%q ' "$@"
    printf '\n'
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --tag)
            [[ $# -ge 2 ]] || fail "--tag requires a value"
            [[ "$2" != -* ]] || fail "--tag must not start with '-'"
            TAG="$2"
            CLI_TAG=1
            shift 2
            ;;
        --image)
            [[ $# -ge 2 ]] || fail "--image requires a value"
            [[ "$2" != -* ]] || fail "--image must not start with '-'"
            IMAGE_OVERRIDE="$2"
            CLI_IMAGE=1
            shift 2
            ;;
        --name)
            [[ $# -ge 2 ]] || fail "--name requires a value"
            CONTAINER="$2"
            shift 2
            ;;
        --volume)
            [[ $# -ge 2 ]] || fail "--volume requires a value"
            VOLUME="$2"
            shift 2
            ;;
        --host-ip)
            [[ $# -ge 2 ]] || fail "--host-ip requires a value"
            HOST_IP="$2"
            shift 2
            ;;
        --port)
            [[ $# -ge 2 ]] || fail "--port requires a value"
            HOST_PORT="$2"
            shift 2
            ;;
        --env-file)
            [[ $# -ge 2 ]] || fail "--env-file requires a value"
            ENV_FILE="$2"
            shift 2
            ;;
        --map)
            [[ $# -ge 2 ]] || fail "--map requires a value"
            MAP="$2"
            shift 2
            ;;
        --maxplayers)
            [[ $# -ge 2 ]] || fail "--maxplayers requires a value"
            MAXPLAYERS="$2"
            shift 2
            ;;
        --dry-run)
            DRY_RUN=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        --)
            shift
            EXTRA_ARGS=("$@")
            break
            ;;
        *)
            fail "Unknown option '$1' (put HLDS arguments after --)"
            ;;
    esac
done

(( CLI_TAG == 0 || CLI_IMAGE == 0 )) ||
    fail "--image and --tag cannot be used together"
if (( CLI_TAG == 1 )); then
    IMAGE_OVERRIDE=""
fi
IMAGE="${IMAGE_OVERRIDE:-$IMAGE_BASE:$TAG}"

command -v docker >/dev/null 2>&1 || fail "docker is required"
[[ "$CONTAINER" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] ||
    fail "invalid container name '$CONTAINER'"
[[ "$VOLUME" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] ||
    fail "invalid Docker volume name '$VOLUME'"
[[ "$HOST_PORT" =~ ^[0-9]+$ ]] ||
    fail "port must be numeric"
HOST_PORT="$((10#$HOST_PORT))"
(( HOST_PORT >= 1 && HOST_PORT <= 65535 )) ||
    fail "port must be between 1 and 65535"
(( HOST_PORT != 27015 )) ||
    fail "port 27015 is reserved for the live server; choose an isolated test port"
if [[ -n "$MAXPLAYERS" ]]; then
    [[ "$MAXPLAYERS" =~ ^[0-9]+$ ]] || fail "maxplayers must be numeric"
    MAXPLAYERS="$((10#$MAXPLAYERS))"
    (( MAXPLAYERS >= 1 && MAXPLAYERS <= 32 )) ||
        fail "maxplayers must be between 1 and 32"
fi
[[ "$STARTUP_WAIT" =~ ^[0-9]+$ ]] ||
    fail "startup wait must be numeric"
STARTUP_WAIT="$((10#$STARTUP_WAIT))"
(( STARTUP_WAIT >= 1 && STARTUP_WAIT <= 60 )) ||
    fail "startup wait must be between 1 and 60 seconds"
if [[ -n "$ENV_FILE" && ! -r "$ENV_FILE" ]]; then
    fail "env file is not readable: $ENV_FILE"
fi

RUN_ARGS=(
    docker container run
    --detach
    --init
    --cap-drop ALL
    --security-opt no-new-privileges
    --name "$CONTAINER"
    --restart unless-stopped
    --platform linux/amd64
    --publish "$HOST_IP:$HOST_PORT:27099/udp"
    --publish "$HOST_IP:$HOST_PORT:27099/tcp"
    --volume "$VOLUME:/data"
)
[[ -n "$ENV_FILE" ]] && RUN_ARGS+=(--env-file "$ENV_FILE")
[[ -n "$MAP" ]] && RUN_ARGS+=(--env "MAP=$MAP")
[[ -n "$MAXPLAYERS" ]] && RUN_ARGS+=(--env "MAXPLAYERS=$MAXPLAYERS")
RUN_ARGS+=("$IMAGE")
if (( ${#EXTRA_ARGS[@]} > 0 )); then
    RUN_ARGS+=("${EXTRA_ARGS[@]}")
fi

if [[ "$DRY_RUN" == "1" ]]; then
    print_command docker image pull "$IMAGE"
    print_command docker volume create "$VOLUME"
    print_command docker container rm --force "$CONTAINER"
    print_command "${RUN_ARGS[@]}"
    exit 0
fi

echo "[reze-test] Pulling $IMAGE"
docker image pull "$IMAGE"
docker volume create "$VOLUME" >/dev/null

if docker container inspect "$CONTAINER" >/dev/null 2>&1; then
    PORT_BINDINGS="$(
        docker container inspect --format '{{json .HostConfig.PortBindings}}' "$CONTAINER"
    )"
    if grep -Eq '"HostPort"[[:space:]]*:[[:space:]]*"27015"' <<<"$PORT_BINDINGS"; then
        fail "refusing to replace $CONTAINER because it is bound to live port 27015"
    fi
    NETWORK_MODE="$(
        docker container inspect --format '{{json .HostConfig.NetworkMode}}' "$CONTAINER"
    )"
    if [[ "$NETWORK_MODE" == '"host"' ]]; then
        fail "refusing to replace $CONTAINER because it uses host networking; test containers must use isolated bridge networking"
    fi
    echo "[reze-test] Replacing existing container $CONTAINER"
    docker container rm --force "$CONTAINER" >/dev/null
fi

echo "[reze-test] Starting $CONTAINER on $HOST_IP:$HOST_PORT"
RUN_ID="$("${RUN_ARGS[@]}")"
HEALTH_STATUS="unknown"
for (( second = 1; second <= STARTUP_WAIT; second++ )); do
    STATE="$(
        docker container inspect \
            --format '{{.State.Running}} {{.RestartCount}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' \
            "$CONTAINER" 2>/dev/null || true
    )"
    RUNNING=""
    RESTART_COUNT=""
    HEALTH_STATUS=""
    read -r RUNNING RESTART_COUNT HEALTH_STATUS <<<"$STATE" || true
    if [[ "$RUNNING" != "true" || "${RESTART_COUNT:-1}" != "0" ]]; then
        echo "[reze-test] Container failed during startup (running=${RUNNING:-unknown} restarts=${RESTART_COUNT:-unknown} health=${HEALTH_STATUS:-unknown}); recent logs:" >&2
        docker container logs --tail 100 "$CONTAINER" >&2 || true
        exit 1
    fi
    case "${HEALTH_STATUS:-none}" in
        healthy)
            echo "[reze-test] Healthcheck reported healthy (${second}s/${STARTUP_WAIT}s)"
            break
            ;;
        unhealthy)
            echo "[reze-test] Container healthcheck reported unhealthy; recent logs:" >&2
            docker container inspect --format '{{range .State.Health.Log}}{{.ExitCode}}: {{.Output}}{{end}}' "$CONTAINER" >&2 || true
            docker container logs --tail 100 "$CONTAINER" >&2 || true
            exit 1
            ;;
        starting)
            ;;
        none)
            # Legacy image without HEALTHCHECK: Running=true && RestartCount=0 already verified.
            ;;
        *)
            echo "[reze-test] Unexpected health status '${HEALTH_STATUS}'; continuing startup check" >&2
            ;;
    esac
    sleep 1
done

if [[ "$HEALTH_STATUS" == "starting" ]]; then
    echo "[reze-test] WARNING: Container is running but healthcheck is still 'starting' after ${STARTUP_WAIT}s (may still be bootstrapping HLDS)" >&2
elif [[ "$HEALTH_STATUS" == "none" ]]; then
    echo "[reze-test] Note: image has no HEALTHCHECK (legacy); verified Running=true RestartCount=0"
fi

IMAGE_VERSION="$(
    docker image inspect --format \
        '{{ index .Config.Labels "org.opencontainers.image.version" }}' \
        "$IMAGE" 2>/dev/null || true
)"
echo "[reze-test] Running container ${RUN_ID:0:12} image=$IMAGE version=${IMAGE_VERSION:-unknown} health=${HEALTH_STATUS:-unknown}"
echo "[reze-test] Logs: docker logs -f $CONTAINER"
