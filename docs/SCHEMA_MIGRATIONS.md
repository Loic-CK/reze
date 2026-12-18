# Schema & Migration Policy (`Schema/MigrationOps`)

This document is the canonical inventory of versioned JSON schemas in ReZE and the rules for evolving, migrating, deprecating, and rolling them back safely.

## 1. Versioned Schema Inventory

Note the existing key-name convention: JS/player-facing JSON uses camelCase (`schemaVersion`), while Python/roadmap JSON uses snake_case (`schema_version`). Preserve the existing key per format.

| Domain | File / Storage | Key & Current Version | Canonical Owner / Reader | Notes |
| --- | --- | --- | --- | --- |
| Player profiles | `addons/reze/data/profiles/<id>.json` + `_index.json` | `schemaVersion: 1` | `native/scripts/modules/profiles/schema.js` (`makeDefaultProfile`, `normalizeProfile`), `scripts/migrate_ez_profiles.py` | Extensions live under `profile.extensions[namespace]` (`native/scripts/modules/profiles/extensions.js`), preserving unregistered keys on load/save. |
| Map profiles | `reze.storage` namespace `"maps"` | `schemaVersion: 1` | `native/scripts/modules/mapprofile.js` (`SCHEMA_VERSION = 1`, `STORAGE_NAMESPACE = "maps"`) | Zero-config BSP v30 analysis cache; stale/mismatched `schemaVersion` is ignored and rebuilt. |
| Discord bot state | `addons/reze/data/discord_bot/state.json` | `schema_version: 1` | `scripts/discord_bot/state.py` (`_empty_state`, `_normalize_state`) | Stores guild/channel/role bindings, panels, subscriptions, reports, and offender history. |
| Roadmap metadata | `roadmap/roadmap.json` | `schema_version: 1` | `roadmap/roadmap.schema.json`, `scripts/generate_roadmap.py` | Enforced strictly as `const: 1` in Draft-07 schema. |
| Runtime configs | `configs/reze/*.json`, `addons/reze/scripts/custom/plugins.json` | Draft-07 schemas (unversioned objects) | `native/scripts/core/config_validation.js` → `scripts/generate_config_schemas.py` → `configs/schemas/*.schema.json` | Validated by `scripts/reze_mod.py` and checked in `scripts/gitops-check.sh`. |

## 2. Config JSON Schema Generation

`configs/schemas/*.schema.json` are generated deterministically from `native/scripts/core/config_validation.js` (plus the built-in custom plugins manifest schema):

```bash
# Regenerate after changing config_validation.js rules
python3 -B scripts/generate_config_schemas.py

# Verify parity (also executed by ./scripts/gitops-check.sh)
python3 -B scripts/generate_config_schemas.py --check
```

Generated files cover: `core`, `map` (all-optional overlay), `plugins`, `classes`, `weapons`, `items`, `rpg`, `bots`, `precache`, `stripper`, `retention`, and `nextclient`.

Per [../AGENTS.md](../AGENTS.md):
- Every key in `configs/reze/*.json` must have an active reader or an explicit `_doc_*` / `_legacy` annotation.
- Never hand-edit generated files in `configs/schemas/`; edit `native/scripts/core/config_validation.js` and regenerate.

## 3. Backward-Compatibility & Deprecation Rules

1. **Additive changes (same version):** New optional fields with safe defaults do not require bumping `schemaVersion` / `schema_version`, provided existing readers fill defaults (`deepMerge`, `_normalize_state`, `applyExtensionDefaults`) and ignore unknown keys (`extensions/` keeps unregistered namespaces intact).
2. **Breaking changes (bump version):** Renaming/removing required keys, changing field semantics/types, or changing ID formats requires incrementing the version integer (`N` → `N+1`) and providing an explicit `vN -> vN+1` upgrade path (preserving downgrade/rollback safety via backups).
3. **Deprecation window:** Keep legacy config keys readable with a `_legacy` annotation (or migration shim) for at least one beta/RC cycle before removal, document the replacement in [../CHANGELOG.md](../CHANGELOG.md) under `## [Unreleased]`, and update [MODDING_GUIDE.md](MODDING_GUIDE.md) or [MIGRATION_AMXX.md](MIGRATION_AMXX.md) when operator-facing.
4. **Prototype-pollution hygiene:** Profile merges must keep rejecting unsafe keys (`__proto__`, `constructor`, `prototype`), as enforced in `profiles/schema.js` and `profiles/extensions.js`.

## 4. Pre-Migration Backup & Dry-Run Requirement

Before applying **any** schema or data migration on a live server:

1. Take and verify a full persistent-state backup (see [runbooks/logrotate-and-backup.md](runbooks/logrotate-and-backup.md)):
   ```bash
   ./scripts/backup.sh backup --source /path/to/reze/hlds/cstrike --out /var/backups/reze --keep 14
   ./scripts/backup.sh verify /var/backups/reze/<archive.tar.gz>
   ```
2. For legacy AMXX / Escapers-Zone profile imports (`scripts/migrate_ez_profiles.py`), **always** run `--dry-run` first (details in [MIGRATION_AMXX.md](MIGRATION_AMXX.md)):
   ```bash
   python3 scripts/migrate_ez_profiles.py --input <source> --output hlds/cstrike/addons/reze/data/profiles --dry-run
   ```
   When applying changes to an existing `profiles/` directory, the importer automatically snapshots all existing JSON files to `addons/reze/data/profiles_backups/pre_migrate_<YYYYMMDD_HHMMSS>/` before writing atomically.

## 5. Rollback Procedure

1. Stop the affected writer before restoring files (HLDS for profiles/configs; `scripts/discord-bot.sh stop` for bot state).
2. Restore data from the most appropriate snapshot:
   - **Profile import rollback:** Copy JSON files (including `_index.json`) back from `addons/reze/data/profiles_backups/pre_migrate_<YYYYMMDD_HHMMSS>/` into `addons/reze/data/profiles/`.
   - **Full state/config rollback:** Run `./scripts/backup.sh restore <archive.tar.gz> --dest <cstrike_dir> --yes` after confirming `verify` passes.
   - **Binary/image rollback:** Pin the previous release tag/tarball per [OPERATIONS.md](OPERATIONS.md#binary--release-rollback).
3. Restart the service, verify on isolated port `27099` if reproducing a migration issue, and confirm profile/state JSON parses cleanly.
