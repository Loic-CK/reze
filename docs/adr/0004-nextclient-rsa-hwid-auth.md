# ADR 0004: Built-In NextClient RSA-2048/HWID Auth with Vanilla Fallback

- **Status:** Accepted
- **Date:** 2026-12-18

## Context

Many CS 1.6 Zombie Escape players connect with **NextClient** (which supports client verification, hardware IDs, platform detection, `SandboxCvar`, `HudSprite`, and private precache manifests), while many others still connect with **vanilla Steam or legacy Non-Steam CS 1.6** clients.

ReZE needs tamper-resistant NextClient verification and HWID bans for anti-grief/moderation without:
1. Blocking or penalizing vanilla CS 1.6 players who lack NextClient extensions.
2. Coupling `reze_mm_i386.so` to an external `libcrypto`/OpenSSL ABI on arbitrary 32-bit Linux hosts.

## Decision

Implement the NextClient wire protocol (`nclm` and legacy `ncla` framing via `HandleNetCommand`, `SV_SendServerinfo`, `ClientConnected`, `SV_DropClient`) and RSA-2048 cryptography directly in C++20 inside [`native/src/bridge/nextclient.cpp`](../../native/src/bridge/nextclient.cpp) and [`native/src/bridge/nextclient_crypto.cpp`](../../native/src/bridge/nextclient_crypto.cpp), with strict non-blocking fallback for vanilla and unverified clients.

### Protocol & Crypto Design
- **Zero external crypto dependencies:** Pure C++20 2048-bit Montgomery arithmetic (`Rsa2048PublicOp`) plus internal SHA-256 (`crypto_sha256.h`). Official `CS-NextClient` RSA-2048 public keys (`rsa-1`..`rsa-6`) are embedded, with optional operator key reload from `addons/reze/configs/nextclient_pkeys/active.txt` + `<name>.pem` (rejecting symlinks, unsafe names, and files `> 8192` bytes).
- **Challenge-response handshake:** On `kVerificationRequest(keyVer)`, the server generates a `196`-byte CSPRNG nonce from `/dev/urandom`, encrypts it with **EME-PKCS1-v1_5**, and sends it over `SVC_SENDCVARVALUE` (57) with wire-exact `NclmSizeBufWriter` escaping. On `kVerificationResponse`, the returned nonce is checked using `ConstantTimeEqual`.
- **HWID recovery:** Only **after** the RSA challenge succeeds (`slot.verification.verified`), `kHardwareId` accepts a `256`-byte **RSASSA-PKCS1-v1_5** signature over `hwid_hex[64] || SHA-256(nonce)[32]`. Binding `SHA-256(nonce)` prevents replaying another player's captured HWID signature across connections.
- **Non-blocking fallback:** Vanilla CS 1.6 clients, clients declaring `ncl_ver`/`_ncl` userinfo, unsigned/preview builds sending `kDeclareVersionRequest` without RSA verificator, unknown key requests, or failed challenge mismatches are **never kicked** — they connect normally with `verified=false` and empty `hwid`. Slot state resets on `ClientConnected`, `SV_DropClient`, `OnClientDisconnect`, and `OnServerDeactivate`.

### Threat Model
- **Mitigates:** Spoofed NextClient version claims being treated as verified, cross-session replay of HWID signatures, forged HWIDs without the corresponding RSA private key, symlink/path-traversal attacks on `nextclient_pkeys/`, and timing side channels on nonce/hash comparisons.
- **Does not mitigate:** Hardware spoofing inside a compromised legitimate NextClient process, or evasion by switching to a vanilla client (`verified=false` signals lower trust to `/report` embeds and moderation policies).

## Consequences

- **Positive:** Zero OpenSSL ABI/version coupling on `i386` Linux, reliable `verified` + `hwid` signals for anti-grief triage and HWID bans, progressive enhancement for NextClient users, and zero disruption to vanilla CS 1.6 players.
- **Negative / Trade-offs:** Hand-rolled big-integer/DER code increases review surface and must remain fuzzed and validated (see `tests/fuzz/` harnesses). Key rotation requires shipping updated embedded keys or managing `addons/reze/configs/nextclient_pkeys/`.
