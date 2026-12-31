---
name: reze-ops-security
description: >-
  ReZE FastDL, RPG web bridge, Discord IPC, backups, CI/CD, Docker, and remote SSH safety invariants.
  Activate when editing scripts/, deploy/, .github/workflows/, start.sh, update.sh, or SECURITY.md.
---

# ReZE Ops, CI & Security Invariants

Read this skill before modifying operational scripts, HTTP/IPC handlers, deployment units, or CI pipelines.

## 1. Safe File & Bridge IO (Zero Exceptions in `scripts/fastdl/`)
- **Never** call raw `open()`, `.read_text()`, or `.read_bytes()` in `scripts/fastdl/*.py` (enforced via Python AST in `scripts/check_arch_invariants.py`).
- Reuse `open_regular_file_nofollow()`, `read_text_file_nofollow()`, `read_json_file_nofollow()`, `poll_bridge_response()`, and `sweep_stale_bridge_files()` from [fastdl_security.py](../../../scripts/fastdl/fastdl_security.py) (`O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, `fstat(S_ISREG)`, strict byte caps).
- Re-verify `stat.S_ISREG(os.lstat(path).st_mode)` before unlinking any bridge file on error/oversize.
- Keep untrusted payload parsing/formatting **inside** `_process_file`'s `try/except` after `.inflight.*` rename so poison pills dead-letter instead of stranding forever.
- In `scripts/discord_bot/bridge.py`, `fsync` before atomic `os.replace`, distinguish malformed `res_*.json` from `server_offline`, and never silently unlink events when dead-letter move raises `OSError`.

## 2. Health, Backups & CI/CD
- `/readyz` fails closed (`503 snapshot_absent`) when `discord_server_state.json` is missing (`FASTDL_REQUIRE_SNAPSHOT=0` opt-out for static-only FastDL). `/healthz` returns `X-ReZE-Service: fastdl`.
- Encrypted backups (`scripts/backup.sh --encrypt`) must use the authenticated `REZEENC1` Encrypt-then-MAC envelope (`PBKDF2-HMAC-SHA256`, `hmac.compare_digest` before decrypt, secrets via `fd`, concurrent stderr drain).
- Every `build/release/*` artifact produced in `.github/workflows/release.yml` must have a matching upload step (enforced by `ci-release-artifact-liveness`). Keep CI images digest-pinned (`@sha256:...`).
- `deploy/reze-fastdl.service` and `deploy/reze-discord.service` run foreground under systemd (`BindsTo`/`PartOf=reze.service`); keep `server.cfg` generated only via `scripts/install/_config.py`.
- Reopen log fds on `SIGHUP` and `doRollover()` (`scripts/fastdl/fastdl_process.py`).

## 3. Remote Validation & Secret Handling
- Never expose, print, log, copy, or commit private keys, access tokens, or Cloudflare service-token values; read required secrets from the maintainer's local Keychain only.
- For remote SSH validation, read gitignored `AGENTS.local.md` (if present) or use a locally configured SSH alias with `BatchMode=yes`. Never commit personal usernames, hostnames, key paths, or token identifiers.
- Run remote x86_64 validation in a **separate disposable checkout**; never reset, clean, switch branches, commit, tag, or push in the maintainer's existing remote checkout.
- Suppress macOS AppleDouble metadata (`._*`) in transfer archives and strip sidecars from the disposable checkout only.
- If the native x86_64 runner is unavailable, never describe release scenarios as passing or native.
