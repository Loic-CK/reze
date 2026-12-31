# Migrating from Legacy AMXX Servers

Drop ReZE onto an existing ReHLDS + AMX Mod X server (custom AMXX, Escapers-Zone, Pterodactyl, TCAdmin, or bare Linux VPS) without rebuilding your community stack from scratch.

> [!TIP]
> **Stage safely on port `27099`:** Copy your `cstrike/` folder to a staging server with `-port 27099`, test your `.amxx` plugins and knockback first, and leave `:27015` untouched. Generate matching `plugins.ini`, `modules.ini`, and `core.json` snippets in the [Server Configurator](https://reze.lolocloud.xyz/features#config-builder).

> [!IMPORTANT]
> **Migrating off EOL Zombie Escape Rebuild v1.3 (Jan 31, 2026):** With Rebuild v1.3 officially End-of-Life, operators no longer need to settle for unmaintained `.amxx` forks or closed-source paid packs with recurring backdoor risks. ReZE is MIT-licensed, fully auditable, actively maintained, and ships the optional [`reze_ez_amxx_i386.so`](ESCAPERS_ZONE_COMPAT.md) bridge (185+ ZE 1.x & Rebuild 1.x natives)—so you can retire EOL core plugins immediately while keeping your existing extra items, maps, and third-party AMXX admin/ban plugins running in parallel.

---

## 1. Panel / SFTP Drop-In (Pterodactyl, TCAdmin & Shared Hosts)

Docker and root SSH are optional.

1. Download `reze-native-vX.Y.Z.tar.gz` from [GitHub Releases](https://github.com/Loic-CK/reze/releases) and extract it into `cstrike/`.
2. Load **ReZE first** in `addons/metamod/plugins.ini`, above ReUnion and AMX Mod X:
   ```ini
   linux addons/reze/dlls/reze_mm_i386.so
   ; linux addons/reunion/reunion_mm_i386.so        ; Dual-protocol 47/48 (if used)
   linux addons/amxmodx/dlls/amxmodx_mm_i386.so     ; VIP, bans, or Escapers-Zone addons
   ; linux addons/yapb/bin/yapb.so                  ; Optional managed YaPB bots
   ```
3. To keep **Escapers-Zone Extra Items or Gameplay `.amxx` plugins**:
   - Add `reze_ez` to `addons/amxmodx/configs/modules.ini` (`addons/amxmodx/modules/reze_ez_amxx_i386.so`).
   - Disable legacy EZ core plugins (`ze_core.amxx`, `ze_items_manager.amxx`, `ze_coins_system.amxx`, `ze_class_human.amxx`, `ze_class_zombie.amxx`, `ze_gamemodes.amxx`, `ze_weap_models_api.amxx`) so ReZE owns the core loop. See [Escapers-Zone Compatibility](ESCAPERS_ZONE_COMPAT.md).
4. Keep `reze_native_standalone "1"` (default).

> [!NOTE]
> **Keep `reze_native_standalone "1"` during normal AMXX coexistence.** Mode `1` runs the native C++20/QuickJS engine alongside AMXX (`reze_ez_amxx_i386.so` + your `.amxx` plugins); `0` is a legacy Phase A flag only.

---

## 2. ReUnion (Dual Protocol 47/48), ReVoice & Non-Steam Players

- **Load order:** `reze_mm_i386.so` → `reunion_mm_i386.so` → `revoice_mm_i386.so` (for Opus ↔ Speex voice transcoding between Steam and Non-Steam clients) → `amxmodx_mm_i386.so`. See [Production Hardening (2026)](OPERATIONS.md#5-production-hardening-2026) for bidirectional voice checks and GoldSrc DDoS guidance.
- **Profile binding:** Profiles bind by `AuthId` (SteamID or ReUnion ID). Players whose Non-Steam ID changes across reinstalls or VPNs can lock progress with `/register <user> <pass>` and `/login <user> <pass>` (**PBKDF2-HMAC-SHA-256**, 100k iterations, brute-force lockouts, multi-AuthID binding).
- **Security default:** Passwordless nickname-only fallback is **disabled** by default so players cannot spoof nicknames to steal RPG trees or Ammo Points.

### `reunion.cfg` Migration Checklist

Before opening a migrated server to Non-Steam players, copy and audit your legacy `addons/reunion/reunion.cfg`:

1. **Preserve `SteamIdHashSalt` verbatim** from the legacy server. Changing or regenerating this salt changes every Non-Steam player's generated `STEAM_0:0:` / `VALVE_` AuthID, which orphans existing profiles, bans, and `users.ini` entries.
2. **Match `cid_*` auth modes** (`cid_NoSteam47`, `cid_NoSteam48`, `cid_RevEmu`, etc.) to your legacy `reunion.cfg` so returning clients keep the same ID prefix and hash class.
3. **Verify `IDClientsLimit`** matches your expected concurrent Non-Steam player count (and LAN/CGNAT household sharing needs) so valid players are not rejected during peak hours.
4. **Understand `nextclient.json` `hwid_bans_enabled` interaction:** ReZE HWID bans target verified NextClient hardware IDs separately from ReUnion AuthIDs. Legacy Non-Steam clients without NextClient continue to be identified and banned via ReUnion SteamID (`authid`) / IP (`listip.cfg`); enabling `hwid_bans_enabled` adds hardware-level enforcement for NextClient players without replacing your existing AMXX/ReUnion ban stack.

---

## 3. Existing AMXX Plugin Coexistence

| Existing AMXX System | Status | Notes |
| --- | --- | --- |
| **Bans & Gag** (`FreshBans`, `AmxBans`, `Advanced Gag`) | Compatible | Runs unchanged in parallel AMXX. |
| **Admin list (`users.ini`)** | Shared | ReZE reads both `addons/amxmodx/configs/users.ini` and `addons/reze/configs/users.ini`. |
| **Map voting** (`Galileo`, `MapChooser Extended`) | Configurable | Set `"mapvote": { "enabled": false }` in `core.json` + `reze_reload` to disable ReZE `/rtv` & `/nominate`. The `amx_map` command itself is owned by `modules/admin.js` and is not affected by `mapvote.enabled`. |
| **VIP & chat plugins** | Compatible | Test `/shop`, `/rpg`, and `/class` if a chat plugin swallows `say`. |
| **Escapers-Zone addons** | Native bridge | ZE 1.x + Rebuild 1.x run simultaneously via `reze_ez_amxx_i386.so`. |
| **Per-map `.cfg` files** | Standard HLDS | HLDS executes `maps/<map>.cfg`; put ReZE overrides in `addons/reze/configs/maps/<map>.json` (`reze_reload`). |

---

## 4. Admin Flag Mapping (`/zeadmin` & 3D Studios)

`addons/reze/configs/core.json` defaults to:

```json
"admin": {
  "flag": "e",
  "config_flag": "h"
}
```

Flag **`l`** (`ADMIN_RCON`) acts as a super-flag across all admin menus.

> [!WARNING]
> **Audit flag `e` (`ADMIN_SLAY`) before going live.** Junior moderators often hold `e` in AMXX. To restrict `/zeadmin`, `/bossedit`, `/laseredit`, `/materiaedit`, and `/zones` to senior admins, set `"flag": "l"` (or `"d"` / `"h"`) in `addons/reze/configs/core.local.json` and run `reze_reload`.

> [!WARNING]
> **Paid VIP flag `t` (`ADMIN_LEVEL_H`) collision warning.** By default, ReZE grants flag `"t"` for free through NextClient verification (`configs/reze/nextclient.json`: `verified_free_vip_flags`), nightly Happy Hour (`configs/reze/retention.json`: `happy_hour.windows[].free_vip_flags`, 22:00-08:00 UTC), and Discord account linking (`retention.json`: `discord.link.free_vip_flags`). Safe dynamic flag filtering still blocks admin/RCON escalation, **but if you sell flag `"t"` to donors, every NextClient or night-hour player will receive your donor perks for free**. Disable or reassign those flags before go-live using upgrade-safe local overlays:
>
> `addons/reze/configs/nextclient.local.json`:
> ```json
> {
>   "verified_free_vip_flags": ""
> }
> ```
>
> `addons/reze/configs/retention.local.json`:
> ```json
> {
>   "happy_hour": {
>     "enabled": false
>   },
>   "discord": {
>     "link": {
>       "free_vip_flags": ""
>     }
>   }
> }
> ```
>
> To keep Happy Hour XP/AP boosts active without granting `"t"`, leave `happy_hour.enabled: true` and override `happy_hour.windows` with `"free_vip_flags": ""` (or another safe non-donor flag such as `"b"` or `"o"`). Run `reze_reload` to apply.

ReZE ignores passwordless name-only `users.ini` entries (`"e"` flag on a nickname) by default; authorize admins by **SteamID** (`"ce"`) or passworded `_pw`.

---

## 5. Knockback & Weapon Tuning (`core.json` + `weapons.json`)

Edit JSON and run `reze_reload` mid-round—no `.sma` recompiles:

```json
// addons/reze/configs/core.json -> "combat"."knockback" (defaults)
{
  "enabled": true,
  "base_scale": 140.0,
  "reference_damage": 25.0,
  "duck_mult": 0.75,
  "airborne_mult": 1.20,
  "falloff_min_dist": 200.0,
  "falloff_max_dist": 1400.0,
  "falloff_min_mult": 0.35,
  "z_boost": 18.0,
  "max_velocity": 900.0,
  "max_z_velocity": 420.0,
  "pain_shock": 0.85,
  "hitgroup": { "generic": 1.00, "head": 1.35, "chest": 1.00, "stomach": 1.00, "arms": 0.85, "legs": 0.75 }
}
```

Tune per-weapon knockback in `addons/reze/configs/weapons.json` (`knockback`, `bpammo`) and zombie `knockback_res` in `addons/reze/configs/classes.json` (`1.0` Classic, `1.15` Fast, `0.65` Tank, `0.80` Mother, `0.45` Nemesis).

---

## 6. Storage, External FastDL & the 512 Precache Budget

- **No SQL required:** Profiles (AP, XP, RPG nodes, Feats, PBKDF2 hashes) save as per-player JSON under `addons/reze/data/profiles/` with `_index.json` and snapshots in `profiles_backups/`. Legacy nVault, SQLite, MySQL dump, and CSV progression data can be imported offline without wiping player progress via [Section 7](#7-zero-wipe-profile-migration-nvault-sqlite-mysql-dump--csv).
- **Existing FastDL:** Keep your plain-`http://` Nginx/Apache/CDN `sv_downloadurl` for maps, models, sprites, and sounds. Run `./scripts/fastdl.sh start` (from `hlds/cstrike/` on tarball installs, or `./scripts/fastdl.sh start` from repo root) only if you want ReZE's built-in FastDL / optional `/rpg` web UI (behind an HTTPS reverse proxy).
- **Pterodactyl / single-port hosts:** Shared panels that expose only a single UDP/TCP game allocation cannot expose the sidecar's port `8080`. Keep your external `sv_downloadurl` and leave `FASTDL=0`, or request an extra port allocation for FastDL / `/rpg`.
- **512 GoldSrc precache limit:** When pairing prop-heavy `ze_*` maps with 10+ Escapers-Zone custom weapons (`cs_weap_models_api`), check `reze_precache_status` and trim unused claw models or disable unused bosses/Materia per map in `configs/reze/maps/<map>.json`. The `configs/reze/precache.json` Unprecacher (`block_models` / `block_sounds` / `block_generic` / `replace_*` lists) can also strip or swap unused precaches globally.

---

## 7. Zero-Wipe Profile Migration (nVault, SQLite, MySQL Dump & CSV)

Use [`scripts/migrate_ez_profiles.py`](../scripts/migrate_ez_profiles.py) (pure Python 3 stdlib, zero external dependencies) to convert existing Escapers-Zone / Zombie Escape Rebuild v1.3 progression into ReZE Schema v1 profiles (`addons/reze/data/profiles/*.json` + `_index.json`).

> [!TIP]
> **SFTP / tarball installs:** `migrate_ez_profiles.py` lives in the Git repo, not inside `reze-native-vX.Y.Z.tar.gz`. Fetch the single standalone file locally before running it against a downloaded `profiles/` folder:
>
> ```bash
> curl -fsSLO https://raw.githubusercontent.com/Loic-CK/reze/v3.0.0-beta.4/scripts/migrate_ez_profiles.py
> ```

Always preview with `--dry-run` first. Imported XP is automatically lifted to the cumulative XP floor for the imported level via `reconcile_xp_level()` so players never end up below the threshold of their migrated level. When writing into an existing `profiles/` directory, the importer snapshots all current JSON files into `addons/reze/data/profiles_backups/pre_migrate_<YYYYMMDD_HHMMSS>/` before touching any file.

### AMXX nVault (`.vault`)

> [!WARNING]
> **Always pass `--vault-format` explicitly for 2-field vaults.** In `--vault-format auto` mode, a 2-integer value such as `"8 500"` is guessed as `xp_level` when the filename contains `level`/`lvl`/`xp`/`exp` (otherwise `coins_xp`). If your legacy plugin writes `"level xp"` instead of `"xp level"`, `auto` will swap them and `reconcile_xp_level()` can massively inflate player XP. Pass `--vault-format level_xp` or `--vault-format xp_level` explicitly after inspecting a sample entry, and watch stderr for `[WARN]` lines whenever `auto` guesses a 2-field order or XP is lifted dramatically.

```bash
# Preview combined Escape_Coins + ze_levels vaults without writing
python3 scripts/migrate_ez_profiles.py \
  -i hlds/cstrike/addons/amxmodx/data/vault/Escape_Coins.vault \
  -i hlds/cstrike/addons/amxmodx/data/vault/ze_levels.vault \
  --vault-format xp_level \
  -o hlds/cstrike/addons/reze/data/profiles \
  --core-config hlds/cstrike/addons/reze/configs/core.json \
  --dry-run

# Apply while keeping whichever credits/XP/level is higher (--strategy max)
python3 scripts/migrate_ez_profiles.py \
  -i hlds/cstrike/addons/amxmodx/data/vault/Escape_Coins.vault \
  -i hlds/cstrike/addons/amxmodx/data/vault/ze_levels.vault \
  --vault-format xp_level \
  -o hlds/cstrike/addons/reze/data/profiles \
  --core-config hlds/cstrike/addons/reze/configs/core.json \
  --strategy max
```

### SQLite (`.db` / `.sqlite3`)

```bash
# Auto-detects Rebuild v1.3 tables (ze_coins_system, ze_levels, zombie_escape, etc.)
python3 scripts/migrate_ez_profiles.py \
  -i path/to/zombie_escape.db \
  -o hlds/cstrike/addons/reze/data/profiles \
  --strategy skip --dry-run

# Custom table and column names
python3 scripts/migrate_ez_profiles.py \
  -i path/to/custom.sqlite3 \
  --table player_stats --col-auth sid --col-name nick --col-coins escape_coins --col-xp exp \
  -o hlds/cstrike/addons/reze/data/profiles
```

### MySQL Dump (`.sql`) & CSV (`.csv`)

```bash
# Export from MySQL with mysqldump, then import offline (no mysqlclient required)
mysqldump -u root -p --no-create-info --complete-insert zombie_escape > ez_dump.sql
python3 scripts/migrate_ez_profiles.py \
  -i ez_dump.sql \
  --coins-scale 0.5 \
  --strategy max \
  -o hlds/cstrike/addons/reze/data/profiles

# Comma-, semicolon-, or tab-delimited CSV export
python3 scripts/migrate_ez_profiles.py \
  -i players_export.csv \
  -o hlds/cstrike/addons/reze/data/profiles \
  --strategy skip
```

### Merge Strategies & Options

- `--strategy skip` *(default)*: create new profiles only; leave any existing ReZE profile untouched.
- `--strategy max`: preserve existing accounts, RPG trees, Feats, and extensions while taking `max(existing, imported)` for credits, XP, level, and career counters.
- `--strategy overwrite`: replace economy/career fields from the import while keeping existing account credentials and linked `authIds` intact.
- `--vault-format <fmt>`: explicit nVault payload layout (`auto`, `coins`, `xp`, `level`, `xp_level`, `level_xp`, `coins_xp`, `coins_xp_level`, `json`, `kv`). Always specify `xp_level` vs `level_xp` for 2-field vaults to avoid silent field swaps.
- `--coins-scale <float>`: rescale inflated legacy coin economies (e.g. `0.5` or `0.1`) clamped to `max_credits`.
- `--json-report`: emit machine-readable counts (`parsed`, `created`, `merged`, `skipped`, `total_credits`, `total_xp`, `max_level`, `warnings`).
