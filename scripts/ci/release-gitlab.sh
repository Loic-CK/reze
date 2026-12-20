#!/usr/bin/env bash
set -euo pipefail

# GitLab Package Registry + Releases integration for GCP Cloud Build.
#
# Subcommands:
#   verify-release-tag Verify TAG_NAME is an annotated GitLab release tag
#   check-changelog   Verify CHANGELOG.md has a non-empty section for TAG_NAME
#   fetch-assets      Download and verify reze-assets-1.0.0.tar.gz into build/docker/
#   upload-packages   Upload build/release/* artifacts for TAG_NAME to Generic Packages
#   upload-sbom       Upload image CycloneDX SBOM and .sha256 to Generic Packages
#   render-notes      Generate release_description.md from CHANGELOG.md for TAG_NAME
#   create-release    Create or update the GitLab Release for TAG_NAME via API v4
#
# Environment:
#   GITLAB_API_URL          Default: https://gitlab.com/api/v4
#   GITLAB_PROJECT_ENCODED  Default: reze-cs%2Freze
#   GITLAB_REGISTRY_IMAGE   Default: registry.gitlab.com/reze-cs/reze
#   GITLAB_TOKEN            GitLab Project Access Token (scopes: api, read_registry, write_registry)
#   TAG_NAME                Release tag (e.g. v3.0.0-beta.1)
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

GITLAB_API_URL="${GITLAB_API_URL:-https://gitlab.com/api/v4}"
GITLAB_PROJECT_ENCODED="${GITLAB_PROJECT_ENCODED:-reze-cs%2Freze}"
GITLAB_REGISTRY_IMAGE="${GITLAB_REGISTRY_IMAGE:-registry.gitlab.com/reze-cs/reze}"
ASSETS_VERSION="${REZE_ASSETS_VERSION:-1.0.0}"

require_token() {
    if [[ -z "${GITLAB_TOKEN:-}" ]]; then
        echo "[release-gitlab] ERROR: GITLAB_TOKEN is required for this command" >&2
        exit 1
    fi
}

require_tag() {
    local tag="${1:-${TAG_NAME:-}}"
    if [[ -z "$tag" || ! "$tag" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(beta|rc)\.(0|[1-9][0-9]*))?$ ]]; then
        echo "[release-gitlab] ERROR: Valid SemVer tag vX.Y.Z[-beta.N|-rc.N] required (got '${tag}')" >&2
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
        echo "[release-gitlab] ERROR: CHANGELOG.md has no non-empty section for ${tag} (looked for '## [${tag}]' or '## [${tag#v}]')" >&2
        exit 1
    fi
    printf '%s\n' "$section"
}

cmd_check_changelog() {
    local tag
    tag="$(require_tag "${1:-}")"
    local changelog="${2:-CHANGELOG.md}"
    cmd_extract_changelog "$tag" "$changelog" >/dev/null
    echo "[release-gitlab] Verified non-empty CHANGELOG.md section for ${tag}."
}

cmd_verify_release_tag() {
    require_token
    local tag
    tag="$(require_tag "${1:-}")"
    local encoded_tag
    encoded_tag="$(url_encode "$tag")"
    local response
    response="$(mktemp)"
    trap 'rm -f "$response"' RETURN
    local tag_url="${GITLAB_API_URL}/projects/${GITLAB_PROJECT_ENCODED}/repository/tags/${encoded_tag}"
    curl --fail --silent --show-error \
        -H "PRIVATE-TOKEN: ${GITLAB_TOKEN}" \
        "$tag_url" \
        -o "$response"
    python3 - "$tag" "$response" <<'PY'
import json
import sys

tag, path = sys.argv[1:3]
with open(path, encoding="utf-8") as fh:
    data = json.load(fh)
message = data.get("message")
target = data.get("target")
commit = (data.get("commit") or {}).get("id")
if data.get("name") != tag:
    raise SystemExit(f"[release-gitlab] ERROR: unexpected tag metadata for {tag}")
if not isinstance(message, str) or not message.strip() or not target or target == commit:
    raise SystemExit(f"[release-gitlab] ERROR: release tag {tag} is not annotated")
PY
    echo "[release-gitlab] Verified annotated GitLab release tag ${tag}."
}

cmd_fetch_assets() {
    mkdir -p build/docker
    local asset_base="${GITLAB_API_URL}/projects/${GITLAB_PROJECT_ENCODED}/packages/generic/reze-assets/${ASSETS_VERSION}"
    local curl_auth=()
    if [[ -n "${GITLAB_TOKEN:-}" ]]; then
        curl_auth=(-H "PRIVATE-TOKEN: ${GITLAB_TOKEN}")
    fi

    echo "[release-gitlab] Downloading reze-assets-${ASSETS_VERSION}.tar.gz ..."
    curl --fail --silent --show-error "${curl_auth[@]}" \
        "${asset_base}/reze-assets-${ASSETS_VERSION}.tar.gz" \
        -o build/docker/reze-assets.tar.gz

    # Verify against the digest pinned in scripts/install_assets.py, NOT a
    # .sha256 file fetched from the same mutable package registry (a corrupted
    # or swapped bundle could ship a matching checksum beside it).
    local expected_sha
    expected_sha="$(python3 - "${ROOT_DIR}/scripts/install_assets.py" <<'PY'
import re
import sys

with open(sys.argv[1], encoding="utf-8") as fh:
    source = fh.read()
match = re.search(r'DEFAULT_ASSETS_SHA256\s*=\s*\(?\s*"([0-9a-f]{64})"', source)
if not match:
    raise SystemExit(
        "[release-gitlab] ERROR: DEFAULT_ASSETS_SHA256 not found in scripts/install_assets.py"
    )
print(match.group(1))
PY
)"
    printf '%s  %s\n' "$expected_sha" "build/docker/reze-assets.tar.gz" \
        > build/docker/reze-assets.sha256
    sha256sum -c build/docker/reze-assets.sha256
}

check_package_absent() {
    local pkg_name="$1" tag="$2"
    local encoded_pkg encoded_tag
    encoded_pkg="$(url_encode "$pkg_name")"
    encoded_tag="$(url_encode "$tag")"
    (
        local pkg_list pkg_headers
        pkg_list="$(mktemp)"
        pkg_headers="$(mktemp)"
        trap 'rm -f -- "$pkg_list" "$pkg_headers"' EXIT

        local page=1 next_page
        while true; do
            curl --fail --silent --show-error \
                -D "$pkg_headers" \
                -H "PRIVATE-TOKEN: ${GITLAB_TOKEN}" \
                "${GITLAB_API_URL}/projects/${GITLAB_PROJECT_ENCODED}/packages?package_type=generic&package_name=${encoded_pkg}&package_version=${encoded_tag}&per_page=100&page=${page}" \
                -o "$pkg_list"
            next_page="$(python3 - "$pkg_name" "$tag" "$pkg_list" "$pkg_headers" "$page" <<'PY'
import json
import sys

pkg_name, tag, list_path, headers_path, cur_page_str = sys.argv[1:6]
cur_page = int(cur_page_str)
with open(list_path, encoding="utf-8") as fh:
    packages = json.load(fh)
if not isinstance(packages, list):
    raise SystemExit(
        f"[release-gitlab] ERROR: unexpected package list response for {pkg_name} {tag}"
    )
for package in packages:
    if package.get("name") == pkg_name and package.get("version") == tag:
        raise SystemExit(
            f"[release-gitlab] ERROR: Generic Package {pkg_name} {tag} already exists; "
            "published release versions are immutable"
        )

next_header = None
with open(headers_path, encoding="utf-8", errors="replace") as fh:
    for line in fh:
        if ":" in line:
            key, val = line.split(":", 1)
            if key.strip().lower() == "x-next-page":
                next_header = val.strip()

if next_header is not None:
    if next_header.isdigit() and int(next_header) > cur_page:
        print(next_header)
elif len(packages) >= 100:
    print(cur_page + 1)
PY
)"
            if [[ -z "$next_page" ]]; then
                break
            fi
            page="$next_page"
        done
    )
}

cmd_upload_packages() {
    require_token
    local tag
    tag="$(require_tag "${1:-}")"
    local encoded_tag
    encoded_tag="$(url_encode "$tag")"
    local bundle="reze-native-${tag}.tar.gz"
    local pkg_url="${GITLAB_API_URL}/projects/${GITLAB_PROJECT_ENCODED}/packages/generic/reze-native/${encoded_tag}"

    # Pre-upload gate (Wave 3): every published tag needs a real, non-empty
    # CHANGELOG.md section, and Generic Package versions are immutable --
    # refuse to re-publish a version that already exists.
    cmd_check_changelog "$tag"
    check_package_absent "reze-native" "$tag"

    for artifact in "${bundle}" "${bundle}.sha256" "reze_mm_i386.so" "SHA256SUMS.txt"; do
        if [[ ! -f "build/release/${artifact}" ]]; then
            echo "[release-gitlab] ERROR: missing build/release/${artifact}" >&2
            exit 1
        fi
        echo "[release-gitlab] Uploading ${artifact} -> ${pkg_url}/${artifact}"
        curl --fail --silent --show-error \
            --header "PRIVATE-TOKEN: ${GITLAB_TOKEN}" \
            --upload-file "build/release/${artifact}" \
            "${pkg_url}/${artifact}"
    done
}

cmd_upload_sbom() {
    require_token
    local tag
    tag="$(require_tag "${1:-}")"
    local encoded_tag
    encoded_tag="$(url_encode "$tag")"
    local sbom="reze-server-${tag}.cdx.json"
    local sbom_url="${GITLAB_API_URL}/projects/${GITLAB_PROJECT_ENCODED}/packages/generic/reze-server-sbom/${encoded_tag}"

    # Stored in its own Generic Package so upload-packages stays decoupled from
    # the Docker image build while preserving per-package immutability.
    check_package_absent "reze-server-sbom" "$tag"

    for artifact in "${sbom}" "${sbom}.sha256"; do
        if [[ ! -s "build/release/${artifact}" ]]; then
            echo "[release-gitlab] ERROR: missing or empty build/release/${artifact}" >&2
            exit 1
        fi
        echo "[release-gitlab] Uploading ${artifact} -> ${sbom_url}/${artifact}"
        curl --fail --silent --show-error \
            --header "PRIVATE-TOKEN: ${GITLAB_TOKEN}" \
            --upload-file "build/release/${artifact}" \
            "${sbom_url}/${artifact}"
    done
}

cmd_render_notes() {
    local tag
    tag="$(require_tag "${1:-}")"
    local out_file="${2:-build/release/release_description.md}"
    local changelog="${3:-CHANGELOG.md}"
    mkdir -p "$(dirname "$out_file")"

    local notes_tmp
    notes_tmp="$(mktemp)"
    trap 'rm -f "$notes_tmp"' RETURN

    changelog_section_for_tag "$tag" "$changelog" > "$notes_tmp"

    # A release must never publish placeholder notes: require a matching,
    # non-empty CHANGELOG.md section for the tag.
    if ! changelog_section_has_body "$(cat "$notes_tmp")"; then
        echo "[release-gitlab] ERROR: CHANGELOG.md has no non-empty section for ${tag} (looked for '## [${tag}]' or '## [${tag#v}]')" >&2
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
        echo 'Pull-and-run image: `'"${GITLAB_REGISTRY_IMAGE}"'/server:'"${tag}"'` (or `:'"${channel_tag}"'`).'
        echo 'The image bundles ReZE, ReHLDS, ReGameDLL, Metamod-R, maps and models in native standalone mode.'
        echo 'HLDS AppID 90 downloads from Steam anonymously on first start because Valve game files are not redistributed.'
        echo ""
        echo "### Quick Install"
        echo ""
        echo '1. Extract `reze-native-'"${tag}"'.tar.gz` into `hlds/cstrike/`.'
        echo '2. Ensure `linux addons/reze/dlls/reze_mm_i386.so` is listed in `hlds/cstrike/addons/metamod/plugins.ini`.'
        echo '3. Optional, for the `/rpg` Skill Tree web UI: start the FastDL sidecar with `./scripts/fastdl.sh start` (or `python3 scripts/fastdl.py`).'
        echo '4. Verify checksums with `sha256sum -c SHA256SUMS.txt --ignore-missing` (a standalone `reze-native-'"${tag}"'.tar.gz.sha256` file is also published).'
    } > "$out_file"

    echo "[release-gitlab] Rendered ${out_file} ($(wc -l < "$out_file" | tr -d ' ') lines)"
}

cmd_create_release() {
    require_token
    local tag
    tag="$(require_tag "${1:-}")"
    local desc_file="build/release/release_description.md"
    cmd_render_notes "$tag" "$desc_file"

    local payload_file
    payload_file="$(mktemp)"
    local resp_file
    resp_file="$(mktemp)"
    trap 'rm -f "$payload_file" "$resp_file"' RETURN

    local encoded_tag
    encoded_tag="$(url_encode "$tag")"
    local pkg_url="${GITLAB_API_URL}/projects/${GITLAB_PROJECT_ENCODED}/packages/generic/reze-native/${encoded_tag}"
    local sbom_url="${GITLAB_API_URL}/projects/${GITLAB_PROJECT_ENCODED}/packages/generic/reze-server-sbom/${encoded_tag}"

    python3 - "$tag" "$desc_file" "$pkg_url" "$sbom_url" "$payload_file" <<'PY'
import json, pathlib, sys

tag, desc_path, pkg_url, sbom_url, out_path = sys.argv[1:6]
description = pathlib.Path(desc_path).read_text(encoding="utf-8")
payload = {
    "name": f"ReZE Native {tag}",
    "tag_name": tag,
    "description": description,
    "assets": {
        "links": [
            {
                "name": f"reze-native-{tag}.tar.gz (Full Bundle: .so + JS + Configs + FastDL/RPG Web UI)",
                "url": f"{pkg_url}/reze-native-{tag}.tar.gz",
                "link_type": "package",
            },
            {
                "name": f"reze-native-{tag}.tar.gz.sha256 (single-file checksum)",
                "url": f"{pkg_url}/reze-native-{tag}.tar.gz.sha256",
                "link_type": "other",
            },
            {
                "name": "reze_mm_i386.so (32-bit Metamod-R Binary)",
                "url": f"{pkg_url}/reze_mm_i386.so",
                "link_type": "other",
            },
            {
                "name": "SHA256SUMS.txt",
                "url": f"{pkg_url}/SHA256SUMS.txt",
                "link_type": "other",
            },
            {
                "name": f"reze-server-{tag}.cdx.json (Container CycloneDX SBOM)",
                "url": f"{sbom_url}/reze-server-{tag}.cdx.json",
                "link_type": "other",
            },
            {
                "name": f"reze-server-{tag}.cdx.json.sha256 (SBOM checksum)",
                "url": f"{sbom_url}/reze-server-{tag}.cdx.json.sha256",
                "link_type": "other",
            },
        ]
    },
}
pathlib.Path(out_path).write_text(json.dumps(payload), encoding="utf-8")
PY

    local releases_url="${GITLAB_API_URL}/projects/${GITLAB_PROJECT_ENCODED}/releases"
    local http_code
    http_code="$(curl -sS -o "$resp_file" -w '%{http_code}' \
        -X POST \
        -H "PRIVATE-TOKEN: ${GITLAB_TOKEN}" \
        -H "Content-Type: application/json" \
        --data-binary "@${payload_file}" \
        "$releases_url")"

    if [[ "$http_code" == "201" || "$http_code" == "200" ]]; then
        echo "[release-gitlab] Created GitLab Release ${tag} (HTTP ${http_code})"
        return 0
    fi

    if [[ "$http_code" == "409" ]]; then
        echo "[release-gitlab] Release ${tag} already exists; updating description..."
        local update_file
        update_file="$(mktemp)"
        python3 - "$tag" "$desc_file" "$update_file" <<'PY'
import json, pathlib, sys
tag, desc_path, out_path = sys.argv[1:4]
payload = {
    "name": f"ReZE Native {tag}",
    "description": pathlib.Path(desc_path).read_text(encoding="utf-8"),
}
pathlib.Path(out_path).write_text(json.dumps(payload), encoding="utf-8")
PY
        local put_code
        put_code="$(curl -sS -o "$resp_file" -w '%{http_code}' \
            -X PUT \
            -H "PRIVATE-TOKEN: ${GITLAB_TOKEN}" \
            -H "Content-Type: application/json" \
            --data-binary "@${update_file}" \
            "${releases_url}/${encoded_tag}")"
        rm -f "$update_file"
        if [[ "$put_code" == "200" ]]; then
            echo "[release-gitlab] Updated GitLab Release ${tag} (HTTP ${put_code})"
            return 0
        fi
        echo "[release-gitlab] ERROR: PUT release failed (HTTP ${put_code}):" >&2
        cat "$resp_file" >&2
        exit 1
    fi

    echo "[release-gitlab] ERROR: POST release failed (HTTP ${http_code}):" >&2
    cat "$resp_file" >&2
    exit 1
}

CMD="${1:-}"
shift || true

case "$CMD" in
    verify-release-tag) cmd_verify_release_tag "$@" ;;
    check-changelog)    cmd_check_changelog "$@" ;;
    extract-changelog)  cmd_extract_changelog "$@" ;;
    fetch-assets)       cmd_fetch_assets "$@" ;;
    upload-packages)    cmd_upload_packages "$@" ;;
    upload-sbom)        cmd_upload_sbom "$@" ;;
    render-notes)       cmd_render_notes "$@" ;;
    create-release)     cmd_create_release "$@" ;;
    *)
        echo "Usage: $0 {verify-release-tag|check-changelog|extract-changelog|fetch-assets|upload-packages|upload-sbom|render-notes|create-release} [args...]" >&2
        exit 2
        ;;
esac
