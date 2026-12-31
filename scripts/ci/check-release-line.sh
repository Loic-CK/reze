#!/usr/bin/env bash
set -euo pipefail

# Branch CI guard: the VERSION line must have a matching published Git tag.
# This does not create tags or releases; it only exposes missing release pushes.
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

GITHUB_API_URL="${GITHUB_API_URL:-https://api.github.com}"
GITHUB_REPO="${GITHUB_REPO:-${GITHUB_REPOSITORY:-Loic-CK/reze}}"
VERSION_VALUE="$(tr -d '[:space:]' < VERSION)"

if [[ ! "$VERSION_VALUE" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(beta|rc)\.(0|[1-9][0-9]*))?$ ]]; then
    echo "[release-line] ERROR: invalid VERSION '${VERSION_VALUE}'." >&2
    exit 1
fi

EXPECTED_TAG="v${VERSION_VALUE}"
if [[ "${REZE_RELEASE_LINE_IGNORE_LOCAL:-0}" != "1" ]] &&
   git rev-parse -q --verify "refs/tags/${EXPECTED_TAG}^{commit}" >/dev/null 2>&1; then
    if [[ "$(git cat-file -t "refs/tags/${EXPECTED_TAG}")" == "tag" ]]; then
        TAG_MSG="$(git for-each-ref --format='%(contents)' "refs/tags/${EXPECTED_TAG}" 2>/dev/null || true)"
        if [[ -n "${TAG_MSG//[[:space:]]/}" ]]; then
            echo "[release-line] Found local annotated release tag ${EXPECTED_TAG}."
            exit 0
        fi
        echo "[release-line] ERROR: local release tag ${EXPECTED_TAG} has an empty annotation message." >&2
        exit 1
    fi
    echo "[release-line] ERROR: local release tag ${EXPECTED_TAG} is not annotated." >&2
    exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
    echo "[release-line] ERROR: cannot verify ${EXPECTED_TAG}; curl is unavailable." >&2
    exit 1
fi

ENCODED_TAG="$(python3 - "$EXPECTED_TAG" <<'PY'
import sys
from urllib.parse import quote

print(quote(sys.argv[1], safe=""))
PY
)"
TMP_RESPONSE="$(mktemp)"
TMP_TAG_OBJ="$(mktemp)"
trap 'rm -f "$TMP_RESPONSE" "$TMP_TAG_OBJ"' EXIT

CURL_ARGS=(
    -sS --max-time 12
    -H "Accept: application/vnd.github+json"
    -H "X-GitHub-Api-Version: 2022-11-28"
)
if [[ -n "${GITHUB_TOKEN:-}" ]]; then
    CURL_ARGS+=(-H "Authorization: Bearer ${GITHUB_TOKEN}")
fi

HTTP_CODE="$(
    curl "${CURL_ARGS[@]}" \
        -o "$TMP_RESPONSE" -w '%{http_code}' \
        "${GITHUB_API_URL}/repos/${GITHUB_REPO}/git/ref/tags/${ENCODED_TAG}" ||
        true
)"

if [[ "$HTTP_CODE" == "200" ]]; then
    TAG_INFO="$(python3 - "$TMP_RESPONSE" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as fh:
    ref = json.load(fh)
obj = ref.get("object") if isinstance(ref, dict) else None
if not isinstance(obj, dict) or obj.get("type") != "tag":
    raise SystemExit(1)
url = obj.get("url") or ""
sha = obj.get("sha") or ""
if not sha:
    raise SystemExit(1)
print(f"{sha}\t{url}")
PY
)" || {
        echo "[release-line] ERROR: GitHub tag ${EXPECTED_TAG} is not annotated." >&2
        exit 1
    }
    IFS=$'\t' read -r TAG_SHA TAG_OBJ_URL <<< "$TAG_INFO"
    if [[ -z "$TAG_OBJ_URL" ]]; then
        TAG_OBJ_URL="${GITHUB_API_URL}/repos/${GITHUB_REPO}/git/tags/${TAG_SHA}"
    fi
    OBJ_CODE="$(
        curl "${CURL_ARGS[@]}" \
            -o "$TMP_TAG_OBJ" -w '%{http_code}' \
            "$TAG_OBJ_URL" ||
            true
    )"
    if [[ "$OBJ_CODE" != "200" ]]; then
        echo "[release-line] ERROR: unable to inspect tag object for ${EXPECTED_TAG} (GitHub HTTP ${OBJ_CODE:-network-error})." >&2
        cat "$TMP_TAG_OBJ" >&2
        exit 1
    fi
    if python3 - "$TMP_TAG_OBJ" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as fh:
    tag = json.load(fh)
msg = tag.get("message")
if not isinstance(msg, str) or not msg.strip():
    raise SystemExit(1)
PY
    then
        echo "[release-line] GitHub annotated release tag ${EXPECTED_TAG} exists."
        exit 0
    fi
    echo "[release-line] ERROR: GitHub tag ${EXPECTED_TAG} has an empty annotation message." >&2
    exit 1
fi

if [[ "$HTTP_CODE" == "404" ]]; then
    echo "[release-line] ERROR: VERSION is ${VERSION_VALUE}, but GitHub tag ${EXPECTED_TAG} was not pushed." >&2
    echo "[release-line] Branch CI cannot substitute for the tag-triggered release pipeline." >&2
    echo "[release-line] Create the matching annotated tag and push main plus ${EXPECTED_TAG} with --follow-tags." >&2
    exit 1
fi

echo "[release-line] ERROR: unable to verify ${EXPECTED_TAG} (GitHub HTTP ${HTTP_CODE:-network-error})." >&2
cat "$TMP_RESPONSE" >&2
exit 1
