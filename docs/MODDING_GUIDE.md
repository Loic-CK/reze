# ReZE Modding & Config Guide

Configure ReZE through cascading JSON files (`configs/reze/*.json`, validated by Draft-07 schemas in `configs/schemas/*.schema.json`) and upgrade-safe ES2023 plugins in `native/scripts/custom/` using `"reze/sdk"`.

For copy-paste plugin recipes, see [MODDING_COOKBOOK.md](MODDING_COOKBOOK.md). For agent rules in `custom/`, see [`native/scripts/custom/AGENTS.md`](../native/scripts/custom/AGENTS.md). For interactive config generation, visit [reze.lolocloud.xyz/features#config-builder](https://reze.lolocloud.xyz/features#config-builder).

---

## 1. Workflow

```bash
./scripts/reze-mod.sh new my_plugin --template basic   # scaffold plugin + config + offline test
./scripts/reze-mod.sh check && ./scripts/reze-mod.sh test   # static checks + <100ms offline tests
./scripts/deploy.sh --clean                                 # deploy JS/JSON safely to hlds/
```

Live RCON reloads (zero server restart):
- `reze_reload` — re-merge all JSON config layers
- `reze_js_reload` — atomically hot-swap JS modules (rolls back on error)
- `reze_plugins` / `reze_precache_status` — inspect `custom/` plugin status and GoldSrc precache state

`./scripts/deploy.sh --clean` preserves `addons/reze/configs/users.ini` (`configs/users.ini.example`), `*.local.json` overlays, and `custom/` scripts/configs.

---

## 2. JSON Configuration (`configs/reze/`)

### Cascade order (later layers deep-merge over earlier ones)

Objects merge key-by-key; arrays and primitives replace. Prototype-pollution keys (`__proto__`, `constructor`, `prototype`) are stripped.

1. `core.json` — global defaults (`round`, `combat`, `director`, `economy`, `shop`, `hud`, `admin`, `i18n`, `ez_compat`, `stage_hud`, `los`, `map_profiler`)
2. Domain files — `classes.json`, `weapons.json`, `items.json`, `rpg.json`, `bots.json`, `precache.json`, `stripper.json`, `retention.json`, `nextclient.json`
3. `<domain>.local.json` — server-local overlays (survives `--clean`)
4. `custom/<name>.json` → `custom/<name>.local.json` — plugin configs mounted at `custom.<name>.*`
5. `maps/prefixes/<prefix>.json` → `maps/prefixes/<prefix>_.json` — prefix overrides (e.g. `ze_.json`)
6. `maps/<mapname>.json` — per-map overrides
7. `maps/<mapname>.local.json` — highest-precedence server-local map overrides

When AMX Mod X is present, `addons/amxmodx/configs/reze/` is searched beneath `addons/reze/configs/`.

> [!WARNING]
> **Partial RPG node & feat overrides (`rpg.local.json`):** Because JSON `deepMerge` replaces arrays wholesale, putting `trees.human`, `trees.zombie`, or `feats` in `rpg.local.json` replaces the **entire array** (a single-node `trees.human` overlay wipes the other 51 nodes). To tweak individual perks or feats safely across upgrades, use `node_overrides` and `feat_overrides` keyed by ID instead:
> ```json
> {
>   "node_overrides": {
>     "h_ks_glass_cannon": { "cost": 6, "stats": { "dmg_mult": 0.35 } }
>   },
>   "feat_overrides": {
>     "feat_escape_10": { "target": 15, "bonusSp": 3 }
>   }
> }
> ```
> `node_overrides` shallow-merges fields onto the matching human or zombie node and deep-merges `stats`; unknown override IDs log a `[ReZE RPG] WARNING:` message and are ignored.

| File | Contents |
| --- | --- |
| `core.json` | Round timers, combat/knockback, director, economy, shop, HUD, admin, `i18n`, `ez_compat`, `stage_hud`, `los`, `map_profiler` |
| `lang/*.json` | Built-in player-facing locale dictionaries (`en`, `es`, `pt`, `tr`, `ro`, `fr`) plus `<lang>.local.json` overrides for `/lang` |
| `classes.json` | Zombie classes under `"zombies"` (`"humans": []`; humans have no class menu) |
| `weapons.json` | Human `/guns` loadout menu and per-weapon knockback powers |
| `items.json` | Shop extra-item / active-skill cost, cooldown, and limit overrides |
| `rpg.json` | 104-node RPG Skill Tree settings (`web.base_url` for NAT/WAN FastDL proxy; use `node_overrides` / `feat_overrides` in `rpg.local.json`) |
| `bots.json` | YaPB bot backend, `target_total` quota, and bot behavior tuning |
| `precache.json` | Unprecacher: `block_*` / `replace_*` lists to strip or swap map models, sounds, and generic precaches |
| `stripper.json` | Per-map BSP entity stripper rules (`filter`, `modify`, `add`) applied at `Mod_LoadBrushModel` |
| `retention.json` | Daily/weekly quests and happy-hour retention rewards |
| `nextclient.json` | Next-client gating: welcome message, XP bonus multiplier, cvar sandbox, and boss HUD sprite |

### Onboarding a `ze_*` map

Every map is auto-profiled from its BSP v30 entity graph at `map_start` (~0.25 ms, stored in `reze.state` `"mapprofile"` and `reze.storage` `"maps"`). Hand-written `maps/<mapname>.json` rules always override profile-derived rules (the BSP profile never assigns `stage` numbers). Disable globally via `"map_profiler": { "enabled": false }` in `core.json`.

In-game 3D studios (`/bossedit`, `/laseredit`, `/materiaedit`, `/zones`) write directly to per-map JSON files (`addons/reze/configs/maps/<mapname>.json` or `.local.json`), which hot-reload via `reze_reload` and are read by ES2023 scripts (reloaded via `reze_js_reload`).

1. Inspect live entities and auto profile: `reze_entdump func_button` (or `trigger_once` / `func_breakable` / `game_text`) and `reze_map_profile [rebuild|json]`.
2. Create `configs/reze/maps/<mapname>.json`:
   ```json
   {
     "combat": { "knockback": { "base_scale": 150.0 } },
     "director": {
       "triggers": {
         "rules": [
           { "targetname": "gate_btn_1", "label": "GATE OPENING — DEFEND!", "defend_seconds": 20.0, "stage": 1, "stage_name": "Outer Courtyard", "reward": 5 },
           { "targetname": "chopper_trigger", "label": "CHOPPER ESCAPE!", "escape": true, "once_per_round": true }
         ]
       },
       "bosses": [
         { "targetname": "boss_tyrant", "name": "Tyrant", "base_hp": 8000.0, "hp_per_human": 650.0 }
       ],
       "escape_zones": [
         { "label": "HELIPAD EXTRACTION", "mins": [-420.0, 1480.0, 440.0], "maxs": [-100.0, 1800.0, 620.0] }
       ]
     }
   }
   ```
3. Run `reze_reload` and verify with `reze_status`.

---

## 3. Classes (`classes.json`)

Add zombie classes under `"zombies"` (missing custom models fall back to stock CS models):

```json
{
  "zombies": [
    {
      "key": "zm_sprinter",
      "name": "Sprinter",
      "desc": "Fast but fragile",
      "team": "zombie",
      "role": "zombie",
      "health": 6000.0,
      "armor": 0.0,
      "speed": 320.0,
      "gravity": 0.85,
      "knockback_res": 1.2,
      "damage_mult": 0.9,
      "model": "reze_zm_sprinter",
      "claw_vmodel": "models/reze/v_claw_sprinter.mdl",
      "claw_pmodel": "",
      "flags": ""
    }
  ]
}
```

---

## 4. Custom QuickJS Plugins (`"reze/sdk"`)

Place plugins in `native/scripts/custom/` (auto-discovered; configure load order/disables in optional `custom/plugins.json`). Types live in [`native/scripts/types/reze-sdk.d.ts`](../native/scripts/types/reze-sdk.d.ts) and [`native/scripts/types/reze.d.ts`](../native/scripts/types/reze.d.ts), with low-level bindings documented in [REZE_API.md](REZE_API.md).

- **Runtime constraints:** ES2023 + `"reze/sdk"` + `"reze"` only (no `node:*`, npm, `fetch()`, or bare `setTimeout`/`setInterval`). Use `ctx.setTimeout`/`ctx.setInterval`, `ctx.config`, `ctx.state`, `ctx.storage`, `ctx.playerState`, `assets.declare(...)`, and `ctx.registerCleanup(...)`. Keep hot handlers under the **25 ms** callback / **80 ms** dispatch watchdog.
- **SDK namespaces:** `definePlugin`, `config`, `commands`, `assets`, `core`, `combat`, `director`, `economy`, `shop`, `classes`, `profiles`, `hud`, `admin`, `i18n`, `bosses`, `materia`, `customWeapons`, `stripper`, `retention`, `discord`, `nextclient`, `utils`, and raw `reze`.
- **Core contributors:** Built-in addons in `native/scripts/addons/` register in `native/scripts/main.js`. After modifying core API/schema surfaces, run `python3 scripts/generate_reze_api.py --check && python3 scripts/generate_config_schemas.py --check`.

See [MODDING_COOKBOOK.md](MODDING_COOKBOOK.md) for 10 complete examples (shop skills, commands, zombie classes, boss abilities, Materia, HUD/menu hooks, profiles, round modes, reload state, and offline Node tests).

---

## Command Reference

Searchable online at [reze.lolocloud.xyz/features#commands](https://reze.lolocloud.xyz/features#commands).

### Player chat commands (`say` / `say_team`, `/` or `!` prefix)

| Command | Action |
| --- | --- |
| `M`, `/ze`, `/menu`, `/main` | Main menu (`reze_menu`) |
| `/shop`, `/zshop`, `/items`, `/skills`, `/skill <key>`, `/buy <key>` | Extra items & active skills |
| `/class`, `/zclass` | Zombie class menu |
| `/guns`, `/weapons` | Human weapon loadout menu |
| `/credits`, `/money`, `/bal`, `/ap`, `/ammo`, `/xp`, `/level`, `/lvl` | Economy & XP info |
| `/hud`, `/hudmenu`, `/hudmode`, `/prefs`, `/speed`, `/speedometer` | HUD presets & speedometer |
| `/lang [code]` | Select per-player UI/chat/HUD language (`en`, `es`, `pt`, `tr`, `ro`, `fr`) |
| `/register`, `/login`, `/changepass`, `/profile`, `/top` | Accounts & leaderboard |
| `/rpg`, `/rpgmenu`, `/tree`, `/feats`, `/bonuses`, `/stats` | 104-node RPG Skill Tree |
| `/rtv`, `/nominate <map>`, `/nom`, `/mapvote`, `/nextmap`, `/timeleft`, `/currentmap` | Map voting & nominations |
| `/vl`, `/voteleader`, `/leader`, `/lmenu`, `/mark` | Vote-Leader & world markers |
| `/ping`, `/radar` | Minimap ping / radar |
| `/skins`, `/quests`, `/daily`, `/challenges`, `/vipstatus` | Weapon skins, daily/weekly quests, and happy-hour VIP status |
| `/hide [mode]`, `/unstuck`, `/stuck`, `/spec`, `/join`, `/play`, `/help`, `/commands` | Player QoL |
| `/bossedit`, `/laseredit`, `/materiaedit`, `/zones`, `/boss`, `/lasers`, `/materia`, `/cast`, `/use`, `/dropmateria`, `/entwatch`, `/ew`, `/escalation`, `/campaign`, `/zeadmin` | Materia controls & admin 3D studios |

### Server console / RCON commands

| Command | Action |
| --- | --- |
| `reze_reload` / `reze_js_reload` (`reze_scripts_reload`) | Live-reload JSON configs / atomic JS hot-swap |
| `reze_status` / `reze_native_status` / `reze_js_lifecycle` | Engine, native, and JS module diagnostics |
| `reze_plugins` / `reze_precache_status` | Custom plugin status and precache diagnostics |
| `reze_js_perf_dump` / `reze_js_perf_reset` / `reze_perf` | Micro-profiler snapshots & reset |
| `reze_bsp_dump` / `reze_map_profile [rebuild\|json]` / `reze_entdump [class]` | BSP graph, map profile, and live entities |
| `reze_mode [key\|clear]`, `reze_infect`, `reze_human`, `reze_respawn`, `reze_endround`, `reze_restart` / `reze_rr`, `reze_map` / `amx_map` | Round & player control |
| `reze_givexp`, `reze_giveap` / `reze_givecredits`, `reze_givesp`, `reze_setlevel` | Economy admin |
| `reze_slay`, `reze_noclip`, `reze_god`, `reze_tp`, `reze_semiclip`, `reze_admin` | Admin utilities |
| `reze_boss_*`, `reze_laser_*`, `reze_materia_*`, `reze_zone_export` | Boss, laser, Materia, and zone editors |
| `reze_escalation`, `reze_setleader`, `reze_rpg` / `reze_tree`, `reze_rpg_respec`, `reze_rpg_unlockfeat`, `reze_radar_status`, `reze_maps`, `reze_profile_backup/resetpass/merge/inspect` | Addon management |
| `reze_bot_quota`, `reze_bot_status`, `reze_bot_diagnostic` | YaPB bot quota, status, and diagnostics |
| `reze_stripper_status` / `reze_stripper_inspect` / `reze_stripper_export` | BSP entity stripper status, inspection, and rule export |
| `reze_nextclient_status`, `reze_happyhour_status`, `reze_discord_test` | Next-client gating, happy hour, and Discord bridge diagnostics |
