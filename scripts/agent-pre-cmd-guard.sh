#!/usr/bin/env bash
# Dual-protocol PreToolUse safety guard for Antigravity (.agents/hooks.json)
# and Claude Code (.claude/settings.json).
# Blocks:
#   1. git commit/push/merge with --no-verify
#   2. commands targeting live HLDS port 27015 for runtime/process/network ops
set -euo pipefail

RAW_INPUT="$(cat)"

RAW_INPUT="$RAW_INPUT" python3 -B - <<'PY'
import json, os, re, sys

raw = os.environ.get("RAW_INPUT", "").strip()
if not raw:
    raise SystemExit(0)
try:
    data = json.loads(raw)
except Exception:
    raise SystemExit(0)

if isinstance(data.get("toolCall"), dict):
    proto = "antigravity"
    args = data["toolCall"].get("args") or {}
    cmd = str(args.get("CommandLine") or args.get("command") or "")
elif isinstance(data.get("tool_input"), dict):
    proto = "claude"
    cmd = str(data["tool_input"].get("command") or "")
else:
    raise SystemExit(0)

def allow():
    if proto == "antigravity":
        print(json.dumps({"decision": "allow"}))
    raise SystemExit(0)

def deny(reason: str):
    if proto == "antigravity":
        print(json.dumps({"decision": "deny", "reason": reason}))
        raise SystemExit(0)
    print(f"[reze-safety-guard] BLOCKED: {reason}", file=sys.stderr)
    raise SystemExit(2)

# 1. Block --no-verify on git commands (allow grep/echo checks referencing the string).
if re.search(r"\bgit\s+(?:commit|push|merge|rebase|cherry-pick)\b[^\n;&|]*--no-verify\b", cmd):
    deny("Never bypass git hooks with --no-verify. Fix the hook failure instead.")

# 2. Block runtime/process/network ops targeting live port 27015 (allow read-only grep/docs).
LIVE_PORT_OP = re.compile(
    r"\b(?:kill|pkill|killall|fuser|lsof|ss|netstat|docker|systemctl|service|hlds_linux|hlds_run|start\.sh|curl|wget|nc|ncat|nmap|bind|iptables|ufw)\b"
)
if re.search(r"(?<!\d)27015(?!\d)", cmd) and LIVE_PORT_OP.search(cmd):
    deny("Never bind, inspect, kill, restart, or probe live server port 27015. Use isolated port 27099.")

allow()
PY
