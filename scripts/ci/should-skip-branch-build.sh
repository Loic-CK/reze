#!/usr/bin/env bash
set -euo pipefail

# Decide whether a branch CI build (.github/workflows/ci.yml) can skip redundant work:
#   If a base commit range is known (PREV_SHA/BEFORE_SHA/GITHUB_EVENT_BEFORE),
#   a merge-base branch is provided (BASE_BRANCH/GITHUB_BASE_REF), or HEAD~1 is
#   available and no production inputs changed, writes .ci-skip-native so
#   docs/CI-only commits skip C++ compilation & smoke while still running
#   gitops-check and Python/JS unit tests.
#
#   Multi-commit pushes are handled via the base range or the PR merge-base
#   diff (GitHub /compare/BASE...HEAD). Without either on a shallow clone, the
#   single-commit GitHub API is only trusted when it confirms HEAD is a root
#   commit (unless REZE_CI_ALLOW_SHALLOW_PARENT_DIFF=1 and origin deepening
#   succeeds); otherwise CI fails open.
#
# Fails open on any git/API uncertainty so required checks are never skipped.
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

rm -f .ci-skip-native

API_TMP=""
cleanup() {
    if [[ -n "$API_TMP" ]]; then
        rm -f "$API_TMP"
    fi
}
trap cleanup EXIT

fetch_github_api_json() {
    local url="$1"
    if [[ -z "$API_TMP" ]]; then
        API_TMP="$(mktemp)"
    fi
    : > "$API_TMP"
    local curl_args=(
        -fsS --max-time 8
        -H "Accept: application/vnd.github+json"
        -H "X-GitHub-Api-Version: 2022-11-28"
    )
    if [[ -n "${GITHUB_TOKEN:-}" ]]; then
        curl_args+=(-H "Authorization: Bearer ${GITHUB_TOKEN}")
    fi
    curl "${curl_args[@]}" -o "$API_TMP" "$url" 2>/dev/null && [[ -s "$API_TMP" ]]
}

COMMIT_SHA="${1:-${COMMIT_SHA:-${GITHUB_SHA:-$(git rev-parse HEAD 2>/dev/null || true)}}}"
GITHUB_API_URL="${GITHUB_API_URL:-https://api.github.com}"
GITHUB_REPO="${GITHUB_REPO:-${GITHUB_REPOSITORY:-Loic-CK/reze}}"
CHECK_GITHUB_API="${REZE_CI_CHECK_GITHUB_API:-1}"

# Optional base commit for the push range. All-zero "new ref" sentinels are
# treated as no base.
BASE_SHA="${PREV_SHA:-${BEFORE_SHA:-${GITHUB_EVENT_BEFORE:-}}}"
if [[ "$BASE_SHA" =~ ^0+$ ]]; then
    BASE_SHA=""
fi
BASE_BRANCH="${BASE_BRANCH:-${GITHUB_BASE_REF:-}}"

# Parse a GitHub /compare or /commits payload ({files: [{filename, previous_filename},...]});
# truncation (>=300 entries or missing files array) fails open by emitting nothing.
parse_github_files_json() {
    python3 - "$API_TMP" <<'PY'
import json, sys
try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        data = json.load(fh)
except Exception:
    sys.exit(0)
if not isinstance(data, dict):
    sys.exit(0)
items = data.get("files")
if not isinstance(items, list) or len(items) >= 300:
    # Truncated or malformed diff payload: fail open.
    sys.exit(0)
seen = set()
for item in items:
    if not isinstance(item, dict):
        continue
    for key in ("previous_filename", "filename"):
        val = item.get(key)
        if val and val not in seen:
            seen.add(val)
            print(val)
PY
}

urlencode() {
    python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$1"
}

CHANGED_FILES=""
if [[ -n "$BASE_SHA" ]]; then
    if git rev-parse --verify --quiet "${BASE_SHA}^{commit}" >/dev/null 2>&1; then
        CHANGED_FILES="$(git diff --name-only "$BASE_SHA" "${COMMIT_SHA:-HEAD}" 2>/dev/null || true)"
    elif [[ "$CHECK_GITHUB_API" == "1" && -n "$COMMIT_SHA" ]] && command -v curl >/dev/null 2>&1; then
        if fetch_github_api_json "${GITHUB_API_URL}/repos/${GITHUB_REPO}/compare/${BASE_SHA}...${COMMIT_SHA}"; then
            CHANGED_FILES="$(parse_github_files_json)"
        fi
    fi
elif [[ -n "$BASE_BRANCH" ]]; then
    local_base=""
    if git rev-parse --verify --quiet "origin/${BASE_BRANCH}^{commit}" >/dev/null 2>&1; then
        local_base="$(git merge-base "origin/${BASE_BRANCH}" "${COMMIT_SHA:-HEAD}" 2>/dev/null || true)"
    fi
    if [[ -n "$local_base" ]]; then
        CHANGED_FILES="$(git diff --name-only "$local_base" "${COMMIT_SHA:-HEAD}" 2>/dev/null || true)"
    elif [[ "$CHECK_GITHUB_API" == "1" && -n "$COMMIT_SHA" ]] && command -v curl >/dev/null 2>&1; then
        ENC_BASE_BRANCH="$(urlencode "$BASE_BRANCH")"
        if fetch_github_api_json "${GITHUB_API_URL}/repos/${GITHUB_REPO}/compare/${ENC_BASE_BRANCH}...${COMMIT_SHA}"; then
            CHANGED_FILES="$(parse_github_files_json)"
        fi
    fi
elif git rev-parse --verify HEAD~1 >/dev/null 2>&1; then
    CHANGED_FILES="$(git diff --name-only HEAD~1 HEAD 2>/dev/null || true)"
else
    if [[ "${REZE_CI_ALLOW_SHALLOW_PARENT_DIFF:-0}" == "1" ]] \
        && [[ "$(git rev-parse --is-shallow-repository 2>/dev/null || echo false)" == "true" ]]; then
        git fetch --no-tags --deepen=1 origin >/dev/null 2>&1 \
            || { [[ -n "$COMMIT_SHA" ]] && git fetch --no-tags --depth=2 origin "$COMMIT_SHA" >/dev/null 2>&1; } \
            || true
        if git rev-parse --verify HEAD~1 >/dev/null 2>&1; then
            CHANGED_FILES="$(git diff --name-only HEAD~1 HEAD 2>/dev/null || true)"
        fi
    fi
    if [[ -z "$CHANGED_FILES" && "$CHECK_GITHUB_API" == "1" && -n "$COMMIT_SHA" ]] && command -v curl >/dev/null 2>&1; then
        if fetch_github_api_json "${GITHUB_API_URL}/repos/${GITHUB_REPO}/commits/${COMMIT_SHA}"; then
            HEAD_PARENTS="$(python3 - "$API_TMP" <<'PY'
import json, sys
try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        data = json.load(fh)
except Exception:
    print("unknown")
    sys.exit(0)
parents = data.get("parents") if isinstance(data, dict) else None
if isinstance(parents, list):
    print("yes" if parents else "no")
else:
    print("unknown")
PY
)"
            if [[ "$HEAD_PARENTS" == "yes" ]]; then
                echo "[ci-skip] Shallow clone: HEAD has parent commit(s) but no base range (PREV_SHA/BEFORE_SHA) was provided; running full CI so multi-commit pushes ending in docs cannot silently skip the build."
                exit 0
            fi
            if [[ "$HEAD_PARENTS" == "no" ]]; then
                CHANGED_FILES="$(parse_github_files_json)"
            fi
        fi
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
        scripts/discord_bot.py|\
        scripts/discord-bot.sh|\
        scripts/discord_bot/*|\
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
    echo "[ci-skip] No production inputs changed in the push range; skipping native build and package smoke (lint + unit tests still run)."
    touch .ci-skip-native
else
    echo "[ci-skip] Production inputs changed in the push range; running full CI (lint + native build + smoke)."
fi
