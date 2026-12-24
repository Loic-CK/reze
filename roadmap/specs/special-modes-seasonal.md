# Spec: Special rounds and seasonal overlays (`special-modes-seasonal`)

- **Milestone:** `v3.1.0`
- **Horizon:** `present-proof`
- **Area:** `js`
- **GitLab:** #12
- **Playtest Required:** Yes

---

## 1. Goal

Let operators opt into Swarm, Armageddon and Multi-Boss independently after GA. Offer reversible Halloween and Winter themes with localized round announcements.

## 2. Non-Goals

No calendar activation, permanent economy changes, new boss entities, forced downloads or global gravity cvar changes.

## 3. Affected Files

- `configs/reze/core.json`, `native/scripts/core/config_schemas.js`, `configs/schemas/{core,map}.schema.json`, new tracked `configs/reze/seasons/{halloween,winter}.json` (outside operator-protected `custom/` so `scripts/docker/production-entrypoint.sh` upgrades receive them) and `configs/reze/lang/{en,es,pt,tr,ro,fr}.json`.
- Under `native/scripts/`, extend `addons/rounds.js` with a focused helper. Integrate with `core/config.js`, `core/engine/{gameplay,state}.js`, `core/i18n.js`, `modules/classes.js` and `modules/director.js`. Preserve the isolation in `addons/bosses/`.
- New `tests/test_special_modes.py` and `tests/special_modes_test.mjs`, existing locale tests.

## 4. Implementation Plan

1. Keep `modes.special_enabled: false`, classic weight 100 and existing multi/nemesis/lowgrav weights 35/20/25 when enabled. Add `modes.swarm`, `modes.armageddon` and `modes.multi_boss` with integer `weight` (0–100, default 0) and `min_players` (defaults 6/8/10 respectively, minimum 4, maximum 32). Use `core.registerMode` by stable key, `allowShop: true`, and zero special weights when disabled. Guard forced selections in `mode_select_pre` too, since they precede the normal checks.
2. On `mode_start`, recheck eligible alive humans. Shuffle once, attempt each player at most once using multi's `core.infect` path and count successes only. Leave at least two humans. Below minimum or with no successes, let core's zero-zombie Classic fallback run. Never start a second infection wave.
   - **Swarm** infects half the roster rounded down, capped at 12. Keep multi's own ratio and caps unchanged.
   - **Armageddon** infects one quarter rounded up, capped at eight. Promote the first successful pick using Nemesis HP (`base_hp + hp_per_human × remaining humans`) and apply lowgrav's `gravity_scale` and `speed_mul` once to both teams, including later infections. Keep 9999 damage exclusive to nemesis.
   - **Multi-Boss** promotes up to two successful picks. Divide the same total HP budget across actual picks with integer remainder assigned to the first. Apply tagged max-health modifiers and set current health once. Keep normal infection damage.
3. Director tracks one boss. Keep these player bosses in a round-owned roster keyed by slot and user ID, with a localized count banner. Never overwrite the map boss or register multiple director bosses. Exclude `boss.testMode === true` from all counts, XP/AP, RPG stats, rewards, `boss_defeated_participants` and `boss_defeated` broadcasts. Do not synthesize boss rewards for promoted players.
4. Add `modes.season: "off"` with allowlisted `halloween` and `winter` values set via `core.local.json`. Read only the selected tracked `seasons/<season>.json` overlay through a safe allowlisted config helper (kept outside `custom/`, which `scripts/deploy.sh` and `scripts/docker/production-entrypoint.sh` exclude on upgrades). Permit a matching `banner_key` and optional integer mode weights only (Halloween favors Swarm, Winter favors lowgrav). Never enable disabled specials or zero-weight modes. Invalid overlays fall back to base settings. Use `i18n.broadcastChat` for `rounds.swarm`, `rounds.armageddon`, `rounds.multi_boss` with `{count}` and `rounds.season_halloween` or `rounds.season_winter` once per round in all six locales.
5. Freeze settings per round. Re-register weights on config reload for the next selection. Snapshot/restore active roster and modifier ownership on JS reload without replaying starts. Clear on death, humanization, disconnect, round end, map change and cleanup. Unsubscribe hooks. Limit work to events and bounded 32-slot passes, with no polling, file reads or new allocations on the 1000 Hz tick.

## 5. Automated Verification

Exercise seeded selection, disabled and forced modes, vetoes, low population, partial infections, disconnects and no double starts. At 12 humans expect 6/3/2 infected and two 5000 HP bosses in Multi-Boss with stock settings. Assert director state unchanged, zero test boss side effects, one banner per type, valid placeholder parity, overlay off → Halloween → Winter → off and no modifier drift after reload.

Run after implementation. Run each server scenario separately on isolated port 27099.
Require zero FAIL and zero `[ReZE-JS ERROR]` lines.

```bash
python3 -B scripts/generate_config_schemas.py
./scripts/deploy.sh --clean
./scripts/gitops-check.sh --skip-build
python3 -m unittest discover -s tests -p "test_*.py"
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_hot_reload.scenario
```

## 6. Human Playtest Gate

- Run all three modes with 12 players or bots on 27099. Verify counts, chase balance, escape routes, simultaneous map boss HUD and cleanup after antidote, death and round end.
- Toggle each theme during play. Confirm next-round changes, mixed-language banners, unchanged Classic when disabled and no tick-time regression against the same map and population.
