# Spec: Multi-Language JSON i18n Core & `/lang` Selector (`i18n-core`)

- **Milestone:** `v3.0.0-beta.3`
- **Horizon:** `present-proof`
- **Area:** `js`
- **Playtest Required:** Yes (in-game `/lang` switch across menus, HUD, chat, and quests)

---

## 1. Goal & Market Signal

Over 80% of live 32/32 CS 1.6 Zombie Escape servers serve **Spanish-speaking LATAM, Brazil (Portuguese), Balkans/Romania, Turkey, and Maghreb/MENA** communities. Zombie Escape Rebuild v1.3 shipped 4-language localization (EN/PL/TR/RO). Today, ReZE's chat messages, HUD labels, menus, and quests are hardcoded in English, forcing regional operators to fork JS modules to localize their servers.

## 2. Non-Goals

- Do **not** translate RCON/console diagnostic logs or internal error stack traces (keep server logs English for debugging).
- Do **not** introduce external npm/i18n runtime dependencies inside QuickJS-ng.
- Do **not** localize all 12 technical docs in this item — translate only player-facing runtime strings + a concise ES/PT/TR Quick Start landing section/summary.

## 3. Affected Files & Config/Schema Impact

- `configs/reze/core.json` & `configs/schemas/core.schema.json`:
  - Add `i18n`: `{ "default_lang": "en", "allow_player_override": true, "enabled_langs": ["en", "es", "pt", "tr", "ro", "fr"] }`.
- `configs/reze/lang/{en,es,pt,tr,ro,fr}.json`:
  - Flat or 2-level namespaced key-value JSON dictionaries (`{key}` interpolation, e.g., `"{name} activated {label}!"`) with `en.json` as canonical fallback.
- `native/scripts/core/i18n.js`:
  - Loader with `t(playerOrLang, key, vars?)`, automatic fallback chain (`player.lang` → `core.i18n.default_lang` → `"en"` → `key`), hot-reload support via `reze_reload`, and prototype-pollution guards (`FORBIDDEN_KEYS` from `core/utils.js`).
  - Persist per-player language choice on player profiles (`modules/profiles/schema.js`) and expose `/lang` menu/command.
- Core player-facing modules updated to use `i18n.t(...)`:
  - `modules/hud/` (status lines, banners, defend/boss bar labels)
  - `modules/shop/` & `modules/classes/` (menu headers & key prompts)
  - `modules/director/` (countdown, infection, escape win/loss, button trigger announcements)
  - `addons/retention/` (Happy Hour banners, quest progress/completion, `/vipstatus`)
  - `addons/mapvote.js` (`/rtv`, `/nominate`, vote prompts)
- `native/scripts/sdk/index.js` & `native/scripts/types/reze-sdk.d.ts`: expose `sdk.i18n.t(...)` for custom ES2023 modders.
- `tests/test_i18n.py` & `tests/i18n_test.mjs`: validate key parity across all 6 locale files (no missing keys, no mismatched `{placeholder}` tokens, safe fallback, hot-reload).

## 4. Implementation Plan

1. Design `configs/reze/lang/en.json` key catalog covering high-visibility player strings (HUD, round lifecycle, shop, classes, mapvote, quests, Happy Hour, `/lang` menu).
2. Implement `native/scripts/core/i18n.js` (strictly <400 lines), wire `lang` field into profile persistence, and add `/lang` command + menu.
3. Author complete, natural translations for `es.json`, `pt.json`, `tr.json`, `ro.json`, and `fr.json` with placeholder parity enforced by `tests/test_i18n.py`.
4. Migrate core player-facing strings in HUD, director, shop, classes, mapvote, and retention addons to `i18n.t(...)` while preserving exact English output when `lang === "en"`.
5. Update `scripts/gitops-check.sh` / schema generator as needed and regenerate `docs/REZE_API.md`.

## 5. Automated Verification (`AGENTS.md §3`)

- `./scripts/deploy.sh --clean`
- `./scripts/gitops-check.sh --skip-build`
- `python3 -m unittest discover -s tests -p "test_*.py"` (including new locale key & placeholder parity tests)
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario`

## 6. Human Playtest Gate

- Join a server, run `/lang`, switch to `es`, `pt`, and `tr`, and verify menus, HUD bars, round countdowns, and chat notifications render cleanly within CS 1.6 GoldSrc byte limits (no truncated menus or garbled non-ASCII control codes).
- Reconnect and confirm the chosen language persists on the player's profile.
