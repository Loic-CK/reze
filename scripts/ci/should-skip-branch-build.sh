#!/usr/bin/env bash
set -euo pipefail

# Decide whether a branch CI build (cloudbuild.yaml) can skip redundant work:
#   If HEAD~1 is available and no production inputs changed, writes
#      .ci-skip-native so docs/CI-only commits skip C++ compilation & smoke
#      while still running gitops-check and Python/JS unit tests.
#
# Fails open on any git/API uncertainty so required checks are never skipped.
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

rm -f .ci-skip-native .ci-release-tag

API_TMP=""
cleanup() {
    if [[ -n "$API_TMP" ]]; then
        rm -f "$API_TMP"
    fi
}
trap cleanup EXIT

fetch_gitlab_api_json() {
    local url="$1"
    if [[ -z "$API_TMP" ]]; then
        API_TMP="$(mktemp)"
    fi
    : > "$API_TMP"
    local curl_args=(-fsS --max-time 8)
    if [[ -n "${GITLAB_TOKEN:-}" ]]; then
        curl_args+=(-H "PRIVATE-TOKEN: ${GITLAB_TOKEN}")
    fi
    curl "${curl_args[@]}" -o "$API_TMP" "$url" 2>/dev/null && [[ -s "$API_TMP" ]]
}

COMMIT_SHA="${1:-${COMMIT_SHA:-$(git rev-parse HEAD 2>/dev/null || true)}}"
GITLAB_API_URL="${GITLAB_API_URL:-https://gitlab.com/api/v4}"
GITLAB_PROJECT_ENCODED="${GITLAB_PROJECT_ENCODED:-LoicCK%2Freze}"
CHECK_GITLAB_API="${REZE_CI_CHECK_GITLAB_TAGS:-1}"

# Beta/RC publication is driven by the always-on main branch trigger. Detecting
# only a release tag that points exactly at COMMIT_SHA ensures ordinary commits
# cannot republish an older prerelease when it is an ancestor.
VERSION_VALUE=""
if [[ -f VERSION ]]; then
    VERSION_VALUE="$(tr -d '[:space:]' < VERSION)"
fi
EXPECTED_PRERELEASE_TAG=""
if [[ "$VERSION_VALUE" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-(beta|rc)\.(0|[1-9][0-9]*)$ ]]; then
    EXPECTED_PRERELEASE_TAG="v${VERSION_VALUE}"
fi

if [[ -n "$EXPECTED_PRERELEASE_TAG" && -n "$COMMIT_SHA" ]]; then
    DIRECT_TAG="$(git tag --points-at "$COMMIT_SHA" 2>/dev/null |
        grep -Fx "$EXPECTED_PRERELEASE_TAG" | head -1 || true)"
    if [[ -n "$DIRECT_TAG" ]]; then
        printf '%s\n' "$EXPECTED_PRERELEASE_TAG" > .ci-release-tag
        echo "[ci-skip] Exact prerelease tag ${EXPECTED_PRERELEASE_TAG} is on COMMIT_SHA; main CI will publish it."
    elif [[ "$CHECK_GITLAB_API" == "1" ]] && command -v curl >/dev/null 2>&1; then
        if fetch_gitlab_api_json "${GITLAB_API_URL}/projects/${GITLAB_PROJECT_ENCODED}/repository/commits/${COMMIT_SHA}/refs?type=tag"; then
            DIRECT_TAG="$(python3 - "$API_TMP" "$EXPECTED_PRERELEASE_TAG" <<'PY'
import json, sys
try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        refs = json.load(fh)
except Exception:
    sys.exit(0)
for item in refs if isinstance(refs, list) else []:
    if str(item.get("name", "")) == sys.argv[2]:
        print(sys.argv[2])
        break
PY
)"
            if [[ -n "$DIRECT_TAG" ]]; then
                printf '%s\n' "$EXPECTED_PRERELEASE_TAG" > .ci-release-tag
                echo "[ci-skip] GitLab reports exact prerelease tag ${EXPECTED_PRERELEASE_TAG} on COMMIT_SHA; main CI will publish it."
            fi
        fi
    fi
fi

# Check if any production input changed in HEAD (docs/CI-only optimization).
#    Prefer local git diff when HEAD~1 exists; on shallow Cloud Build clones
#    (--depth=1), fall back to the GitLab commit diff API (works anonymously on
#    public repositories or with GITLAB_TOKEN).
CHANGED_FILES=""
if git rev-parse --verify HEAD~1 >/dev/null 2>&1; then
    CHANGED_FILES="$(git diff --name-only HEAD~1 HEAD 2>/dev/null || true)"
elif [[ "$CHECK_GITLAB_API" == "1" && -n "$COMMIT_SHA" ]] && command -v curl >/dev/null 2>&1; then
    if fetch_gitlab_api_json "${GITLAB_API_URL}/projects/${GITLAB_PROJECT_ENCODED}/repository/commits/${COMMIT_SHA}/diff?per_page=100"; then
        CHANGED_FILES="$(python3 - "$API_TMP" <<'PY'
import json, sys
try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        items = json.load(fh)
except Exception:
    sys.exit(0)
if not isinstance(items, list) or len(items) >= 100:
    # Truncated diff (>99 files): fail open so we never miss a production change.
    sys.exit(0)
seen = set()
for item in items:
    for key in ("old_path", "new_path"):
        val = item.get(key)
        if val and val not in seen:
            seen.add(val)
            print(val)
PY
)"
    fi
fi

if [[ -z "$CHANGED_FILES" ]]; then
    echo "[ci-skip] Unable to determine changed files; running full CI (lint + native build)."
    exit 0
fi

NEEDS_NATIVE=0
while IFS= read -r path; do
    [[ -z "$path" ]] && continue
    case "$path" in
        VERSION|\
        native/CMakeLists.txt|\
        native/src/*|\
        native/ez_compat/*|\
        native/scripts/*|\
        configs/*|\
        start.sh|\
        scripts/build-native.sh|\
        scripts/fetch-sdk.sh|\
        scripts/generate_hud_sprites.py|\
        scripts/fastdl.py|\
        scripts/fastdl.sh|\
        scripts/fastdl/*|\
        scripts/install.sh|\
        scripts/install_assets.py|\
        scripts/install/*|\
        scripts/lib/*|\
        scripts/ci/build-and-package.sh|\
        scripts/ci/package-smoke.sh|\
        scripts/ci/check-glibc.sh|\
        scripts/docker/production.Dockerfile|\
        scripts/docker/production-entrypoint.sh|\
        scripts/web/*)
            NEEDS_NATIVE=1
            break
            ;;
    esac
done <<< "$CHANGED_FILES"

if [[ "$NEEDS_NATIVE" -eq 0 ]]; then
    echo "[ci-skip] No production inputs changed in HEAD; skipping native build and package smoke (lint + unit tests still run)."
    touch .ci-skip-native
else
    echo "[ci-skip] Production inputs changed in HEAD; running full CI (lint + native build + smoke)."
fi
