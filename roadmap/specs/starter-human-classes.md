# Spec: Starter human classes (`starter-human-classes`)

- **Milestone:** `v3.1.0`
- **Horizon:** `present-proof`
- **Area:** `js`
- **GitLab:** #11
- **Playtest Required:** Yes

---

## 1. Goal

Give humans four modest trade-offs through `/hclass` while preserving Classic for players who never choose a preset. Ship after GA and `i18n-core`.

## 2. Non-Goals

Keep zombie and hero tuning, infection rules, weapons, RPG bonuses and movement settings unchanged. Engineer and Medic are stat presets without building or healing abilities.

## 3. Affected Files

- `configs/reze/classes.json`, `configs/reze/core.json` (existing defaults), `native/scripts/core/config_schemas.js` (`classEntrySchema` currently requires non-empty `model`), `configs/schemas/classes.schema.json` and `scripts/generate_config_schemas.py` for item constraints.
- Under `native/scripts/`, use `modules/classes.js` and `modules/classes/{registry,selection,lifecycle,stats}.js` with `core/i18n.js`.
- `configs/reze/lang/{en,es,pt,tr,ro,fr}.json`, new `tests/test_human_classes.py` and `tests/human_classes_test.mjs`, existing `tests/test_i18n.py`.

## 4. Implementation Plan

1. Replace the stale empty-list note, relax `classEntrySchema.model` in `native/scripts/core/config_schemas.js` so human classes accept `""` (while keeping zombie classes validated as needed) and regenerate `configs/schemas/classes.schema.json`, then populate `humans` in this order. Use the label as `name`, a short trade-off as `desc`, `team` and `role` both `"human"`, `armor: 0`, `knockback_res: 1.0`, `damage_mult: 1.0` and empty strings for `model`, `claw_vmodel`, `claw_pmodel` and `flags`.

   | key | name | health | speed | gravity |
   | --- | --- | ---: | ---: | ---: |
   | hu_classic | Classic | 100 | 250 | 1.00 |
   | hu_runner | Runner | 90 | 260 | 1.00 |
   | hu_defender | Defender | 110 | 240 | 1.00 |
   | hu_engineer | Engineer | 95 | 250 | 0.98 |
   | hu_medic | Medic | 105 | 245 | 1.00 |

2. Keep `classes.allow_menu: true` and `classes.default_human: ""`. Selection falls through to the first matching role, so Classic must lead. Honor explicit valid defaults and queued choices. Preserve the no-class path for `classes.local.json` with `{"humans":[]}`. Validate unique keys across teams, valid roles and finite positive health, speed and gravity before publishing the registry. Reject invalid overrides without partially replacing it. Keep custom classes outside the preset balance limits supported.
3. Translate `class_names.<key>` and new `class_desc.<key>` for all five entries in EN/ES/PT/TR/RO/FR. Use `i18n.t` per viewer with config name/description fallback. Show the description on selection, keeping menu rows short.
4. Retain the current instant-switch limit and HP ratio on a live switch. Never refill armor on switch. On `reze_reload` and `reze_js_reload`, remap current and queued IDs by stable key for both teams, including snapshot/restore. Clear missing choices, defer new base stats to spawn and prevent stale menu IDs from selecting another class. Clean up hooks on teardown.

## 5. Automated Verification

Use the Python wrapper to run the JS fixture against the registry and player mocks. Assert every row's effective spawn stats, empty and explicit defaults, duplicate and malformed rejection, permission checks, 50/100 → 45/90 on switching to Runner, second-switch queueing, infection and humanization. Reorder then remove entries across both reloads and verify zombie choices, slot reuse and single callbacks. Check schema rejection of nonnumeric health and locale key/placeholder parity.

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

- Join without a selection and confirm Classic at 100 HP. Compare all four presets on the same route with the same gun. Reject mandatory picks or gravity shortcuts past map gates.
- Switch wounded, queue a second choice, get infected and respawn. Repeat after both reloads. Check `/lang` and `/hclass` in all six languages for readable names and descriptions.
