# ReZE — Server Owner & Modding Guide

Welcome to **ReZE**, a Zombie Escape engine for CS 1.6 built natively on **ReHLDS + ReGameDLL_CS + Metamod-R**. The whole game runs from one Metamod plugin (`reze_mm_i386.so`) that embeds a **QuickJS-ng ES2023** script engine — there is no legacy core-plugin stack to install or juggle. AMX Mod X can still be loaded in parallel for your own third-party `.amxx` plugins, including **drop-in bidirectional compatibility for Escapers-Zone Zombie Escape 1.x & Rebuild 1.x Extra Items and Extra Gameplay plugins** via `reze_ez_amxx_i386.so` (see [ESCAPERS_ZONE_COMPAT.md](ESCAPERS_ZONE_COMPAT.md)).

Modding ReZE means editing **JSON configs** (`configs/reze/*.json`) and, for gameplay code, writing **ES2023 JavaScript addons** typed against `native/scripts/types/reze.d.ts`.

---

## 1. Quickstart (Deploy, Configure, Validate)

Everything is deployed declaratively into the live server with `scripts/deploy.sh` (never edit `hlds/` directly):

```bash
# Build the native plugin and reconcile hlds/cstrike/addons/reze/ (after C++ or VERSION changes)
./scripts/deploy.sh --build-native --clean

# After JS/JSON-only edits (hot-reloadable on a live server, but this syncs them to disk)
./scripts/deploy.sh --clean

# Hygiene gate (also runs as the git pre-commit hook)
./scripts/gitops-check.sh
```

On a live server, apply changes **without restarting**:

```text
reze_reload       # re-merge all JSON config layers (fires config-reloaded listeners)
reze_js_reload    # atomically hot-swap the JS module graph (rollback on any error)
```

Server-local files that must survive `./scripts/deploy.sh --clean`:
`addons/reze/configs/users.ini` (zero-AMXX admins — see `configs/users.ini.example`) and
`addons/reze/configs/maps/*.local.json` (per-server map overrides) are protected from
`--clean` deletion.

---

## 2. JSON Configuration (`configs/reze/`)

### 2.1 Cascade & merge semantics

`core/config.js` merges JSON layers at map start and on every `reze_reload`. Later layers
**deep-merge over** earlier ones (objects merge key-by-key; arrays and primitives replace).
Prototype-pollution keys (`__proto__`, `constructor`, `prototype`) are stripped during merge.

1. `core.json` — global defaults (`round`, `combat`, `director`, `economy`, `shop`, `hud`, `admin`, `stage_hud`, `los`, …)
2. Domain files — `classes.json`, `weapons.json`, `items.json`, `rpg.json`
3. `maps/prefixes/<prefix>.json` **and** `maps/prefixes/<prefix>_.json` — prefix overrides (e.g. `ze_.json` for all `ze_*` maps; the prefix is the map name up to the first `_`)
4. `maps/<mapname>.json` — per-map overrides (e.g. `as_oilrig.json`)
5. `maps/<mapname>.local.json` — **server-local overrides that win over everything** (protected from `deploy.sh --clean`; use for your server's private tweaks)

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

## 4. Writing a QuickJS ES2023 Addon

Gameplay code lives in ES2023 modules under `native/scripts/` (hot-reloadable — **no C++
rebuild** needed). The [generated modder API reference](REZE_API.md) summarizes the
embedded QuickJS interface, and [`reze-api.json`](reze-api.json) exposes the same
information to editor tooling. The TypeScript declaration
**`native/scripts/types/reze.d.ts`** remains the source of truth. Import the SDK with:

```js
import * as reze from "reze";
```

Rules of the embedded runtime:

- ES2023 built-ins + `"reze"` + relative `./`/`../` module imports only. **No `node:*`
  imports, no npm packages, no `fs`/`path`/`net`.** Use `reze.server.readFile` /
  `writeFile` / `fileExists` (paths are restricted to `addons/reze/data/`) and
  `reze.storage` for persistence.
- The **watchdog** interrupts any single JS callback after **25 ms** and any single event
  dispatch after **80 ms** aggregate — never run heavy loops or disk I/O inside hot events
  like `player_take_damage`; cache config in `cfg.onReload(...)` and flush on round end.
- Module-level `let` state resets on `reze_js_reload`. Persist across reloads with
  `reze.state.set/get(...)`, and subscribe to `reze.on("before_reload", ...)` /
  `reze.on("after_reload", ...)`.
- A JS exception can never crash HLDS: every C++ → JS entry has an exception barrier that
  logs `[ReZE-JS ERROR]` and returns a safe default.

### 4.1 Example addon

Create `native/scripts/addons/my_addon.js` and import + init it in `native/scripts/main.js`:

```js
// native/scripts/addons/my_addon.js
import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as classes from "../modules/classes.js";
import * as shop from "../modules/shop.js";

let speedBoost = 1.25;

export function initMyAddon() {
  // Re-read config on every reze_reload
  const apply = () => { speedBoost = Number(cfg.get("my_addon.speed_boost", 1.25)); };
  apply();
  cfg.onReload(apply);

  // React to engine events (full list in reze.d.ts EventMap)
  reze.on("player_spawn", (p) => {
    if (!p || !core.isZombie(p.id)) return;
    // Composable keyed stat modifier — stacks with class/frost/rage buffs
    classes.addModifier(p.id, classes.Stat.SPEED, "my_addon_spawn", classes.ModOp.MUL, speedBoost, 6.0);
  });

  // Server / RCON console command: reze_mycmd <args...>
  reze.registerCommand("reze_mycmd", (args) => {
    reze.server.print(`[my_addon] called with: ${args.join(" ")}`);
  });

  // Register a shop active skill (bought via /shop, /skills, or /skill <key>)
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
}
```

Then in `native/scripts/main.js`:

```js
import * as myAddon from "./addons/my_addon.js";

// Add this to lifecycleModules after its dependencies are registered:
{
  id: "my-addon",
  dependencies: ["classes", "shop"],
  initialize: myAddon.initMyAddon,
}
```

Lifecycle definitions can also provide `snapshot`, `restore`, and `cleanup`
functions when the addon owns reload-sensitive state or resources. Use
`reze_js_lifecycle` on a running server to inspect dependency order and module
state. Regenerate and verify the API reference with:

```bash
python3 scripts/generate_reze_api.py
python3 scripts/generate_reze_api.py --check
```

Syntax-check your module before deploying:

```bash
node --input-type=module --check < native/scripts/addons/my_addon.js
./scripts/deploy.sh --clean        # sync JS to hlds/
# in server console: reze_js_reload  (or just edit + reze_js_reload on a live server)
```

### 4.2 Useful engine surfaces (all typed in `reze.d.ts`)

- **Events**: `reze.on("round_start" | "player_spawn" | "player_take_damage" | "grenade_explode" | "client_command" | …, fn)` — cancellable events expose `ev.cancel()` / `ev.cancelled`.
- **Players**: `reze.players.all()/alive()/byId(id)`; `Player` has `team`, `health`, `origin`, `giveItem()`, `applyKnockback()`, `chat()`, `dhud()`, `showMenu(spec, cb)`, …
- **Entities**: `reze.entities.create/findByClass/findInSphere/traceLine/isHullVacant`, `reze.bsp.getMapData()`.
- **Server**: `reze.server.print/command/getCvarString/changeMap/endRound/readFile/writeFile/vmStats`, timers `reze.setTimeout/setInterval/clearTimer`.
- **Core engine (JS)**: `core/engine.js` (`infect`, `humanize`, `endRound`, `registerMode`, `on`/`emit`), `modules/combat.js` (`registerGrenade`, `applyKnockback`), `modules/director.js` (defend timers, bosses, escape zones), `modules/economy.js` (credits/XP), `modules/shop.js` (`registerItem`/`registerSkill`), `modules/classes.js` (`registerClass`, `addModifier`, `Stat`, `ModOp`).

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
