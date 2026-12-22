# Security Policy

## Supported Versions

ReZE is currently in **prerelease** (`beta` / `rc`). Only the active release line tracked in [`VERSION`](VERSION) receives security fixes.

| Version Line | Supported |
| --- | --- |
| Active release line (latest release tracked in [`VERSION`](VERSION)) | Yes |
| Earlier beta/RC tags and historical `1.x` / `2.x` tags | No |

Security fixes are backported only to the active line. Upgrade to the latest published release on [GitLab Releases](https://gitlab.com/reze-cs/reze/-/releases) or the matching container tag (`:beta`, `:rc`, or `:latest` for stable releases).

## Reporting a Vulnerability

**Do not open a public issue or pull request for security vulnerabilities.**

Report vulnerabilities privately using a **GitLab Confidential Issue**:

1. Open [New Issue on GitLab](https://gitlab.com/reze-cs/reze/-/issues/new).
2. Check **This issue is confidential and should only be visible to team members with at least Reporter access**.
3. Describe the affected component, impact, ReZE version (`VERSION` / `reze_status`), and minimal reproduction steps.

Do not report security issues on GitHub — the GitHub repository is a read-only mirror with Issues disabled.

> **Never include real secrets** (RCON passwords, Discord bot tokens, webhook URLs, API keys, service-account credentials, or private keys) in reports, logs, or screenshots. Reproduce against an isolated staging port (`27099`) rather than a live server (`27015`).

## Security Scope

Reports are especially welcome for:

- **NextClient RSA verification & HWID handling** (`native/src/bridge/nextclient.cpp`, `native/src/crypto_sha256.h`, `native/scripts/addons/nextclient/`) — verification bypasses, spoofing, or HWID ban evasion.
- **FastDL HTTP server & webhook bridge** (`scripts/fastdl/`, `native/scripts/addons/discord_bridge.js`) — path traversal, header injection, SSRF, denial of service, or outbox/webhook abuse.
- **Discord bot & secret files** (`scripts/discord_bot/`, `scripts/discord-bot.sh`) — privilege escalation across linked roles or `/mod` actions, command injection, or secret exposure in `bot.secret.json` / `REZE_DISCORD_*` env handling.
- **Installer & asset integrity** (`scripts/install.sh`, `scripts/install_assets.py`) — SHA-256 verification bypasses, unsafe archive extraction, or untrusted download handling.
- **Container runtime** (`scripts/docker/Dockerfile`, `scripts/docker.py`) — unintended root execution (runtime images run as non-root `USER reze`), privilege escalation, or build-context secret leaks.
- **Server configuration & RCON** (`configs/`, `scripts/install/_config.py`) — unsafe defaults, injection into generated `server.cfg`, or unauthorized command execution.

## Disclosure Process

ReZE is maintained on a best-effort basis with no fixed SLA. After a confidential report is received, the maintainer will acknowledge and triage it in the private issue, coordinate a fix on the active release line, and ask that public disclosure wait until a patched release is available.

For non-security bugs, feature requests, or migration help, see [`SUPPORT.md`](SUPPORT.md).
