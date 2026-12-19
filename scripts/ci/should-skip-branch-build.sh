#!/usr/bin/env bash
set -euo pipefail

# Decide whether a branch CI build (cloudbuild.yaml) can skip redundant work:
#   If a base commit range is known (PREV_SHA/BEFORE_SHA), a merge-base branch
#   is provided (BASE_BRANCH, populated by Cloud Build MR triggers via
#   $_BASE_BRANCH), or HEAD~1 is available and no production inputs changed,
#   writes .ci-skip-native so docs/CI-only commits skip C++ compilation & smoke
#   while still running gitops-check and Python/JS unit tests.
#
#   Multi-commit pushes are handled via the PREV_SHA/BEFORE_SHA base range or
#   the MR merge-base diff (compare?straight=false). Without either on a
#   shallow clone, the single-commit GitLab diff API is only trusted when it
#   confirms HEAD is a root commit (unless the caller explicitly guarantees
#   single-commit pushes via REZE_CI_ALLOW_SHALLOW_PARENT_DIFF=1 and origin
#   deepening succeeds); otherwise CI fails open.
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
GITLAB_PROJECT_ENCODED="${GITLAB_PROJECT_ENCODED:-reze-cs%2Freze}"
CHECK_GITLAB_API="${REZE_CI_CHECK_GITLAB_TAGS:-1}"

# Optional base commit for the push range (GitLab push webhooks provide
# BEFORE_SHA; Cloud Build triggers can forward it as PREV_SHA). All-zero
# "new ref" sentinels are treated as no base.
BASE_SHA="${PREV_SHA:-${BEFORE_SHA:-}}"
if [[ "$BASE_SHA" =~ ^0+$ ]]; then
    BASE_SHA=""
fi

# Parse a GitLab diff-list JSON payload (list of {old_path,new_path,...});
# truncation (>99 entries) fails open by emitting nothing.
parse_gitlab_diff_list() {
    python3 - "$API_TMP" <<'PY'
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
}

urlencode() {
    python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$1"
}

# Parse a GitLab /repository/compare JSON payload ({diffs: [{old_path,new_path},...]});
# truncation (>99 entries) or malformed JSON fails open by emitting nothing.
parse_gitlab_compare_diffs() {
    python3 - "$API_TMP" <<'PY'
import json, sys
try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        data = json.load(fh)
except Exception:
    sys.exit(0)
items = data.get("diffs") if isinstance(data, dict) else None
if not isinstance(items, list) or len(items) >= 100:
    # Truncated or malformed compare payload: fail open.
    sys.exit(0)
seen = set()
for item in items:
    for key in ("old_path", "new_path"):
        val = item.get(key)
        if val and val not in seen:
            seen.add(val)
            print(val)
PY
}

# Check if any production input changed across the push/MR range (docs/CI-only
# optimization). Preference order:
#   1. Explicit base range (PREV_SHA/BEFORE_SHA): local diff when reachable,
#      else GitLab compare API (works on shallow clones).
#   2. Base branch (BASE_BRANCH, e.g. Cloud Build MR $_BASE_BRANCH): local
#      git merge-base diff when origin/<branch> exists, else GitLab compare API
#      with straight=false (3-dot merge-base diff).
#   3. Local HEAD~1 diff when the parent commit already exists.
#   4. Shallow clone without base range/branch: optionally deepen HEAD~1 only
#      when REZE_CI_ALLOW_SHALLOW_PARENT_DIFF=1 (single-commit push guarantee),
#      else trust the single-commit diff API solely for root commits and fail
#      open otherwise so multi-commit pushes ending in docs never skip builds.
CHANGED_FILES=""
if [[ -n "$BASE_SHA" ]]; then
    if git rev-parse --verify --quiet "${BASE_SHA}^{commit}" >/dev/null 2>&1; then
        CHANGED_FILES="$(git diff --name-only "$BASE_SHA" "${COMMIT_SHA:-HEAD}" 2>/dev/null || true)"
    elif [[ "$CHECK_GITLAB_API" == "1" && -n "$COMMIT_SHA" ]] && command -v curl >/dev/null 2>&1; then
        if fetch_gitlab_api_json "${GITLAB_API_URL}/projects/${GITLAB_PROJECT_ENCODED}/repository/compare?from=${BASE_SHA}&to=${COMMIT_SHA}&per_page=100"; then
            CHANGED_FILES="$(parse_gitlab_compare_diffs)"
        fi
    fi
elif [[ -n "${BASE_BRANCH:-}" ]]; then
    local_base=""
    if git rev-parse --verify --quiet "origin/${BASE_BRANCH}^{commit}" >/dev/null 2>&1; then
        local_base="$(git merge-base "origin/${BASE_BRANCH}" "${COMMIT_SHA:-HEAD}" 2>/dev/null || true)"
    fi
    if [[ -n "$local_base" ]]; then
        CHANGED_FILES="$(git diff --name-only "$local_base" "${COMMIT_SHA:-HEAD}" 2>/dev/null || true)"
    elif [[ "$CHECK_GITLAB_API" == "1" && -n "$COMMIT_SHA" ]] && command -v curl >/dev/null 2>&1; then
        ENC_BASE_BRANCH="$(urlencode "$BASE_BRANCH")"
        if fetch_gitlab_api_json "${GITLAB_API_URL}/projects/${GITLAB_PROJECT_ENCODED}/repository/compare?from=${ENC_BASE_BRANCH}&to=${COMMIT_SHA}&straight=false&per_page=100"; then
            CHANGED_FILES="$(parse_gitlab_compare_diffs)"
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
    if [[ -z "$CHANGED_FILES" && "$CHECK_GITLAB_API" == "1" && -n "$COMMIT_SHA" ]] && command -v curl >/dev/null 2>&1; then
        if fetch_gitlab_api_json "${GITLAB_API_URL}/projects/${GITLAB_PROJECT_ENCODED}/repository/commits/${COMMIT_SHA}"; then
            HEAD_PARENTS="$(python3 - "$API_TMP" <<'PY'
import json, sys
try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        data = json.load(fh)
except Exception:
    print("unknown")
    sys.exit(0)
parents = data.get("parent_ids") if isinstance(data, dict) else None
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
            if [[ "$HEAD_PARENTS" == "no" ]] \
                && fetch_gitlab_api_json "${GITLAB_API_URL}/projects/${GITLAB_PROJECT_ENCODED}/repository/commits/${COMMIT_SHA}/diff?per_page=100"; then
                CHANGED_FILES="$(parse_gitlab_diff_list)"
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
