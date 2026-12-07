#!/usr/bin/env python3
"""
ReZE Local HTTP FastDL Sidecar Server for Counter-Strike 1.6 (GoldSrc).

Compatibility facade for the focused FastDL helper modules under scripts/fastdl/.
"""

import os
import sys

_HELPER_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fastdl")
if _HELPER_DIR not in sys.path:
    sys.path.insert(0, _HELPER_DIR)

from fastdl_config import (  # noqa: E402
    CSTRIKE_DIR_TRIED,
    _detect_lan_ip,
    _rpg_bridge_dir,
    _secure_dir,
    _webhook_bridge_dir,
    _WEB_DIR,
    resolve_default_cstrike_dir,
    web_css_path,
    web_html_path,
    web_js_path,
    web_rpg_dir,
)
from fastdl_security import (  # noqa: E402
    ALLOWED_EXTENSIONS,
    ALLOWED_TOP_DIRS,
    _load_valid_session,
    _REDACT_TOKEN_RE,
    _sanitize_snapshot,
    _TokenBucket,
    is_allowed_fastdl_relpath,
    resolve_case_insensitive,
    RPG_ACTIONS,
    RPG_SENSITIVE_KEYS,
    RPG_WEB_ASSETS,
    TOKEN_RE,
)
from fastdl_process import (  # noqa: E402
    _LOG,
    _SecureRotatingFileHandler,
    _write_pid_file,
    configure_logging,
    daemonize,
)
from fastdl_http import (  # noqa: E402
    BoundedThreadingMixIn,
    FastDLRequestHandler,
    FastDLServer,
)
from fastdl_webhooks import (  # noqa: E402
    WebhookBridgeWorker,
    format_discord_payload,
    redact_webhook_secrets,
    resolve_webhook_url,
    validate_discord_webhook_url,
)
from fastdl_cli import main  # noqa: E402


if __name__ == "__main__":
    main()
