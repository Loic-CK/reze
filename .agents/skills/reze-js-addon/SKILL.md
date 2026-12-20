---
name: reze-js-addon
description: >-
  ReZE JS gameplay engine, addon lifecycle, command registration, config, and SDK invariants.
  Activate when editing native/scripts/, configs/reze/, or configs/schemas/.
---

# ReZE JS Addon & Platform Invariants

Read this skill before modifying anything under `native/scripts/` or `configs/`.

## 1. Golden Exemplars (One Pattern Only)
- Mirror [retention.js](../../../native/scripts/addons/retention.js) and [nextclient.js](../../../native/scripts/addons/nextclient.js) for all new or refactored addons.
- Do **not** introduce new mutable god-context service locators, 30-field destructured dependency bags, or ad-hoc singleton state modules.
- Reuse canonical modules: `native/scripts/core/utils.js` (e.g., `makeCancellable`), `native/scripts/core/constants.js`, and `native/scripts/core/config.js` (`CONFIG_DIRS`, `DOMAINS`).

## 2. Hot-Reload Lifecycle Contract
- Every module registered in `stackLifecycle` inside `native/scripts/main.js` must expose `cleanup()` that unsubscribes all `reze.on`, `core.on`, `cfg.onReload`, and command registrations, clears timers, and resets transient maps.
- **Symmetry rule:** if a module registers `snapshot`, it must also register `restore` (enforced by `scripts/check_arch_invariants.py`).
- Never leave a second `reze.on("after_reload", ...)` listener in `main.js`.
- Use `*Async` profile auth methods (`registerAccountAsync`, `loginAccountAsync`, etc.) for live commands/RPC so PBKDF2 never stalls the 1000 Hz tick loop; guard post-`await` state with `connected` and `userId` checks.

## 3. Commands, Configs & Test Isolation
- Register player/admin commands via `commands.registerCommand({...})`, not raw `reze.on("client_command", ...)` (ratcheted by `scripts/check_arch_invariants.py`).
- Every `configs/reze/*.json` key needs an active reader or explicit `_doc_*` / `_legacy` annotation; regenerate schemas via `python3 -B scripts/generate_config_schemas.py`.
- Keep `boss.testMode === true` isolated from rewards, RPG stats, `boss_defeated_participants`, and `boss_defeated` broadcasts.
- Keep `native/scripts/types/reze.d.ts` and generated API docs in sync (`python3 -B scripts/generate_reze_api.py`).

## 4. Validation
- `node --input-type=module --check <file>` on changed ES modules
- `./scripts/deploy.sh --clean` and `./scripts/gitops-check.sh --skip-build`
- `python3 -m unittest discover -s tests -p "test_*.py"`
- Isolated port-`27099` scenarios (+ `reze_native_hot_reload.scenario` when changing lifecycle hooks).
