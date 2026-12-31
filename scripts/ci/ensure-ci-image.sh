#!/usr/bin/env bash
set -euo pipefail

# Pull (or locally bootstrap-build) one or more canonical CI builder images in
# parallel and export the resolved refs into $GITHUB_ENV when running in Actions.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
cd "$ROOT_DIR"

# shellcheck source=scripts/ci/images.sh
source "${SCRIPT_DIR}/images.sh"

if [[ $# -eq 0 ]]; then
    echo "Usage: scripts/ci/ensure-ci-image.sh <ci-lint|ci-native> [...]" >&2
    exit 2
fi

resolve_image() {
    local target="$1"
    case "$target" in
        ci-lint)
            printf '%s\t%s\n' "CI_LINT_IMAGE" "$CI_LINT_IMAGE"
            ;;
        ci-native)
            printf '%s\t%s\n' "CI_NATIVE_IMAGE" "$CI_NATIVE_IMAGE"
            ;;
        *)
            echo "[ci] ERROR: unknown CI builder target '${target}' (expected ci-lint or ci-native)" >&2
            return 2
            ;;
    esac
}

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

ensure_one() {
    local target="$1"
    local image="$2"
    local out_file="$3"
    if docker pull "$image"; then
        printf '%s\n' "$image" > "$out_file"
    else
        # Docker rejects @sha256: digests in -t/--tag; build and export the tag ref.
        local build_tag="${image%%@*}"
        echo "[ci] ${image} not yet published; building bootstrap target '${target}' locally as ${build_tag}..."
        docker build --platform linux/amd64 --target "$target" \
            -f scripts/docker/ci-builder.Dockerfile \
            -t "$build_tag" .
        printf '%s\n' "$build_tag" > "$out_file"
    fi
}

TARGETS=()
ENV_NAMES=()
IMAGES=()
OUT_FILES=()
for i in $(seq 1 $#); do
    target="${!i}"
    resolved="$(resolve_image "$target")"
    IFS=$'\t' read -r env_name image <<< "$resolved"
    TARGETS+=("$target")
    ENV_NAMES+=("$env_name")
    IMAGES+=("$image")
    OUT_FILES+=("${TMP_DIR}/${i}.ref")
done

if [[ ${#TARGETS[@]} -eq 1 ]]; then
    ensure_one "${TARGETS[0]}" "${IMAGES[0]}" "${OUT_FILES[0]}"
else
    PIDS=()
    for i in "${!TARGETS[@]}"; do
        ensure_one "${TARGETS[$i]}" "${IMAGES[$i]}" "${OUT_FILES[$i]}" &
        PIDS+=("$!")
    done
    FAILED=0
    for pid in "${PIDS[@]}"; do
        if ! wait "$pid"; then
            FAILED=1
        fi
    done
    if [[ "$FAILED" -ne 0 ]]; then
        echo "[ci] ERROR: one or more CI builder images failed to pull/build." >&2
        exit 1
    fi
fi

if [[ -n "${GITHUB_ENV:-}" ]]; then
    for i in "${!ENV_NAMES[@]}"; do
        resolved_ref="$(cat "${OUT_FILES[$i]}")"
        printf '%s=%s\n' "${ENV_NAMES[$i]}" "$resolved_ref" >> "$GITHUB_ENV"
    done
fi
