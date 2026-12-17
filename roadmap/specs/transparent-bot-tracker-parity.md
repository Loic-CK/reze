# Spec: Transparent YaPB Seeding & Bot-Filtered Server Tracker Parity (`transparent-bot-tracker-parity`)

- **Milestone:** `v3.0.0-beta.4`
- **Horizon:** `present-proof`
- **Area:** `ops`
- **Playtest Required:** No (deterministic config, cvar, installer, and YaPB scenario checks)

---

## 1. Goal & Market Signal

CS 1.6 players still rely on external server monitors (`CSBorka`, `AACGUARD`, `GameTracker`, `tsarvar`) that actively filter or delist servers suspected of fake-player spoofing (hidden bots, fake ping `yb_show_latency 2`, or inflated `>32` slot counts). At the same time, new Zombie Escape servers need dead-hour YaPB seeding so solo joiners can play immediately instead of leaving empty lobbies.

ReZE must make YaPB dead-hour seeding 100% transparent by default: accurate `A2S_INFO` `Bots` counts, visible `BOT` tags in the scoreboard (`yb_show_latency 1`), strictly forbidden fake pings, `<=32` maxplayers parity, and explicit operator presets (`transparent_dead_hour`, `human_triggered`, `off`).

## 2. Non-Goals

- Do **not** hide bots from `A2S_INFO` / `A2S_PLAYER` queries, spoof bot pings (`yb_show_latency 2`), spoof SteamIDs, or bypass monitor bot-detection heuristics.
- Do **not** modify C++ native binaries or `VERSION`.

## 3. Affected Files & Config/Schema Impact

- `configs/reze/bots.json` & regenerated `configs/schemas/bots.schema.json`:
  - Add `seeding` block: `{ preset: "transparent_dead_hour", join_after_player: false, transparent_bot_tag: true, forbid_fake_ping: true, name_prefix: "" }` (`preset` enum: `"transparent_dead_hour"`, `"human_triggered"`, `"off"`).
- `native/scripts/addons/bots/config.js` & `native/scripts/addons/bots/runtime.js`:
  - Read and normalize `bots.seeding`.
  - Enforce `yb_show_latency` (`1` when `transparent_bot_tag` is true, `0` when false; never `2` when `forbid_fake_ping` is true), `yb_show_avatars 0`, `yb_join_after_player` (`1` if `preset === "human_triggered"` or `join_after_player === true`, else `0`), and `yb_name_prefix`.
  - Honor `seeding.preset` in `desiredQuota()`: `"off"` returns `0` (unless explicit `reze_bot_quota` override), `"human_triggered"` returns `0` when `realPlayers() === 0`, and `"transparent_dead_hour"` fills up to `targetTotal`.
  - Surface seeding preset and transparency status in `reze_bot_status`.
- `scripts/install/_dependencies.py`:
  - Set managed `yapb.cfg` defaults `yb_show_latency "1"` and `yb_show_avatars "0"` alongside existing `yb_quota` / `yb_join_after_player` reconciliation.
- `docs/OPERATIONS.md`:
  - Add **Transparent YaPB Seeding & Server Tracker Parity** section documenting the three seeding presets, `A2S_INFO` `Bots` reporting, why `yb_show_latency 2` is forbidden, and `<=32`-slot monitor hygiene.
- `tests/yapb_director_test.mjs`, `tests/test_yapb_director.py`, and `tests/test_installer.py`:
  - Cover all three seeding presets, `desiredQuota()` at 0 vs >0 real players, `forbid_fake_ping` enforcement, and `yapb.cfg` installer defaults.

## 4. Implementation Plan

1. Add `seeding` configuration defaults to `configs/reze/bots.json` and regenerate `configs/schemas/bots.schema.json` via `scripts/generate_config_schemas.py`.
2. Update `native/scripts/addons/bots/config.js` and `native/scripts/addons/bots/runtime.js` to enforce transparent YaPB cvars (`yb_show_latency`, `yb_show_avatars`, `yb_join_after_player`, `yb_name_prefix`), implement seeding presets in `desiredQuota()`, and report seeding status in `reze_bot_status`.
3. Update `scripts/install/_dependencies.py` managed `yapb.cfg` defaults (`yb_show_latency "1"`, `yb_show_avatars "0"`).
4. Add unit tests in `tests/yapb_director_test.mjs`, `tests/test_yapb_director.py`, and `tests/test_installer.py`.
5. Document tracker-safe seeding in `docs/OPERATIONS.md` and add a concise entry under `CHANGELOG.md` `## [Unreleased]`.

## 5. Automated Verification (`AGENTS.md §3`)

- `./scripts/deploy.sh --clean`
- `./scripts/gitops-check.sh --skip-build`
- `python3 -m unittest discover -s tests -p "test_*.py"`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_yapb_bots.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_yapb_ze.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario`

## 6. Human Playtest Gate

- Not required for merge (`playtest_required: false`; verified deterministically by config/cvar/scenario checks). Optional staging check: query `A2S_INFO` on port `27099` and verify `Bots` equals live YaPB count while scoreboard displays `BOT` latency tags.
