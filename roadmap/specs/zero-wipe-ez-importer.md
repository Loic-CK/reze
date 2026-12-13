# Spec: Zero-Wipe Escapers-Zone & Rebuild 1.3 Profile Importer (`zero-wipe-ez-importer`)

- **Milestone:** `v3.0.0-beta.3`
- **Horizon:** `present-proof`
- **Area:** `migration`
- **Playtest Required:** No (offline CLI tool with deterministic fixture tests; optional operator test on staging)

---

## 1. Goal & Market Signal

The December 2026 report's Drunk-Gaming case study shows how destructive XP/coin wipes are: even a 9,352-member flagship dropped to single-digit averages after a wipe. Established ZE hubs (e.g., H2K's 4,776 ranked players) will not migrate off EOL Zombie Escape Rebuild v1.3 if switching to ReZE resets player progress.

`docs/MIGRATION_AMXX.md` currently notes: *"External SQL / automated nVault XP migration is not built-in."* Shipping a rock-solid, dry-run-capable CLI importer eliminates the #1 switching blocker.

## 2. Non-Goals

- Do **not** add live database drivers or blocking SQL I/O into the HLDS/QuickJS game thread (runtime external SQL sync is deferred to `v3.2.0`).
- Do **not** overwrite existing ReZE profiles silently; support explicit merge strategies (`skip`, `max`, `overwrite`) and always snapshot `profiles_backups/` first.

## 3. Affected Files & Config/Schema Impact

- `scripts/migrate_ez_profiles.py` (stdlib Python 3 only — `struct`, `sqlite3`, `json`, `csv`, `re` — zero pip dependencies; stays <600 lines):
  - Input adapters:
    1. **AMXX nVault (`.vault`) binary parser** (reads standard `NVLT` v2 header + key/value/timestamp records for `ze_coins`, `ze_levels`, `ze_xp` formats).
    2. **SQLite (`.db` / `.sqlite3`) reader** (supports Rebuild v1.3 `ze_coins_system` / `ze_levels` schemas + configurable `--table` / `--col-*` flags).
    3. **MySQL dump (`.sql`) or CSV export reader** (parses `INSERT INTO` rows or CSV columns without requiring `mysqlclient`).
  - Output writer:
    - Generates ReZE-compliant per-player profile JSON under `addons/reze/data/profiles/` matching `native/scripts/modules/profiles/schema.js` + updates `_index.json`.
    - Normalizes SteamIDs (`STEAM_0:...`, `VALVE_...`, ReUnion IDs) and computes XP/level consistency cleanly.
    - Supports `--dry-run` summary report (records parsed, skipped, merged, warnings), `--strategy {skip,max,overwrite}`, `--coins-scale <float>`, and automatic pre-write backup.
- `docs/MIGRATION_AMXX.md`: replace the "not built-in" note with step-by-step zero-wipe migration examples for nVault, SQLite, and MySQL dumps.
- `tests/test_migrate_ez_profiles.py`: synthetic binary `.vault`, SQLite `.db`, MySQL `.sql` dump, and CSV fixtures testing all merge strategies, malformed-record handling, dry-run safety, and schema parity with `modules/profiles/schema.js`.

## 4. Implementation Plan

1. Inspect `native/scripts/modules/profiles/schema.js` and `native/scripts/modules/profiles/runtime.js` to match ReZE's exact profile JSON structure, filename hashing/sanitization, and `_index.json` contract.
2. Implement `scripts/migrate_ez_profiles.py` using pure Python stdlib with modular parser functions (`parse_nvault`, `parse_sqlite`, `parse_sql_dump`, `parse_csv`).
3. Write comprehensive unit tests in `tests/test_migrate_ez_profiles.py` verifying round-trip loadability by ReZE's profile loader (including a Node/QuickJS schema contract check).
4. Update `docs/MIGRATION_AMXX.md` and `CHANGELOG.md`.

## 5. Automated Verification (`AGENTS.md §3`)

- `./scripts/gitops-check.sh --skip-build`
- `python3 -m unittest discover -s tests -p "test_*.py"`
- Run `python3 scripts/migrate_ez_profiles.py --dry-run` against test fixtures and verify 0 warnings and exact imported totals.

## 6. Human Playtest Gate

- Not required for merge (offline deterministic CLI); recommended optional check by loading an imported profile on port `27099` and running `/profile` + `/top`.
