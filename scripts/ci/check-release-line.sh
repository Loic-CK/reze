#!/usr/bin/env bash
set -euo pipefail

# Branch CI guard: the VERSION line must have a matching published Git tag.
# This does not create tags or releases; it only exposes missing release pushes.
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

GITLAB_API_URL="${GITLAB_API_URL:-https://gitlab.com/api/v4}"
GITLAB_PROJECT_ENCODED="${GITLAB_PROJECT_ENCODED:-reze-cs%2Freze}"
VERSION_VALUE="$(tr -d '[:space:]' < VERSION)"

if [[ ! "$VERSION_VALUE" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(beta|rc)\.(0|[1-9][0-9]*))?$ ]]; then
    echo "[release-line] ERROR: invalid VERSION '${VERSION_VALUE}'." >&2
    exit 1
fi

EXPECTED_TAG="v${VERSION_VALUE}"
if [[ "${REZE_RELEASE_LINE_IGNORE_LOCAL:-0}" != "1" ]] &&
   git rev-parse -q --verify "refs/tags/${EXPECTED_TAG}^{commit}" >/dev/null 2>&1; then
    if [[ "$(git cat-file -t "refs/tags/${EXPECTED_TAG}")" == "tag" ]]; then
        echo "[release-line] Found local annotated release tag ${EXPECTED_TAG}."
        exit 0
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
trap 'rm -f "$TMP_RESPONSE"' EXIT
CURL_ARGS=(-sS --max-time 12 -o "$TMP_RESPONSE" -w '%{http_code}')
if [[ -n "${GITLAB_TOKEN:-}" ]]; then
    CURL_ARGS+=(-H "PRIVATE-TOKEN: ${GITLAB_TOKEN}")
fi
HTTP_CODE="$(
    curl "${CURL_ARGS[@]}" \
        "${GITLAB_API_URL}/projects/${GITLAB_PROJECT_ENCODED}/repository/tags/${ENCODED_TAG}" ||
        true
)"

if [[ "$HTTP_CODE" == "200" ]]; then
    if python3 - "$TMP_RESPONSE" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as fh:
    tag = json.load(fh)
target = tag.get("target")
commit = tag.get("commit") or {}
message = tag.get("message")
if not isinstance(message, str) or not message.strip():
    raise SystemExit(1)
if not target or target == commit.get("id"):
    raise SystemExit(1)
PY
    then
        echo "[release-line] GitLab annotated release tag ${EXPECTED_TAG} exists."
        exit 0
    fi
    echo "[release-line] ERROR: GitLab tag ${EXPECTED_TAG} is not annotated." >&2
    exit 1
fi

if [[ "$HTTP_CODE" == "404" ]]; then
    echo "[release-line] ERROR: VERSION is ${VERSION_VALUE}, but GitLab tag ${EXPECTED_TAG} was not pushed." >&2
    echo "[release-line] Branch CI cannot substitute for the tag-triggered release pipeline." >&2
    echo "[release-line] Create the matching annotated tag and push main plus ${EXPECTED_TAG} with --follow-tags." >&2
    exit 1
fi

echo "[release-line] ERROR: unable to verify ${EXPECTED_TAG} (GitLab HTTP ${HTTP_CODE:-network-error})." >&2
cat "$TMP_RESPONSE" >&2
exit 1
