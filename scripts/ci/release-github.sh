#!/usr/bin/env bash
set -euo pipefail

# GitHub Releases + immutable asset mirror integration for GitHub Actions.
#
# Subcommands:
#   verify-release-tag    Verify TAG_NAME is an annotated SemVer release tag
#   check-changelog       Verify CHANGELOG.md has a non-empty section for TAG_NAME
#   extract-changelog     Print the CHANGELOG.md section for TAG_NAME
#   fetch-assets          Download and verify reze-assets-1.0.0.tar.gz into build/docker/
#   check-release-absent  Fail closed if GitHub Release for TAG_NAME already exists
#   render-notes          Generate release_description.md from CHANGELOG.md for TAG_NAME
#   create-release        Create draft GitHub Release, upload 6 assets, then publish atomically
#
# Environment:
#   GITHUB_API_URL     Default: https://api.github.com
#   GITHUB_WEB_URL     Default: https://github.com
#   GITHUB_REPO        Default: Loic-CK/reze
#   GHCR_IMAGE_PREFIX  Default: ghcr.io/loic-ck/reze
#   REZE_ASSETS_TAG    Default: assets-v1.0.0
#   GITHUB_TOKEN       GitHub token with contents:write for create-release
#   TAG_NAME           Release tag (e.g. v3.0.0-rc.1)
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

GITHUB_API_URL="${GITHUB_API_URL:-https://api.github.com}"
GITHUB_WEB_URL="${GITHUB_WEB_URL:-https://github.com}"
GITHUB_REPO="${GITHUB_REPO:-${GITHUB_REPOSITORY:-Loic-CK/reze}}"
GHCR_IMAGE_PREFIX="${GHCR_IMAGE_PREFIX:-ghcr.io/loic-ck/reze}"
ASSETS_VERSION="${REZE_ASSETS_VERSION:-1.0.0}"
ASSETS_TAG="${REZE_ASSETS_TAG:-assets-v1.0.0}"

# Track temporary files globally so cleanup runs reliably on exit/error (bash 3.2+).
declare -a TMP_FILES=()
cleanup_tmp() {
    local f
    if [[ "${#TMP_FILES[@]}" -gt 0 ]]; then
        for f in "${TMP_FILES[@]}"; do
            rm -f "$f"
        done
    fi
}
trap cleanup_tmp EXIT

new_tmp() {
    local path
    path="$(mktemp)"
    TMP_FILES+=("$path")
    printf '%s\n' "$path"
}

declare -a AUTH_HEADERS=()
build_github_headers() {
    AUTH_HEADERS=(
        -H "Accept: application/vnd.github+json"
        -H "X-GitHub-Api-Version: 2022-11-28"
    )
    if [[ -n "${GITHUB_TOKEN:-}" ]]; then
        AUTH_HEADERS+=(-H "Authorization: Bearer ${GITHUB_TOKEN}")
    fi
}

require_token() {
    if [[ -z "${GITHUB_TOKEN:-}" ]]; then
        echo "[release-github] ERROR: GITHUB_TOKEN is required for this command" >&2
        exit 1
    fi
}

require_tag() {
    local tag="${1:-${TAG_NAME:-}}"
    if [[ -z "$tag" || ! "$tag" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(beta|rc)\.(0|[1-9][0-9]*))?$ ]]; then
        echo "[release-github] ERROR: Valid SemVer tag vX.Y.Z[-beta.N|-rc.N] required (got '${tag}')" >&2
        exit 1
    fi
    printf '%s\n' "$tag"
}

# Emit the CHANGELOG.md section for a tag (header included), matching both
# "## [v1.0.0]" and "## [1.0.0]" header styles. Empty when no section matches.
changelog_section_for_tag() {
    local tag="$1" changelog="${2:-CHANGELOG.md}"
    [[ -f "$changelog" ]] || return 0
    awk -v h1="## [${tag}]" -v h2="## [${tag#v}]" '
        !found && (index($0, h1) == 1 || index($0, h2) == 1) { found = 1 }
        found && /^## \[/ && index($0, h1) != 1 && index($0, h2) != 1 { exit }
        found { print }
    ' "$changelog"
}

# Percent-encode a path/query component using RFC 3986 unreserved characters only.
url_encode() {
    python3 - "$1" <<'PY'
import sys
from urllib.parse import quote

print(quote(sys.argv[1], safe=""))
PY
}

# True when the given CHANGELOG section text has at least one non-header,
# non-blank line. Used to refuse releases without real release notes.
changelog_section_has_body() {
    grep -qEv '^[[:space:]]*$|^## \[' <<<"${1:-}"
}

cmd_extract_changelog() {
    local tag
    tag="$(require_tag "${1:-}")"
    local changelog="${2:-CHANGELOG.md}"
    local section
    section="$(changelog_section_for_tag "$tag" "$changelog")"
    if ! changelog_section_has_body "$section"; then
        echo "[release-github] ERROR: CHANGELOG.md has no non-empty section for ${tag} (looked for '## [${tag}]' or '## [${tag#v}]')" >&2
        exit 1
    fi
    printf '%s\n' "$section"
}

cmd_check_changelog() {
    local tag
    tag="$(require_tag "${1:-}")"
    local changelog="${2:-CHANGELOG.md}"
    cmd_extract_changelog "$tag" "$changelog" >/dev/null
    echo "[release-github] Verified non-empty CHANGELOG.md section for ${tag}."
}

cmd_verify_release_tag() {
    local tag
    tag="$(require_tag "${1:-}")"

    if [[ "${REZE_RELEASE_TAG_USE_API:-0}" != "1" ]] \
        && git rev-parse -q --verify "refs/tags/${tag}^{commit}" >/dev/null 2>&1; then
        if [[ "$(git cat-file -t "refs/tags/${tag}")" != "tag" ]]; then
            echo "[release-github] ERROR: release tag ${tag} is not annotated" >&2
            exit 1
        fi
        local local_msg
        local_msg="$(git for-each-ref --format='%(contents)' "refs/tags/${tag}" 2>/dev/null || true)"
        if [[ -z "${local_msg//[[:space:]]/}" ]]; then
            echo "[release-github] ERROR: release tag ${tag} has an empty annotation message" >&2
            exit 1
        fi
        echo "[release-github] Verified local annotated release tag ${tag}."
        return 0
    fi

    local encoded_tag ref_file obj_file
    encoded_tag="$(url_encode "$tag")"
    ref_file="$(new_tmp)"
    obj_file="$(new_tmp)"

    build_github_headers
    local ref_code
    ref_code="$(curl -sS --max-time 15 "${AUTH_HEADERS[@]}" \
        -o "$ref_file" -w '%{http_code}' \
        "${GITHUB_API_URL}/repos/${GITHUB_REPO}/git/ref/tags/${encoded_tag}")"
    if [[ "$ref_code" != "200" ]]; then
        echo "[release-github] ERROR: failed to fetch tag ref ${tag} (HTTP ${ref_code})" >&2
        cat "$ref_file" >&2
        exit 1
    fi
    local tag_info
    tag_info="$(python3 - "$tag" "$ref_file" <<'PY'
import json
import sys

tag, path = sys.argv[1:3]
with open(path, encoding="utf-8") as fh:
    data = json.load(fh)
obj = data.get("object") if isinstance(data, dict) else None
if data.get("ref") != f"refs/tags/{tag}" or not isinstance(obj, dict):
    raise SystemExit(f"[release-github] ERROR: unexpected tag ref metadata for {tag}")
if obj.get("type") != "tag":
    raise SystemExit(f"[release-github] ERROR: release tag {tag} is not annotated")
sha = obj.get("sha") or ""
url = obj.get("url") or ""
if not sha:
    raise SystemExit(f"[release-github] ERROR: missing tag object SHA for {tag}")
print(f"{sha}\t{url}")
PY
)"
    local tag_sha tag_url
    IFS=$'\t' read -r tag_sha tag_url <<< "$tag_info"
    if [[ -z "$tag_url" ]]; then
        tag_url="${GITHUB_API_URL}/repos/${GITHUB_REPO}/git/tags/${tag_sha}"
    fi
    local obj_code
    obj_code="$(curl -sS --max-time 15 "${AUTH_HEADERS[@]}" \
        -o "$obj_file" -w '%{http_code}' \
        "$tag_url")"
    if [[ "$obj_code" != "200" ]]; then
        echo "[release-github] ERROR: failed to fetch tag object for ${tag} (HTTP ${obj_code})" >&2
        cat "$obj_file" >&2
        exit 1
    fi
    python3 - "$tag" "$obj_file" <<'PY'
import json
import sys

tag, path = sys.argv[1:3]
with open(path, encoding="utf-8") as fh:
    data = json.load(fh)
message = data.get("message")
if data.get("tag") != tag or not isinstance(message, str) or not message.strip():
    raise SystemExit(f"[release-github] ERROR: release tag {tag} is not annotated")
PY
    echo "[release-github] Verified annotated GitHub release tag ${tag}."
}

cmd_fetch_assets() {
    mkdir -p build/docker
    local asset_url="${REZE_ASSETS_URL:-${GITHUB_WEB_URL}/${GITHUB_REPO}/releases/download/${ASSETS_TAG}/reze-assets-${ASSETS_VERSION}.tar.gz}"

    echo "[release-github] Downloading reze-assets-${ASSETS_VERSION}.tar.gz ..."
    curl --fail --silent --show-error --location \
        "$asset_url" \
        -o build/docker/reze-assets.tar.gz

    # Verify against the digest pinned in scripts/install_assets.py, NOT a
    # .sha256 sidecar fetched alongside the bundle.
    local expected_sha
    expected_sha="$(python3 - "${ROOT_DIR}/scripts/install_assets.py" <<'PY'
import re
import sys

with open(sys.argv[1], encoding="utf-8") as fh:
    source = fh.read()
match = re.search(r'DEFAULT_ASSETS_SHA256\s*=\s*\(?\s*"([0-9a-f]{64})"', source)
if not match:
    raise SystemExit(
        "[release-github] ERROR: DEFAULT_ASSETS_SHA256 not found in scripts/install_assets.py"
    )
print(match.group(1))
PY
)"
    printf '%s  %s\n' "$expected_sha" "build/docker/reze-assets.tar.gz" \
        > build/docker/reze-assets.sha256
    if ! sha256sum -c build/docker/reze-assets.sha256; then
        rm -f build/docker/reze-assets.tar.gz build/docker/reze-assets.sha256
        exit 1
    fi
}

cmd_check_release_absent() {
    local tag
    tag="$(require_tag "${1:-}")"
    local encoded_tag resp_file
    encoded_tag="$(url_encode "$tag")"
    resp_file="$(new_tmp)"

    build_github_headers
    local http_code
    http_code="$(curl -sS --max-time 15 "${AUTH_HEADERS[@]}" \
        -o "$resp_file" -w '%{http_code}' \
        "${GITHUB_API_URL}/repos/${GITHUB_REPO}/releases/tags/${encoded_tag}")"
    if [[ "$http_code" == "404" ]]; then
        echo "[release-github] Verified GitHub Release ${tag} does not exist yet."
        return 0
    fi
    if [[ "$http_code" == "200" ]]; then
        echo "[release-github] ERROR: GitHub Release ${tag} already exists; published release versions are immutable" >&2
        exit 1
    fi
    echo "[release-github] ERROR: unable to check release absence for ${tag} (HTTP ${http_code})" >&2
    cat "$resp_file" >&2
    exit 1
}

cmd_render_notes() {
    local tag
    tag="$(require_tag "${1:-}")"
    local out_file="${2:-build/release/release_description.md}"
    local changelog="${3:-CHANGELOG.md}"
    mkdir -p "$(dirname "$out_file")"

    local notes_tmp
    notes_tmp="$(new_tmp)"

    changelog_section_for_tag "$tag" "$changelog" > "$notes_tmp"

    if ! changelog_section_has_body "$(cat "$notes_tmp")"; then
        echo "[release-github] ERROR: CHANGELOG.md has no non-empty section for ${tag} (looked for '## [${tag}]' or '## [${tag#v}]')" >&2
        exit 1
    fi

    {
        cat "$notes_tmp"
        echo ""
        echo "### Container"
        echo ""
        local channel_tag="latest"
        if [[ "$tag" == *-* ]]; then
            channel_tag="${tag#*-}"
            channel_tag="${channel_tag%%.*}"
        fi
        echo 'Pull-and-run image: `'"${GHCR_IMAGE_PREFIX}"'/server:'"${tag}"'` (or `:'"${channel_tag}"'`).'
        echo 'The image bundles ReZE, ReHLDS, ReGameDLL, Metamod-R, maps and models in native standalone mode.'
        echo 'HLDS AppID 90 downloads from Steam anonymously on first start because Valve game files are not redistributed.'
        echo ""
        echo "### Quick Install"
        echo ""
        echo '1. Extract `reze-native-'"${tag}"'.tar.gz` into `hlds/cstrike/`.'
        echo '2. Ensure `linux addons/reze/dlls/reze_mm_i386.so` is listed in `hlds/cstrike/addons/metamod/plugins.ini`.'
        echo '3. Optional, for the `/rpg` Skill Tree web UI: start the FastDL sidecar with `./scripts/fastdl.sh start` (or `python3 scripts/fastdl.py`).'
        echo '4. Verify checksums with `sha256sum -c SHA256SUMS.txt --ignore-missing` (a standalone `reze-native-'"${tag}"'.tar.gz.sha256` file is also published).'
        echo '5. Container CycloneDX SBOM: `reze-server-'"${tag}"'.cdx.json` and `reze-server-'"${tag}"'.cdx.json.sha256`.'
    } > "$out_file"

    echo "[release-github] Rendered ${out_file} ($(wc -l < "$out_file" | tr -d ' ') lines)"
}

delete_draft_release() {
    local release_id="$1"
    [[ -n "$release_id" ]] || return 0
    curl -sS --max-time 15 -X DELETE "${AUTH_HEADERS[@]}" \
        "${GITHUB_API_URL}/repos/${GITHUB_REPO}/releases/${release_id}" \
        -o /dev/null || true
}

cmd_create_release() {
    require_token
    local tag
    tag="$(require_tag "${1:-}")"
    local bundle="reze-native-${tag}.tar.gz"
    local sbom="reze-server-${tag}.cdx.json"
    local -a artifacts=(
        "${bundle}"
        "${bundle}.sha256"
        "reze_mm_i386.so"
        "SHA256SUMS.txt"
        "${sbom}"
        "${sbom}.sha256"
    )

    # Pre-publish gates: non-empty CHANGELOG, absent immutable release, and all 6 files present.
    cmd_check_changelog "$tag"
    cmd_check_release_absent "$tag"

    local artifact
    for artifact in "${artifacts[@]}"; do
        if [[ ! -s "build/release/${artifact}" ]]; then
            echo "[release-github] ERROR: missing or empty build/release/${artifact}" >&2
            exit 1
        fi
    done

    local desc_file="build/release/release_description.md"
    cmd_render_notes "$tag" "$desc_file"

    local payload_file publish_file resp_file upload_resp
    payload_file="$(new_tmp)"
    publish_file="$(new_tmp)"
    resp_file="$(new_tmp)"
    upload_resp="$(new_tmp)"

    # Create as draft first so mid-upload failures never leave a half-populated
    # immutable release that blocks reruns.
    python3 - "$tag" "$desc_file" "$payload_file" "$publish_file" <<'PY'
import json, pathlib, sys

tag, desc_path, draft_path, publish_path = sys.argv[1:5]
is_prerelease = "-" in tag
draft_payload = {
    "tag_name": tag,
    "name": f"ReZE Native {tag}",
    "body": pathlib.Path(desc_path).read_text(encoding="utf-8"),
    "draft": True,
    "prerelease": is_prerelease,
}
publish_payload = {
    "draft": False,
    "prerelease": is_prerelease,
    "make_latest": "false" if is_prerelease else "true",
}
pathlib.Path(draft_path).write_text(json.dumps(draft_payload), encoding="utf-8")
pathlib.Path(publish_path).write_text(json.dumps(publish_payload), encoding="utf-8")
PY

    build_github_headers
    local http_code
    http_code="$(curl -sS --max-time 30 \
        -X POST \
        "${AUTH_HEADERS[@]}" \
        -H "Content-Type: application/json" \
        --data-binary "@${payload_file}" \
        -o "$resp_file" -w '%{http_code}' \
        "${GITHUB_API_URL}/repos/${GITHUB_REPO}/releases")"
    if [[ "$http_code" != "201" ]]; then
        echo "[release-github] ERROR: POST draft release failed (HTTP ${http_code}):" >&2
        cat "$resp_file" >&2
        exit 1
    fi

    local release_meta release_id upload_base
    release_meta="$(python3 - "$resp_file" <<'PY'
import json, re, sys

with open(sys.argv[1], encoding="utf-8") as fh:
    data = json.load(fh)
rel_id = data.get("id")
upload_url = data.get("upload_url") or ""
if rel_id is None or not upload_url:
    raise SystemExit("[release-github] ERROR: GitHub release response missing id or upload_url")
print(f"{rel_id}\t{re.sub(r'\{[^}]*\}$', '', upload_url)}")
PY
)"
    IFS=$'\t' read -r release_id upload_base <<< "$release_meta"

    for artifact in "${artifacts[@]}"; do
        local encoded_name upload_code
        encoded_name="$(url_encode "$artifact")"
        echo "[release-github] Uploading ${artifact} ..."
        upload_code="$(curl -sS --max-time 180 \
            -X POST \
            "${AUTH_HEADERS[@]}" \
            -H "Content-Type: application/octet-stream" \
            --data-binary "@build/release/${artifact}" \
            -o "$upload_resp" -w '%{http_code}' \
            "${upload_base}?name=${encoded_name}")"
        if [[ "$upload_code" != "201" ]]; then
            echo "[release-github] ERROR: failed uploading ${artifact} (HTTP ${upload_code}); removing draft ${release_id}" >&2
            cat "$upload_resp" >&2
            delete_draft_release "$release_id"
            exit 1
        fi
    done

    local patch_code
    patch_code="$(curl -sS --max-time 30 \
        -X PATCH \
        "${AUTH_HEADERS[@]}" \
        -H "Content-Type: application/json" \
        --data-binary "@${publish_file}" \
        -o "$resp_file" -w '%{http_code}' \
        "${GITHUB_API_URL}/repos/${GITHUB_REPO}/releases/${release_id}")"
    if [[ "$patch_code" != "200" ]]; then
        echo "[release-github] ERROR: failed publishing draft release ${release_id} (HTTP ${patch_code}); removing draft" >&2
        cat "$resp_file" >&2
        delete_draft_release "$release_id"
        exit 1
    fi

    echo "[release-github] Published GitHub Release ${tag} with ${#artifacts[@]} verified assets."
}

CMD="${1:-}"
shift || true

case "$CMD" in
    verify-release-tag)   cmd_verify_release_tag "$@" ;;
    check-changelog)      cmd_check_changelog "$@" ;;
    extract-changelog)    cmd_extract_changelog "$@" ;;
    fetch-assets)         cmd_fetch_assets "$@" ;;
    check-release-absent) cmd_check_release_absent "$@" ;;
    render-notes)         cmd_render_notes "$@" ;;
    create-release)       cmd_create_release "$@" ;;
    *)
        echo "Usage: $0 {verify-release-tag|check-changelog|extract-changelog|fetch-assets|check-release-absent|render-notes|create-release} [args...]" >&2
        exit 2
        ;;
esac
