# Spec: Anti-Grief `/report` Telemetry & `/linkdiscord` Free-VIP Loop (`anti-grief-discord-loop`)

- **Milestone:** `v3.0.0-beta.4`
- **Horizon:** `present-proof`
- **Area:** `js`
- **Playtest Required:** Yes (live `/report` embed telemetry + `/linkdiscord` Free-VIP verification)

---

## 1. Goal & Market Signal

Public CS 1.6 Zombie Escape servers live or die by two operational loops: fast grief moderation (catching players who prematurely press hold triggers or shoot breakable bridges before humans cross) and Discord community retention (converting casual joiners into verified Discord members who return for events and updates).

ReZE already ships an asynchronous Discord webhook outbox (`native/scripts/addons/discord_bridge.js` → `scripts/fastdl/fastdl_webhooks.py`) and NextClient RSA/HWID tracking (`player.nextClient.verified`, `player.nextClient.hwid`). Wiring `/report <player> <reason>` with recent trigger/breakable history and `/linkdiscord` one-time verification codes closes both loops with zero blocking network I/O on the GoldSrc game thread.

## 2. Non-Goals

- Do **not** perform blocking HTTP requests, Discord REST API calls, or store OAuth tokens inside QuickJS/HLDS.
- Do **not** trigger automatic kicks or bans directly from `/report` (reports go to Demo Reviewers/admins in Discord).
- Do **not** allow `/linkdiscord` to grant admin/RCON/config flags; all dynamic VIP grants must pass through `admin.filterSafeDynamicFlags`.

## 3. Affected Files & Config/Schema Impact

- `configs/reze/retention.json` & regenerated `configs/schemas/retention.schema.json`:
  - Add `discord.events.player_report` (default `true`).
  - Add `discord.report`: `{ enabled: true, cooldown_seconds: 60, min_reason_len: 4, max_reason_len: 160, history_window_sec: 120, max_history_entries: 12 }`.
  - Add `discord.link`: `{ enabled: true, code_ttl_seconds: 600, code_length: 8, free_vip_flags: "t" }`.
- `native/scripts/addons/discord/report.js` (new helper module, <400 lines):
  - Maintain a bounded per-slot ring buffer capturing `trigger_activated`, `entity_breakable_damage`, and `entity_breakable_killed` events with map/round/timestamp metadata (cleared on `map_end` and `player_disconnect`).
  - Register `/report <player> <reason>` (chat) and `reze_report` (console) enqueuing sanitized `player_report` payloads (reporter, suspect name, `authId`, NextClient `verified` + `hwid`, map/round/UTC timestamp, and recent trigger/breakable timeline) into `addons/reze/data/webhook_bridge/outbox/`.
- `native/scripts/addons/discord/link.js` (new helper module, <400 lines):
  - Register persistent `"discord"` profile extension (`profiles.registerExtension("discord", { discordId: "", linkedAt: 0 })`).
  - Implement `/linkdiscord` generating cryptographic one-time codes (`reze.server.randomHex`) persisted via `writeFileAtomic` (`addons/reze/data/discord_links_pending.json`) with expiry pruning.
  - Implement admin/bridge console commands `reze_discord_confirm_link <code> <discord_id>`, `reze_discord_unlink <target>`, and `reze_discord_link_status`, plus `"discord_linked"` dynamic VIP provider via `admin.registerDynamicFlagProvider`.
- `native/scripts/addons/discord_bridge.js`: wire `report.js` and `link.js` cleanly, reusing `sanitizeUntrustedText` and outbox queueing while staying well under the 700-line `AGENTS.md §6` target.
- `scripts/fastdl/fastdl_webhooks.py`: format `player_report` embeds for Demo Reviewers with structured suspect/reporter/timeline fields.
- `configs/reze/lang/{en,es,pt,tr,ro,fr}.json`: add matching i18n keys for `/report` and `/linkdiscord` across all 6 locales.
- `native/scripts/types/reze-sdk.d.ts` & `docs/OPERATIONS.md`: document `/report`, `/linkdiscord`, and `reze_discord_confirm_link`.
- `tests/discord_bridge_test.mjs` & `tests/test_discord_bridge.py`: cover trigger/breakable history ring buffer, `/report` cooldown & Markdown/mention sanitization, `/linkdiscord` TTL/confirm/unlink/persistence, dynamic VIP flag filtering, and Python webhook embed formatting.

## 4. Implementation Plan

1. Add `discord.events.player_report`, `discord.report`, and `discord.link` defaults to `configs/reze/retention.json` and regenerate `configs/schemas/retention.schema.json` via `scripts/generate_config_schemas.py`.
2. Implement `native/scripts/addons/discord/report.js` and `native/scripts/addons/discord/link.js`, and integrate them into `native/scripts/addons/discord_bridge.js`.
3. Update `scripts/fastdl/fastdl_webhooks.py` to format `player_report` Discord embeds cleanly.
4. Add i18n translation keys for `/report` and `/linkdiscord` across `configs/reze/lang/{en,es,pt,tr,ro,fr}.json`.
5. Update `native/scripts/types/reze-sdk.d.ts`, `docs/OPERATIONS.md`, and `CHANGELOG.md` (`## [Unreleased]`), and regenerate API docs if inputs changed.
6. Add unit & contract tests in `tests/discord_bridge_test.mjs` and `tests/test_discord_bridge.py`.

## 5. Automated Verification (`AGENTS.md §3`)

- `./scripts/deploy.sh --clean`
- `./scripts/gitops-check.sh --skip-build`
- `python3 -m unittest discover -s tests -p "test_*.py"`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario`

## 6. Human Playtest Gate

- Join a staging server on port `27099`, activate a trigger or damage a `func_breakable`, and run `/report <player> <reason>` in chat; confirm the generated outbox/Discord embed contains suspect AuthID, NextClient HWID (when present), and the recent trigger/breakable timeline.
- Run `/linkdiscord` in chat, confirm the issued one-time code via server console `reze_discord_confirm_link <code> <discord_id>`, and verify `/vipstatus` shows the granted Free-VIP flag (and disappears after `reze_discord_unlink`).
