# ReZE — Server Owner & Modding Guide

Welcome to **ReZE** (`v1.0.0`), a modern, high-performance Counter-Strike 1.6 Zombie Escape engine built natively on **ReHLDS 3.15 + ReGameDLL 5.30 + AMX Mod X 1.10 + ReAPI 5.29**.

---

## 1. Quickstart (Build, Deploy, Validate & Test)

All engine source, configs, and tests live under GitOps control (`legacy/amxx/`, `configs/`, `data/`, `tests/`), completely separate from the runtime `hlds/` directory:

```bash
# 1. Compile all ReZE modules, addons, and self-tests (strict: 0 warnings/errors)
./scripts/build.sh

# 2. Declaratively build & deploy to hlds/cstrike/addons/amxmodx/ (removes stale reze_* files)
./scripts/deploy.sh --build --clean

# 3. Run full GitOps hygiene & JSON/script/plugin validation
./scripts/gitops-check.sh

# 4. Run the live ReHLDS + YaPB automated integration test suite (isolated port 27099)
./tests/run_server_test.sh tests/reze_full.scenario
./tests/run_server_test.sh tests/reze_oilrig.scenario
```

Plugins are loaded automatically by AMX Mod X 1.10 via `configs/plugins-reze.ini` without modifying your base `plugins.ini`.

---

## 2. Cascading JSON Configuration & Onboarding a New `ze_*` Map

### 2.1 Configuration Cascade
`reze_config.amxx` merges JSON layers at map start and on live reload (later layers deep-merge over earlier layers):

1. `configs/reze/core.json` — Global defaults (`core`, `classes`, `combat`, `director`, `economy`, `shop`, `hud`, `admin`)
2. Domain files — `configs/reze/classes.json`, `weapons.json`, `items.json` (and optional `shop.json`)
3. `configs/reze/maps/prefixes/<prefix>.json` or `<prefix>_.json` — Prefix overrides (e.g. `ze_.json` for all `ze_*` maps)
4. `configs/reze/maps/<mapname>.json` — Per-map overrides (e.g. `ze_jurassicpark.json`, `as_oilrig.json`)

Edit any JSON file and apply changes **without restarting or changing the map**:
```text
reze_reload
```
This re-merges every layer, increments the config revision, and fires `reze_fw_config_reloaded(revision)` so every module refreshes its cached values immediately.

### 2.2 Onboarding a New `ze_*` Map in 2 Minutes
Even with **zero** map config, `reze_director.amxx` automatically parses defend timers out of `game_text` messages (e.g., `"Hold 25 seconds"`, `"Door opens in 15s"`) and announces `func_button` activations. To add custom trigger callouts, boss HP scaling, or an extraction zone:

1. **Inspect map entities live on the server** using `reze_entdump`:
   ```text
   reze_entdump func_button
   reze_entdump func_breakable
   reze_entdump trigger_once
   reze_entdump game_text
   ```
   Copy the exact `targetname` and origin coordinates printed in console.
2. **Create `configs/reze/maps/<mapname>.json`**:
   ```json
   {
     "core": {
       "countdown_seconds": 15.0,
       "first_zombie_ratio": 0.20
     },
     "combat": {
       "knockback": {
         "base_scale": 150.0
       }
     },
     "director": {
       "defend": {
         "default_label": "HOLD THE GATE"
       },
       "triggers": {
         "announce_buttons": true,
         "button_cooldown": 3.0,
         "rules": [
           {
             "targetname": "gate_btn_1",
             "label": "GATE OPENING — DEFEND!",
             "defend_seconds": 20.0,
             "stage": 1,
             "stage_name": "Outer Courtyard",
             "reward": 5
           },
           {
             "targetname": "chopper_trigger",
             "label": "CHOPPER ESCAPE!",
             "escape": true,
             "once_per_round": true
           }
         ]
       },
       "bosses": [
         {
           "targetname": "boss_tyrant",
           "name": "Tyrant",
           "base_hp": 8000.0,
           "hp_per_human": 650.0
         }
       ],
       "escape_zones": [
         {
           "label": "HELIPAD EXTRACTION",
           "mins": [-420.0, 1480.0, 440.0],
           "maxs": [-100.0, 1800.0, 620.0]
         }
       ]
     }
   }
   ```
3. **Deploy & Hot-Reload**: Run `./scripts/deploy.sh` (or edit live) and type `reze_reload` + `reze_status` in console.

### 2.3 Zero-Config Map Profiling (MapProfile)
Even with **zero** map config, the native engine profiles every map automatically. At `map_start`
(and after every JS hot-reload), `native/scripts/modules/mapprofile.js` analyzes the native BSP v30
entity graph (`reze.bsp.getMapData()`, parsed in C++ in ~0.25 ms) into a **`MapProfile`**
(schema: `native/scripts/types/mapprofile.d.ts`), cached in `reze.state` under `"mapprofile"` and
persisted to `reze.storage` namespace `"maps"` under the map name (`mapprofile.js:32,289`).

The profile contains:

- **Stages** from the BSP objective graph — `label`, `position`, `defendSeconds`, `isEscape`, plus brush bounds when the objective entity has them. Profile-derived trigger rules use these for announce/defend/escape only; they always carry `stage: 0` because BSP objective order is not a real stage sequence — stage flow is defined by the owner in the map JSON (`director.triggers.rules[].stage` / `stage_name`).
- **Breakable boss candidates** — `func_breakable` with health ≥ 300 or a boss-like targetname/message.
- **Teleport pairs** (`trigger_teleport` → its target).
- **Spawn inventory** — human (`info_player_*`) vs zombie spawn origins.
- **Escape zones** — escape-stage brush bounds padded by 16u (centroid-box fallback when bounds are missing).
- **Balance block** — `winCondition` (`escape`/`defend`/`boss`/`mixed`/`unknown`), `totalDefendSeconds`, `mapDiameter`, `difficultyScore`, spawn/breakable totals.

**Precedence rule**: hand-written `configs/reze/maps/<map>.json` rules **always override**
profile-derived rules — the profile only fills gaps. `modules/director.js` merges per `targetname`
(`director.js:150-160,174-182`): JSON trigger/boss rules win, and profile-derived escape zones are
used only when the map JSON defines none (`director.js:233-238`).

Disable the profiler in `configs/reze/core.json`:
```json
{
  "map_profiler": { "enabled": false }
}
```

Inspect or force-rebuild the profile from the server console:
```text
reze_map_profile            # print summary (win condition, stages, boss candidates, balance)
reze_map_profile rebuild    # force re-analysis even if a cached profile exists
reze_map_profile json       # additionally dump the full MapProfile as JSON
```

Example — a per-map JSON override coexisting with auto-detection (`configs/reze/maps/as_oilrig.json`):
the hand-written `elevator` / `heli_button` trigger rules and the `HELIPAD EXTRACTION` escape zone
below always win; every other button/objective on the map is still auto-detected from the BSP graph:
```json
{
  "director": {
    "triggers": {
      "rules": [
        { "targetname": "elevator", "label": "ELEVATOR ACTIVATED — DEFEND!", "defend_seconds": 15.0 },
        { "targetname": "heli_button", "label": "CHOPPER INBOUND — HOLD HELIPAD!", "defend_seconds": 20.0 }
      ]
    },
    "escape_zones": [
      { "label": "HELIPAD EXTRACTION", "mins": [-420.0, 1480.0, 440.0], "maxs": [-100.0, 1800.0, 620.0] }
    ]
  }
}
```

### 2.4 Stage-flow HUD (`stage_hud`)
`native/scripts/modules/stagehud.js` (wired in `main.js` right after `hud.initHud()`) renders the
"flow" layer on top of `hud.js`'s per-player inline status text. All output is broadcast
`reze.hud.dhud` (target `0` = all players):

- **Stage line** — persistent line rebroadcast at 1 Hz (`tick_1hz`) at `y_stage_line` (default
  `0.10`): `STAGE 2/6 - HELIPAD   NEXT: <label>`. **Opt-in per map**: the stage line, banner and
  `NEXT:` hint only appear when the server owner defines stages in the map JSON
  (`director.triggers.rules[].stage` / `stage_name`, see §2.3). The zero-config `MapProfile`
  never assigns stages (its rules carry `stage: 0`), so on maps without hand-written stages no
  stage UI is shown — only the defend bar remains. `NEXT:` is the first upcoming owner-configured
  stage (`director.getStageFlow()`, sorted by `stage`).
- **Defend countdown bar** — amber line at `y_defend_bar` (default `0.16`), shown only while a
  defend is active: `DEFEND [######....] 32s` (`#` filled / `-` empty, from
  `director.getDefendState()`), refreshed every second by the same 1 Hz tick.
- **Stage-change banner** — one-shot center banner at `y_banner` (default `0.30`) plus a chat line
  when core emits `stage_changed` (payload: `oldStage`, `newStage`, `stageName`, `totalStages` —
  the total is the highest owner-configured stage, from `director.getStageFlow()` in
  `director.js` `setStage`).

Data sources: the core `stage_changed` event (`modules/director.js`), `director.getDefendState()`,
and `director.getStageFlow()` (owner-configured stages from map JSON).

It **layers on top of** the inline `Stage N` text that `hud.js` appends to the per-player status
HUD — the two coexist and can be disabled independently.

Config block in `configs/reze/core.json`:

| Key | Default | Description |
|---|---|---|
| `stage_hud.enabled` | `true` | Master switch — listeners stay registered while disabled, so a toggle applies on `reze_reload` without re-init |
| `stage_hud.show_banner` | `true` | One-shot banner + chat line on `stage_changed` |
| `stage_hud.show_stage_line` | `true` | Persistent 1 Hz stage line |
| `stage_hud.show_next` | `true` | Append the `NEXT: <label>` objective hint to the stage line |
| `stage_hud.show_defend_bar` | `true` | Amber defend countdown bar while a defend is active |
| `stage_hud.bar_width` | `16` | Number of `#`/`-` cells in the defend bar |
| `stage_hud.y_stage_line` | `0.10` | DHUD y-position of the stage line |
| `stage_hud.y_defend_bar` | `0.16` | DHUD y-position of the defend bar |
| `stage_hud.y_banner` | `0.30` | DHUD y-position of the stage-change banner |
| `stage_hud.banner_hold` | `3.0` | Banner hold time in seconds |

Like every JSON layer, edits apply live with `reze_reload`, and the module survives
`reze_js_reload` (config is re-read on every render), so toggling `stage_hud.*` takes effect
without a restart.

### 2.5 Software Line-of-Sight (`modules/los.js`) & the Stalker Zombie
`native/scripts/modules/los.js` provides pure-JS **software LOS over the world hull** — no VIS
lump is needed, so it works on any map. The segment between two points is walked in steps of
`los.sample_step` units and each sample is tested with `reze.entities.isHullVacant` (the smaller
ducked hull by default, optionally also the standing hull); a sample whose hull is not vacant
blocks the line. **Semantics**: `hasLOS` returns `true` when the line is CLEAR; segments longer
than `los.max_dist` — or any segment while `los.enabled=false` — short-circuit to clear without
sampling. The check is **approximate** (fixed-step sampling, no VIS): it can miss thin geometry
smaller than the step, so prefer a slightly smaller `sample_step` for critical checks.

Config block `"los"` in `configs/reze/core.json`:

| Key | Default | Description |
|---|---|---|
| `los.enabled` | `true` | Master switch — while `false`, `hasLOS`/`losInfo` short-circuit to clear (0 samples) |
| `los.sample_step` | `24.0` | Distance between hull samples along the segment (clamped to a 4u minimum) |
| `los.test_duck_hull` | `true` | Test the ducked hull at each sample (`isHullVacant(s, true)`) |
| `los.test_stand_hull` | `false` | Additionally test the standing hull (`isHullVacant(s, false)`) |
| `los.max_dist` | `4096.0` | Segments longer than this are treated as clear without sampling |

Pinned API (other modules import these exact signatures):

| Export | Signature | Description |
|---|---|---|
| `isEnabled()` | `(): boolean` | Whether the module is active (`los.enabled`) |
| `eyeOf(p)` | `(Player \| number): Vec3 \| null` | Eye position (`origin + viewOfs`) of a Player or player id; `null` if the id cannot be resolved |
| `hasLOS(from, to, opts?)` | `(Vec3, Vec3, { step?, duck?, stand?, maxDist? }?): boolean` | `true` = clear line of sight (also `true` when disabled or beyond `max_dist`) |
| `losInfo(from, to, opts?)` | `(Vec3, Vec3, opts?): { blocked, dist, samples, blockedAt }` | Diagnostic variant — first blocked sample position and how many samples were tested |

Like every JSON layer, edits to `los.*` apply live with `reze_reload` (the config is re-read on
every query).

**Stalker Zombie (`zm_stalker`) & ESP Sense (`zm_esp`)** — the Stalker's active skill renders a
through-wall glow on the humans (see below). `configs/reze/classes.json` (`zombies[]`)
defines the class:

```json
{
  "key": "zm_stalker",
  "name": "Stalker Zombie",
  "desc": "ESP sense: briefly see all humans, even through walls (active skill /esp)",
  "team": "zombie",
  "role": "zombie",
  "health": 15000.0,
  "armor": 0.0,
  "speed": 275.0,
  "gravity": 0.70,
  "knockback_res": 1.1,
  "damage_mult": 0.95,
  "model": "reze_zm_classic",
  "claw_vmodel": "models/reze/v_claw_classic.mdl"
}
```

`native/scripts/addons/items.js` registers the active skill via `shop.registerSkill`:

- **`/esp`** (alias) or the `reze_esp` command → `shop.buyItem(id, "zm_esp", false)` — **0 AP,
  20 s cooldown, 6 s duration**. Like every ZE server, active zombie skills are also triggered by
  the **gun-drop key (G)** — the `drop` client command is intercepted in `initItems()`:
  `pickDropSkill(pid)` picks the first usable skill in priority order (`zm_esp` is the only
  registered drop-key skill), the drop itself is cancelled for zombies (they never drop their
  knife), and humans keep the normal weapon drop.
- **Class-locked**: `canBuy` rejects anyone whose `classes.getPlayerClass(id).key` is not
  `"zm_stalker"` (the `/esp` chat command prints "ESP Sense is only available to the Stalker
  Zombie class!"; the drop-key probe is silent to avoid chat spam).
- **Through-wall glow (ESP)**: while active, `renderEsp()` (pruned every `tick_10hz`, masks
  re-sent at 5 Hz) calls
  `reze.esp.configure(viewersMask, humanMask, 255, 40, 40, 170, 3)`. The C++ side
  (`native/src/plugin.cpp`, `ApplyEspEdictGlow()` called from `MM_StartFrame`) sets
  `kRenderGlow` (rendermode `3` = no depth test) + red color on the live edicts of every alive
  human (target mask) each frame, so the humans glow **through walls** — a real server-side
  ESP, not a text radar. NOTE: ReHLDS 3.15 never calls the `pfnAddToFullPack` override on the
  hot packet path (verified empirically), so per-viewer packet patching is impossible and the
  glow is applied on the edicts directly. Only a small countdown header `ESP <n>s` remains on
  DHUD channel 2 (x `0.02`, y `0.55`) and is cleared on expiry; `reze.esp.clear()` runs once no
  Stalker is active. The `reze.esp` namespace (`types/reze.d.ts`): `setViewers(mask)`,
  `setTargets(mask)`, `configure(viewers, targets, r, g, b, amt, rendermode)`, `clear()` —
  bit `i` = player slot `i`.
- `configs/reze/items.json` carries the override block for live tuning:
  ```json
  "zm_esp": { "enabled": true, "cost": 0, "cooldown": 20.0,
              "limit_per_round": 0, "limit_per_map": 0, "limit_global_round": 0 }
  ```

### 2.6 Custom Grenades (`addons/grenades.js`)

`native/scripts/addons/grenades.js` ships the classic ZE grenades with 100% parity to the
legacy AMXX addon. Slots are bound per team via `combat.setPlayerGrenade`:

| Grenade | Slot | Team | Behavior |
|---|---|---|---|
| Napalm | HE | Human | AoE burn DoT (1 Hz tick) + slow modifier + fire FX |
| Frost | Flash | Human | AoE freeze: `OVERRIDE` speed modifier (`frost.speed <= 1.0` maps to a full freeze at maxSpeed `1.0`), blue `screenFade`, shockwave ring. While frozen, `player_jump_pre` is cancelled and `player_reset_maxspeed` forces `maxSpeed = 1.0` (`Player.flags` is read-only from JS, so `FL_FROZEN` is enforced through these two hooks) |
| Flare | Smoke | Human | Persistent dynamic light (`reze.fx.dlight`) for `flare.duration` s |
| Infection Bomb | HE | Zombie (shop item) | AoE infection blast via `core.infect(id, owner, InfectReason.GRENADE, ...)` + attacker chat "infected N human(s)!" |
| Jump Bomb | Smoke | Zombie (`/jb`; free 1x on infection when `grenades.zombie_free_jumpbomb`) | Impact-detonates: launches nearby zombies upward (`jumpbomb.up_vel`) and outward (`jumpbomb.push_vel`) via the native `player.applyKnockback()` path, so it works on bots too (raw `velocity` assignment is overwritten by bot AI) |

Config block `"grenades"` in `configs/reze/core.json` (all keys optional, defaults in code):
`give_on_spawn`, `zombie_free_jumpbomb`, `napalm.{radius,duration,dps,slow_mul}`,
`frost.{radius,duration,speed}`, `flare.{duration,radius}`, `infect_bomb.radius`,
`jumpbomb.{radius,up_vel,push_vel}`. Edits apply live with `reze_reload`.

---

## 3. Modding Recipes (`#include <reze>`)

All ReZE SDK headers live in `legacy/amxx/include/`. Include `<reze>` to access the entire API (zero `fakemeta`, `cstrike`, or `fun` required).

### 3.1 Custom Class + Composable Stat Modifier (Buff / Debuff)
Addons never overwrite raw `var_maxspeed` or `var_gravity`. Register keyed modifiers via `reze_stat_add_modifier()` so buffs from classes, skills, and grenades stack cleanly and restore exact base stats on expiry:

```pawn
#include <amxmodx>
#include <reze>

new g_iClassSprinter;

public plugin_init()
{
    register_plugin("ReZE Example: Sprinter Class", "1.0", "Author");

    g_iClassSprinter = reze_class_register(
        "hm_sprinter", "Sprinter", "Burst speed on spawn",
        REZE_TEAM_HUMAN, REZE_ROLE_HUMAN,
        100.0, 50.0, 265.0, 0.95, 1.0, 1.0,
        "sas"
    );
}

public reze_fw_class_applied(id, class_id)
{
    if (class_id != g_iClassSprinter)
        return;

    // +20% speed burst for 6.0s; composes safely with frost slow or rage buffs!
    reze_stat_add_modifier(id, REZE_STAT_SPEED, "sprinter_burst", REZE_MOD_MUL, 1.20, 6.0);
}
```

### 3.2 Custom Extra Item & Active Skill
Both Extra Items (`REZE_SHOP_ITEM`) and Active Cooldown Skills (`REZE_SHOP_SKILL`) register through `reze_shop_register_item()`. Server owners can override costs, cooldowns, and round/map limits in `configs/reze/items.json` by matching the item key:

```pawn
#include <amxmodx>
#include <reze>

new g_iItemShield;
new g_iSkillRage;

public plugin_init()
{
    register_plugin("ReZE Example: Items & Skills", "1.0", "Author");

    // Human extra item: 20 credits, 20s cooldown, max 2 per round
    g_iItemShield = reze_shop_register_item(
        "bio_shield", "Bio-Shield", "5s infection grace immunity",
        20, REZE_SHOP_TEAM_HUMAN, REZE_SHOP_ITEM, 20.0, 2
    );

    // Zombie active skill: 12 credits, 25s cooldown, max 2 per round
    g_iSkillRage = reze_shop_register_item(
        "blood_frenzy", "Blood Frenzy", "+30% speed & -40% KB for 5s",
        12, REZE_SHOP_TEAM_ANY_ZOMBIE, REZE_SHOP_SKILL, 25.0, 2
    );
}

public reze_fw_shop_buy_post(id, item_id, cost)
{
    if (item_id == g_iItemShield)
    {
        reze_combat_set_infect_grace(id, 5.0);
        client_print_color(id, print_team_blue, "^4[ReZE]^1 Bio-Shield active for 5 seconds!");
    }
    else if (item_id == g_iSkillRage)
    {
        reze_stat_add_modifier(id, REZE_STAT_SPEED, "blood_frenzy", REZE_MOD_MUL, 1.30, 5.0);
        reze_stat_add_modifier(id, REZE_STAT_KNOCKBACK_TAKEN, "blood_frenzy", REZE_MOD_MUL, 0.60, 5.0);
        client_print_color(id, print_team_red, "^4[ReZE]^1 Blood Frenzy unleashed!");
    }
}
```

### 3.3 Custom Round Mode
Register a round mode with `reze_register_mode()` and implement its start logic in `reze_fw_mode_start(mode_id)`. Admins can force it anytime with `reze_mode <key>`:

```pawn
#include <amxmodx>
#include <reze>

new g_iModeJuggernaut;

public plugin_init()
{
    register_plugin("ReZE Example: Juggernaut Mode", "1.0", "Author");

    // key, display name, min_players=4, weight=25, allow_respawn=false, allow_shop=true
    g_iModeJuggernaut = reze_register_mode("juggernaut", "Juggernaut Hunt", 4, 25, false, true);
}

public reze_fw_mode_start(mode_id)
{
    if (mode_id != g_iModeJuggernaut)
        return;

    new players[MAX_PLAYERS], count;
    get_players(players, count, "a");
    if (count <= 0)
        return;

    new boss = players[random(count)];
    reze_infect_player(boss, 0, REZE_INFECT_FIRST_ZOMBIE, true);
    reze_set_player_role(boss, REZE_ROLE_BOSS);
    reze_stat_add_modifier(boss, REZE_STAT_KNOCKBACK_TAKEN, "juggernaut", REZE_MOD_MUL, 0.35, 0.0);

    client_print_color(0, print_team_red, "^4[ReZE]^1 Juggernaut Hunt started! Focus fire on the Boss!");
}
```

### 3.4 Custom Grenade Type
Bind custom detonation behavior to any CS grenade slot (`REZE_GRENADE_HE`, `REZE_GRENADE_FLASH`, `REZE_GRENADE_SMOKE`) via `reze_grenade_register()`. Return `REZE_SUPERCEDE` from `reze_fw_grenade_explode` to replace the default CS explosion:

```pawn
#include <amxmodx>
#include <reapi>
#include <reze>

new g_iNadeGravity;

public plugin_init()
{
    register_plugin("ReZE Example: Gravity Grenade", "1.0", "Author");

    // Purple trail & glow, 1.5s fuse, does not detonate on impact
    g_iNadeGravity = reze_grenade_register(
        "gravity_well", "Gravity Well", REZE_GRENADE_SMOKE,
        {180, 60, 255}, {180, 60, 255}, 1.5, false
    );
}

public reze_fw_grenade_explode(owner, ent, grenade_id, const Float:origin[3])
{
    if (grenade_id != g_iNadeGravity)
        return REZE_CONTINUE;

    new players[MAX_PLAYERS], count, Float:pOrig[3];
    get_players(players, count, "a");

    for (new i = 0; i < count; i++)
    {
        new id = players[i];
        if (!reze_is_zombie(id))
            continue;

        get_entvar(id, var_origin, pOrig);
        if (get_distance_f(origin, pOrig) <= 240.0)
        {
            reze_stat_add_modifier(id, REZE_STAT_GRAVITY, "grav_well", REZE_MOD_MUL, 2.2, 4.0);
            reze_stat_add_modifier(id, REZE_STAT_SPEED, "grav_well", REZE_MOD_MUL, 0.65, 4.0);
        }
    }

    return REZE_SUPERCEDE; // Suppress default CS smoke cloud
}
```

---

## 4. Reference Commands & Diagnostics

| Command | Access | Description |
|---|---|---|
| `reze_status` | Admin / Server | Print state machine, active round mode, alive counts, stage, defend/boss state, and config revision |
| `reze_reload` | Config Admin / Server | Live-reload cascading JSON configs and fire `reze_fw_config_reloaded` |
| `reze_perf` | Server | Print wall-clock micro-profiler averages & peak ms across engine hot paths |
| `reze_entdump [class]` | Config Admin / Server | Inspect map buttons, triggers, `game_text`, and breakables for rapid map JSON authoring |
| `reze_map_profile [rebuild\|json]` | Server | Print (or rebuild / JSON-dump) the zero-config BSP `MapProfile` of the current map — see §2.3 |
| `reze_mode [key\|clear]` | Admin / Server | List registered round modes or force the next round's mode |
| `reze_infect <target>` / `reze_human <target>` / `reze_respawn <target>` | Admin / Server | Manual player infection, humanization, or respawn |
| `/shop`, `/buy <key>`, `/guns`, `/class`, `/unstuck`, `/leader`, `/hud`, `/credits` | Player Chat | Unified player menus & utilities |

For complete architecture details, hook inventories, and native lists, see [ARCHITECTURE.md](ARCHITECTURE.md) and `legacy/amxx/include/reze*.inc`.
