#!/usr/bin/env bash
set -euo pipefail

# Trigger a Cloudflare Workers Build for reze-website via its Deploy Hook URL.
# Expects CF_WEBSITE_DEPLOY_HOOK in the environment (never printed or logged).

HOOK_URL="${CF_WEBSITE_DEPLOY_HOOK:-}"
if [[ -z "$HOOK_URL" ]]; then
    echo "[website-sync] ERROR: CF_WEBSITE_DEPLOY_HOOK is not set." >&2
    exit 2
fi

if [[ "${REZE_ALLOW_TEST_HOOK_URL:-0}" != "1" && "$HOOK_URL" != https://* ]]; then
    echo "[website-sync] ERROR: CF_WEBSITE_DEPLOY_HOOK must use https://." >&2
    exit 2
fi

RESP_FILE="$(mktemp)"
cleanup() {
    rm -f "$RESP_FILE"
}
trap cleanup EXIT

# Supply the secret hook URL to curl via a stdin config file so it never
# appears in argv (ps/audit logs) or curl error output.
HTTP_CODE="$(
    printf 'url = "%s"\n' "$HOOK_URL" \
        | curl -s --config - --max-time 20 -o "$RESP_FILE" -w '%{http_code}' -X POST 2>/dev/null \
        || true
)"
if [[ ! "$HTTP_CODE" =~ ^2[0-9][0-9]$ ]]; then
    echo "[website-sync] ERROR: Deploy hook request failed with HTTP ${HTTP_CODE:-000}." >&2
    exit 1
fi

python3 - "$RESP_FILE" <<'PY'
import json
import pathlib
import sys

raw = pathlib.Path(sys.argv[1]).read_text(encoding="utf-8", errors="replace").strip()
if not raw:
    print("[website-sync] Triggered website rebuild (empty 2xx response).")
    sys.exit(0)

try:
    payload = json.loads(raw)
except Exception:
    print("[website-sync] Triggered website rebuild.")
    sys.exit(0)

if isinstance(payload, dict) and payload.get("success") is False:
    errors = payload.get("errors") or ["unknown error"]
    print(f"[website-sync] ERROR: Deploy hook rejected: {errors}", file=sys.stderr)
    sys.exit(1)

result = payload.get("result") if isinstance(payload, dict) else None
build_uuid = result.get("build_uuid") if isinstance(result, dict) else None
if build_uuid:
    print(f"[website-sync] Triggered website rebuild (build_uuid={build_uuid}).")
else:
    print("[website-sync] Triggered website rebuild.")
PY
