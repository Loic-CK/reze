# ReZE — Server Owner & Modding Guide

Welcome to **ReZE**, a Zombie Escape engine for CS 1.6 built natively on **ReHLDS + ReGameDLL_CS + Metamod-R**. The whole game runs from one Metamod plugin (`reze_mm_i386.so`) that embeds a **QuickJS-ng ES2023** script engine — there is no legacy core-plugin stack to install or juggle. AMX Mod X can still be loaded in parallel for your own third-party `.amxx` plugins, including **drop-in bidirectional compatibility for Escapers-Zone Zombie Escape 1.x & Rebuild 1.x Extra Items and Extra Gameplay plugins** via `reze_ez_amxx_i386.so` (see [ESCAPERS_ZONE_COMPAT.md](ESCAPERS_ZONE_COMPAT.md)).

Modding ReZE means editing **JSON configs** (`configs/reze/*.json`, backed by Draft-07 JSON Schemas under `configs/schemas/*.schema.json`) and, for gameplay code, writing **upgrade-safe ES2023 plugins** under `native/scripts/custom/` using the curated **`"reze/sdk"`** facade (`native/scripts/types/reze-sdk.d.ts` + `native/scripts/types/reze.d.ts`). For copy-pasteable recipes and AI agent conventions, see [MODDING_COOKBOOK.md](MODDING_COOKBOOK.md) and [`native/scripts/custom/AGENTS.md`](../native/scripts/custom/AGENTS.md).

---

## 1. Quickstart (Deploy, Scaffold, Validate)

Everything is deployed declaratively into the live server with `scripts/deploy.sh` (never edit `hlds/` directly):

```bash
# Scaffold an upgrade-safe custom plugin, starter config, and offline test
./scripts/reze-mod.sh new my_plugin --template basic

# Static checks (syntax, QuickJS traps, ES module graph, JSON schemas) + <100ms offline tests
./scripts/reze-mod.sh check && ./scripts/reze-mod.sh test

# Build the native plugin and reconcile hlds/cstrike/addons/reze/ (after C++ or VERSION changes)
./scripts/deploy.sh --build-native --clean

# After JS/JSON-only edits (hot-reloadable on a live server, or use `./scripts/reze-mod.sh watch --deploy`)
./scripts/deploy.sh --clean

# Hygiene gate (also runs as the git pre-commit hook)
./scripts/gitops-check.sh
```

On a live server, apply changes **without restarting**:

```text
reze_reload          # re-merge all JSON config layers (fires config-reloaded listeners)
reze_js_reload       # atomically hot-swap the JS module graph (rollback on any error)
reze_plugins         # inspect custom plugin discovery, dependencies, and status
reze_precache_status # inspect GoldSrc precache window and blocked late calls
```

Server-local files that must survive `./scripts/deploy.sh --clean`:
`addons/reze/configs/users.ini` (zero-AMXX admins — see `configs/users.ini.example`),
per-server `*.local.json` overlays (`addons/reze/configs/*.local.json` and `maps/*.local.json`),
and owner `custom/` trees (`addons/reze/scripts/custom/` and `addons/reze/configs/custom/`)
are all protected from `--clean` deletion.

---

## 2. JSON Configuration (`configs/reze/`)

### 2.1 Cascade & merge semantics

`core/config.js` merges JSON layers at map start and on every `reze_reload`. Later layers
**deep-merge over** earlier ones (objects merge key-by-key; arrays and primitives replace).
Prototype-pollution keys (`__proto__`, `constructor`, `prototype`) are stripped during merge.

1. `core.json` — global defaults (`round`, `combat`, `director`, `economy`, `shop`, `hud`, `admin`, `stage_hud`, `los`, …)
2. Domain files — `classes.json`, `weapons.json`, `items.json`, `rpg.json`, `bots.json`, `map.json`
3. `<domain>.local.json` — server-local root/domain overlays (e.g. `core.local.json`, `rpg.local.json`; protected from `deploy.sh --clean`)
4. `custom/<name>.json` followed by `custom/<name>.local.json` — custom plugin configs mounted under `custom.<name>.*` (also protected from `deploy.sh --clean`)
5. `maps/prefixes/<prefix>.json` **and** `maps/prefixes/<prefix>_.json` — prefix overrides (e.g. `ze_.json` for all `ze_*` maps; the prefix is the map name up to the first `_`)
6. `maps/<mapname>.json` — per-map overrides (e.g. `as_oilrig.json`)
7. `maps/<mapname>.local.json` — **server-local overrides that win over everything** (protected from `deploy.sh --clean`; use for your server's private tweaks)

Configs are searched under `addons/reze/configs/` (and `addons/amxmodx/configs/reze/` first
when AMX Mod X is present, so old AMXX-deployed configs still layer underneath).

Read config values from JS with dot paths, and refresh caches on reload:

```js
import * as cfg from "../core/config.js";

cfg.get("round.countdown_seconds", 15.0);   // number
cfg.get("combat.knockback.base_scale", 150); // any JSON value
cfg.getRevision();                           // bumped on every reze_reload
cfg.onReload((revision) => { /* re-cache primitives here */ });
```

### 2.2 Domains

| File | Contents |
|---|---|
| `core.json` | Engine core: round timers (`round.countdown_seconds`, `round.freeze_until_seconds`), combat/knockback, director, economy, shop, hud, admin, `ez_compat`, `stage_hud`, `los`, map profiler |
| `classes.json` | Zombie class definitions (`"zombies": [...]`; `"humans": []` — humans have no class menu) |
| `weapons.json` | Human loadout menu (`/guns`) and per-weapon knockback powers |
| `items.json` | Shop extra-item / active-skill overrides (cost, cooldown, limits) by item key |
| `rpg.json` | Skill-tree (`/rpg`) settings incl. `web.base_url` for NAT/WAN deployments |

### 2.3 Onboarding a new `ze_*` map

Even with **zero** map config, the native engine profiles every map automatically. At
`map_start` (and after every `reze_js_reload`), `modules/mapprofile.js` analyzes the BSP v30
entity graph (`reze.bsp.getMapData()`, parsed in C++ in ~0.25 ms) into a **`MapProfile`**
(cached in `reze.state` under `"mapprofile"`, persisted to `reze.storage` namespace `"maps"`):

- **Stages/objectives** from the BSP objective graph — `label`, `position`, `defendSeconds`, `isEscape`, brush bounds. Profile-derived rules always carry `stage: 0`; real stage flow comes from your map JSON.
- **Breakable boss candidates**, **teleport pairs**, **spawn inventory**, **escape zones**, and a **balance block** (`winCondition`, `totalDefendSeconds`, `difficultyScore`, …).

**Precedence rule**: hand-written `maps/<map>.json` rules **always override** profile-derived
rules — the profile only fills gaps.

To add custom trigger callouts, boss HP scaling, or escape zones:

1. Inspect map entities live: `reze_entdump func_button` / `reze_entdump trigger_once` / `reze_entdump func_breakable` / `reze_entdump game_text` — copy the exact `targetname` and origins.
2. Inspect (or rebuild) the auto profile: `reze_map_profile [rebuild|json]`.
3. Create `configs/reze/maps/<mapname>.json`:

```json
{
  "combat": { "knockback": { "base_scale": 150.0 } },
  "director": {
    "triggers": {
      "rules": [
        {
          "targetname": "gate_btn_1",
          "label": "GATE OPENING — DEFEND!",
          "defend_seconds": 20.0,
          "stage": 1,
          "stage_name": "Outer Courtyard",
          "reward": 5
        },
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

4. Apply live: `reze_reload` (plus `reze_status` to verify).

Disable the profiler per server with `"map_profiler": { "enabled": false }` in `core.json`.

---

## 3. Classes (`classes.json`)

Only **zombie classes** are customizable — `classes.json` ships `"humans": []` (humans get the
standard human loadout, no class menu). Add or edit entries under `"zombies"`:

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

Custom models fall back to stock CS models when the files are missing, so servers without
custom assets never crash. Players pick classes with `/zclass`; admins can force-apply via
`reze_infect` / `reze_human`.

---

## 4. Writing Custom QuickJS ES2023 Plugins

Gameplay code lives in ES2023 modules under `native/scripts/` (hot-reloadable — **no C++
rebuild** needed). Server owners and third-party modders should place plugins in the
upgrade-safe **`native/scripts/custom/`** directory and import from **`"reze/sdk"`**
(typed in `native/scripts/types/reze-sdk.d.ts`, wired via root `jsconfig.json`).

For raw low-level engine bindings, see the [generated modder API reference](REZE_API.md),
[`reze-api.json`](reze-api.json), and **`native/scripts/types/reze.d.ts`**. For full
recipes, see [MODDING_COOKBOOK.md](MODDING_COOKBOOK.md).

Rules of the embedded runtime:

- ES2023 built-ins + `"reze/sdk"` + `"reze"` + relative `./`/`../` module imports only. **No
  `node:*` imports, no npm packages, no `fs`/`path`/`net`, no bare global `setTimeout`/`setInterval`.**
  Use `ctx.setTimeout` / `ctx.setInterval`, `reze.server.readFile` / `writeFile` / `fileExists`
  (restricted to `addons/reze/data/`), and `ctx.storage` (`reze.storage`) for persistence.
- The **watchdog** interrupts any single JS callback after **25 ms** and any single event
  dispatch after **80 ms** aggregate — never run heavy loops or disk I/O inside hot events
  like `player_take_damage`; cache config in `ctx.config.onReload(...)` and flush on round end.
- Module-level `let` state resets on `reze_js_reload`. Persist across reloads with
  `ctx.state.set/get(...)` or implement `snapshot(ctx)` / `restore(ctx)`.
- Declare custom models, sounds, and generic files with `assets.declare(...)` so GoldSrc-safe
  fallbacks and late-precache guards prevent server crashes during `reze_js_reload`.
- A JS exception can never crash HLDS: every C++ → JS entry and every custom plugin `setup(ctx)`
  is isolated and logs `[ReZE-JS ERROR]` / `[ReZE Plugins]`.

### 4.1 Upgrade-safe custom plugin example (`custom/`)

Scaffold a new plugin with `./scripts/reze-mod.sh new adrenaline_boost --template shop-item`,
or create `native/scripts/custom/adrenaline_boost.js` directly (auto-discovered, no edits to
`main.js` needed; configure ordering/disable lists in optional `custom/plugins.json`):

```js
// native/scripts/custom/adrenaline_boost.js
import { definePlugin, config, shop, classes } from "reze/sdk";

export default definePlugin({
  id: "adrenaline_boost",
  version: "1.0.0",
  description: "Temporary zombie spawn buff & human adrenaline shop skill",
  configSchema: {
    type: "object",
    properties: {
      enabled: config.rules.boolean(),
      speedBoost: config.rules.positiveNumber(),
    },
  },
  setup(ctx) {
    let speedBoost = ctx.config.getFloat("speedBoost", 1.25);
    ctx.config.onReload(() => {
      speedBoost = ctx.config.getFloat("speedBoost", 1.25);
    });

    // React to engine events via ctx.on so reloads auto-unsubscribe
    ctx.on("player_spawn", (p) => {
      if (!p || !ctx.config.getBool("enabled", true)) return;
      classes.addModifier(p.id, classes.Stat.SPEED, "my_addon_spawn", classes.ModOp.MUL, speedBoost, 6.0);
    });

    // Unified command (works from /mycmd, console, and RCON)
    ctx.registerCommand({
      id: "adrenaline_boost.cmd",
      chat: "mycmd",
      console: "reze_mycmd",
      server: true,
      description: "Inspect custom speed boost multiplier",
      handler(cmd) {
        cmd.reply(`[adrenaline_boost] speedBoost=${speedBoost}`);
      },
    });

    // Register a shop active skill (bought via /shop, /skills, or /skill adrenaline)
    shop.registerSkill({
      key: "adrenaline",
      name: "Adrenaline Shot",
      desc: "+35% speed for 5s",
      cost: 15,
      team: "human",
      cooldown: 30.0,
      limitPerRound: 2,
      onBuy: (pid) => {
        classes.addModifier(pid, classes.Stat.SPEED, "adrenaline", classes.ModOp.MUL, 1.35, 5.0);
      },
    });
  },
});
```

Validate, test offline without starting HLDS, and deploy:

```bash
./scripts/reze-mod.sh check          # syntax, QuickJS traps, ES module graph, JSON schemas
./scripts/reze-mod.sh test           # runs tests/custom/*.test.mjs (<100 ms)
./scripts/deploy.sh --clean          # sync JS & configs to hlds/ (protects custom/ & *.local.json)
# in server console: reze_plugins, reze_reload, reze_js_reload
```

> Note for core engine contributors: built-in modules under `native/scripts/addons/` still register in `native/scripts/main.js` (`lifecycleModules`) and can be inspected with `reze_js_lifecycle`. Regenerate API/schema artifacts when modifying core surfaces:
> `python3 scripts/generate_reze_api.py --check && python3 scripts/generate_config_schemas.py --check`.

### 4.2 Curated SDK surfaces (`"reze/sdk"` & `reze-sdk.d.ts`)

- **`definePlugin` & scoped `ctx`**: `ctx.on`, `ctx.onCore`, `ctx.setTimeout`/`setInterval`, `ctx.registerCommand`, `ctx.config`, `ctx.state`, `ctx.storage`, `ctx.playerState`, `ctx.registerCleanup`.
- **`commands` & `assets`**: unified `/cmd` + console + server commands with cooldowns/permissions; GoldSrc-safe `assets.declare({ models, sounds, generic })` and `assets.stats()`.
- **Gameplay modules**: `core` (`infect`, `humanize`, `endRound`, `registerMode`), `combat` (`registerGrenade`, `applyKnockback`), `director` (defend timers, bosses, escape zones), `economy`, `shop` (`registerItem`/`registerSkill`, menu hooks), `classes` (`registerClass`, `addModifier`), `profiles` (`registerExtension`), `hud` (`showBanner`, status providers), `admin`, `bosses` (`registerBossPreset`/`registerBossAbility`), `materia` (`registerMateriaType`).
- **Low-level native bridge (`reze`)**: `reze.on(...)`, `reze.players`, `reze.entities`, `reze.bsp.getMapData()`, `reze.server`, `reze.hud`, `reze.fx`, `reze.vec`.

---

## 5. Command Reference

### 5.1 Player chat commands (`say` / `say_team`, `/` or `!` prefix)

| Command | Action |
|---|---|
| `M` menu, `/ze` `/menu` `/main` | Main menu (`reze_menu`) |
| `/shop` `/zshop` `/items`, `/skills`, `/skill <key>`, `/buy <key>` | Extra items & active skills |
| `/class`, `/zclass` | Class selection (zombie classes) |
| `/guns` `/weapons` | Human loadout menu |
| `/credits` `/money` `/bal`, `/ap` `/ammo`, `/xp`, `/level` `/lvl` | Economy / XP info |
| `/hud` `/hudmenu` `/hudmode` `/prefs`, `/speed` `/speedometer` | HUD & speedometer toggles |
| `/register` `/login` `/changepass`, `/profile`, `/top` | Account profiles & leaderboard |
| `/rpg` `/rpgmenu` `/tree` `/feats` `/bonuses` `/stats` | RPG skill tree |
| `/rtv`, `/nominate <map>` `/nom`, `/mapvote`, `/nextmap` `/timeleft` `/currentmap` | Map vote / nominations |
| `/vl` `/voteleader` `/leader`, `/lmenu`, `/mark` | Vote leader & leader menu |
| `/ping` `/radar` | Minimap ping / radar |
| `/hide [mode]`, `/unstuck` `/stuck`, `/spec`, `/join` `/play`, `/help` `/commands` | QoL |
| `/bossedit` `/laseredit` `/materiaedit` `/zones`, `/boss` `/lasers` `/materia`, `/cast` `/use` `/dropmateria`, `/entwatch` `/ew`, `/escalation` `/campaign`, `/zeadmin` | In-game editors & admin (admin-gated) |

### 5.2 Server console / RCON commands

| Command | Description |
|---|---|
| `reze_reload` | Live-reload all JSON config layers |
| `reze_js_reload` (alias `reze_scripts_reload`) | Atomic JS hot-reload with rollback |
| `reze_native_status` | Native engine status |
| `reze_status` | Full engine diagnostics (state, mode, players, config revision) |
| `reze_js_lifecycle` | JS lifecycle initialization order, dependencies, reload state, and errors |
| `reze_plugins` | Custom `custom/` plugin status, dependencies, and errors |
| `reze_precache_status` | GoldSrc precache window state, counts, deferred assets, and late blocks |
| `reze_js_perf_dump` / `reze_js_perf_reset` | JS micro-profiler snapshot / reset |
| `reze_bsp_dump` | Dump parsed BSP entity graph |
| `reze_map_profile [rebuild\|json]` | Show / rebuild / JSON-dump the map profile |
| `reze_entdump [classname]` | Inspect live map entities |
| `reze_mode [key\|clear]`, `reze_infect`, `reze_human`, `reze_respawn`, `reze_endround`, `reze_restart` `/reze_rr`, `reze_map` / `amx_map` | Round & player admin |
| `reze_givexp`, `reze_giveap` `/reze_givecredits`, `reze_givesp`, `reze_setlevel` | Economy admin |
| `reze_slay`, `reze_noclip`, `reze_god`, `reze_tp`, `reze_semiclip`, `reze_admin` | Admin menu & flags |
| `reze_boss_start/here/stop/status/cast`, `reze_laser_start/here/stop/status`, `reze_materia_give/spawn/clear/status`, `reze_zone_export` / `reze_laser_export` / `reze_boss_export` / `reze_materia_export` | Boss / laser / materia / zone editors |
| `reze_escalation`, `reze_setleader`, `reze_rpg` / `reze_tree`, `reze_rpg_respec`, `reze_rpg_unlockfeat`, `reze_radar_status`, `reze_maps`, `reze_profile_backup/resetpass/merge/inspect`, `reze_perf` | Misc addons & diagnostics |

For architecture details see [NATIVE_ARCHITECTURE.md](NATIVE_ARCHITECTURE.md); for operations
see [OPERATIONS.md](OPERATIONS.md).
