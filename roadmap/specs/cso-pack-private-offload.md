# Spec: CSO-style starter pack and NextClient private assets (`cso-pack-private-offload`)

- **Milestone:** `v3.1.0`
- **Horizon:** `future-proof`
- **Area:** `js`
- **GitLab:** #13
- **Playtest Required:** Yes

---

## 1. Goal

After GA and `nextclient-rsa-hwid`, ship an optional pack of original or redistribution-cleared weapon finishes. Keep gameplay identical across client types and reserve GoldSrc model slots for maps.

## 2. Non-Goals

No proprietary CSO rips, native protocol changes, paid combat upgrades, mandatory NextClient install or runtime downloads by server scripts.

## 3. Affected Files

- `configs/reze/weapons.json` (`custom_weapons` and `skins`, no separate `custom_weapons.json`), `configs/reze/nextclient.json`, `native/scripts/core/config_schemas.js` (`customWeaponEntrySchema`, `weaponSkinEntrySchema`, `nextclientPrivateAssetSchema`), `configs/schemas/{weapons,nextclient}.schema.json`.
- Under `native/scripts/`, audit `addons/custom_weapons.js`, `addons/custom_weapons/{registry,skins,runtime,altfire}.js`, `core/assets.js`, `addons/nextclient.js` and `addons/nextclient/helpers.js`.
- New `docs/CSO_PACK.md` and licensed pack manifest with source, license, sizes and SHA-256 per file. Extend `tests/{custom_weapons,nextclient}_test.mjs` and their Python wrappers.

## 4. Implementation Plan

1. Reuse `cryo_p90`, `vulcan_m249` and `thunder_deagle` without changing `base_weapon`, damage, knockback, ammo, cost or alt-fire. Add matching optional skin rows. Keep base `view_model` and `world_model` empty and `view_body` and `skin` zero for stock fallback. Introduce a validated optional `private_asset` reference on weapon/skin rows to the original path in the mapping below.
2. Keep `private_assets: []` by default. Supply paired local overlay examples, preserving existing array entries. For example, map `{"path":"models/v_p90.mdl","ncl_path":"models/reze/pack/v_cryo.mdl","replace":true}` in `nextclient.local.json`. Both strings are required and trimmed. Only literal false disables replacement. Use safe cstrike-relative model paths, reject traversal, control characters, manifest delimiters and conflicting destinations for one original. Deduplicate identical mappings across rows. A stock-path replacement affects every use of that path on the client. Require explicit operator opt-in, document that scope and never advertise it as per-player selection.
3. Resolve references before any eager registration or map-start precache. Route private files exclusively through NextClient's existing init/map-start loop calling `reze.server.registerNextClientAsset(path, ncl_path, replace)`. Never pass `ncl_path` to server model setters, `assets.precacheModel` or public skin/weapon precache loops. Count unique successes and log failures once per map. Apply mapping changes on the next map, including after JS/config reload. No registration on weapon switch or tick.
4. Steam and Non-Steam clients without NextClient retain stock models. Disabled or missing API, unverified capability, missing files, false returns, exceptions and absent client assets must allow play with defaults. Skip unsupported cosmetics without kick, crash or repeated retries. Registration alone cannot prove delivery. Never send private-only indices to a shared entity. Disable any replacement that fails the missing-download playtest.
5. Budget against GoldSrc's 512 model slots including map resources, sprites and existing plugins. Record deduplicated baseline and projected totals per test map before enabling public extras. Reserve 32 slots, skip optional public additions above 480 or with unknown headroom, and require zero additional public model slots for private-only files. Never test overflow by filling a live table.
6. In the guide show QC bodygroups and skin families packing compatible variants into one MDL per skeleton, stock-compatible body/skin zero, sequence and attachment parity, valid `view_body` and `skin` ranges and rollback by removing overlays and changing map. Use nonzero indices only on compatible public models. Include FastDL publication and cache invalidation steps.

## 5. Automated Verification

Mock registration and asset calls to assert exact arguments, replace defaults, deduplication, invalid paths, init/map reload counts, no private public-precache calls, 480/481 boundaries, skin equip/drop/reset and unchanged alt-fire on fallback. Add a staging FastDL check separate from the offline scenarios. Fetch `gfx/reze_ncl_precache.txt` and each case-sensitive `ncl_path` from the configured mirror, decompress if served as .bz2, require HTTP 200, manifest CRC32 and size plus pack SHA-256 parity. Fail publication on 404 or stale bytes.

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

- On 27099 compare baseline and pack model counts on Jurassic Park and a high-resource map. Join together with NextClient, stock Steam and Non-Steam. Check downloads with cold and warm caches, inspect draw/reload/fire, pickup and spectator views.
- Repeat with a missing private file and disabled integration. Require stock fallback, no invalid model warnings, kicks or crashes, and equal damage and cooldowns. Record FastDL results and rollback counts.
