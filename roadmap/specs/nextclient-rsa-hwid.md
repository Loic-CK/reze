# Spec: NextClient RSA Verification, HWID Tracking & Verified Free-VIP (`nextclient-rsa-hwid`)

- **Milestone:** `v3.0.0-beta.3`
- **Horizon:** `present-proof`
- **Area:** `native`
- **Playtest Required:** Yes (live NextClient vs. vanilla Steam/Non-Steam join test)

---

## 1. Goal & Market Signal

NextClient is one of CS 1.6 Zombie Escape's two defining 2026 breakthroughs. Server owners rely on NextClient's **cryptographic RSA verification** to safely award automatic Free-VIP (driving players off malware-risky installers onto auditable NextClient builds) and **Hardware-ID (HWID) tracking** to ban persistent griefers across dynamic Non-Steam IPs/AuthIDs.

Currently in `native/src/bridge/nextclient.cpp`:
- `c2s::kVerificationResponse` and `c2s::kHardwareId` (lines 203–206) are no-op `break` stubs.
- `slot.info.verified` is never set `true` anywhere in C++ (only cleared to `false`).
- `configs/reze/nextclient.json` has `bonus_xp_mult` but no `verified_free_vip_flags` provider and no HWID ban store.

## 2. Non-Goals

- Do **not** break or alter vanilla Steam or legacy Non-Steam clients when NextClient is absent.
- Do **not** implement `>999 HP` extended health HUD in this item (deferred to `v3.2.0` `nextclient-hp-above-999`).
- Do **not** add external network calls or external crypto library dependencies if a minimal, audited RSA verification implementation (or standard system OpenSSL/mbedTLS statically/cleanly verified by `check-glibc.sh`) can verify NextClient's official challenge-response protocol cleanly on i386.

## 3. Affected Files & Config/Schema Impact

- `native/src/engine_api.h`: add `std::string hwid` (or bounded fixed buffer) to `NextClientInfo` and expose `OnNextClientHwid` / updated `OnNextClientReady`.
- `native/src/bridge/nextclient.h` & `native/src/bridge/nextclient.cpp`:
  - Implement server-to-client verification challenge + `c2s::kVerificationResponse` RSA signature verification using NextClient's documented public keys and protocol framing.
  - Parse `c2s::kHardwareId`, validate bounded ASCII/hex length, store per-slot HWID, and emit JS event/hook.
  - Ensure all untrusted network lengths are bounds-checked before arithmetic (matching existing hardening).
- `native/src/js_bindings/player.cpp` & `native/src/js/events.cpp`: expose `player.nextClient.hwid` (read-only string) and real `player.nextClient.verified` boolean.
- `native/scripts/types/reze.d.ts` & `native/scripts/types/reze-sdk.d.ts`: document `hwid` and updated NextClient status/ban APIs.
- `configs/reze/nextclient.json` & `configs/schemas/nextclient.schema.json`:
  - Add `verified_free_vip_flags` (default `""` or safe `"t"`, filtered through `admin.filterSafeDynamicFlags`).
  - Add `hwid_bans_enabled` (default `true`).
- `native/scripts/addons/nextclient.js` (and helper module under `native/scripts/addons/nextclient/`):
  - Register `"nextclient_verified"` dynamic VIP flag provider via `admin.registerDynamicFlagProvider`, granting `verified_free_vip_flags` **only** when `p.nextClient.verified === true`.
  - Add persistent HWID ban store (`addons/reze/data/hwid_bans.json` via `writeFileAtomic`), admin commands `reze_ban_hwid` / `reze_unban_hwid` / `reze_list_hwid_bans`, and automatic kick on connect when a player's HWID matches.
- `tests/nextclient_test.mjs` & `tests/test_nextclient.py` (plus C++ host unit test if applicable): cover verified vs. spoofed/unverified NextClient, `verified_free_vip_flags` filtering, and HWID ban persistence/enforcement.

## 4. Implementation Plan

1. Audit NextClient Server API protocol wire format (`kVerificationRequest` → `s2c` challenge → `c2s::kVerificationResponse` RSA check, and `c2s::kHardwareId` payload) and verify i386 glibc compatibility (`scripts/ci/check-glibc.sh`).
2. Implement bounded C++ parsing and cryptographic verification in `native/src/bridge/nextclient.cpp`; keep all existing userinfo fallback (`ncl_ver`) strictly `verified = false`.
3. Expose `player.nextClient.hwid` and wire `verified_free_vip_flags` + persistent HWID ban store in `native/scripts/addons/nextclient.js` (splitting into `native/scripts/addons/nextclient/hwid_bans.js` to stay well under the 700-line `AGENTS.md §6` limit).
4. Regenerate config schemas (`scripts/generate_config_schemas.py`) and API docs (`scripts/generate_reze_api.py`).
5. Add unit tests for verified VIP grants, spoofed-client rejection, and HWID ban kick/unban persistence.

## 5. Automated Verification (`AGENTS.md §3`)

- `./scripts/deploy.sh --build-native --clean`
- `./scripts/gitops-check.sh`
- `python3 -m unittest discover -s tests -p "test_*.py"`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario`
- Verify `scripts/ci/check-glibc.sh` passes on the built `reze_mm_i386.so`.

## 6. Human Playtest Gate

- Join a local/test ReZE server with an official NextClient build and confirm `reze_nextclient_status` reports `verified=yes` and non-empty `hwid`.
- Confirm verified NextClient receives `verified_free_vip_flags`, while a vanilla Steam/Non-Steam client spoofing `setinfo ncl_ver 2.4.0` remains `verified=no` and gets zero VIP flags.
- Confirm `reze_ban_hwid` disconnects and blocks reconnection on the banned HWID, and `reze_unban_hwid` restores access.
