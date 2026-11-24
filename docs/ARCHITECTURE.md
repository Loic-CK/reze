# ReZE — Modern CS 1.6 Zombie Escape Engine Architecture

**Version**: `1.0.0` (SDK API `100`)  
**Target Stack**: ReHLDS `3.15.0.896` + ReGameDLL_CS `5.30.0.814` + Metamod-R `1.3.0.149` + AMX Mod X `1.10.0-git5488` + ReAPI `5.29.0.358`

---

## 1. Design Goals & Architectural Philosophy

ReZE is a ground-up Zombie Escape engine designed to replace legacy ZP 4.3/5.0 and monolithic ZE plugins with a clean, deterministic, sub-millisecond architecture:

1. **Microkernel + Strict Module Boundaries**:
   - **Zero `fakemeta`, `cstrike`, or `fun` bloat** anywhere in the engine or official addons.
   - Core modules rely exclusively on **ReAPI 5.29** (`<reapi>`) + **AMX Mod X 1.10** built-ins (`<json>`, `Trie`, `Array`, `messages.inc`, `newmenus.inc`).
   - Surgical, isolated module usage only where ReAPI does not wrap a native capability:
     - `reze_director.sma` uses minimal `<hamsandwich>` (virtual hooks for non-player map entities: `func_button`, `trigger_once`, `trigger_multiple`, `game_text`, `func_breakable`) and `<engine>` (`trace_hull` for `/unstuck`, `DispatchSpawn` for dynamic escape zones).
     - `reze_economy.sma` uses `<nvault>` for zero-setup default persistence (completely replaceable via pluggable storage forwards for SQLx/MySQL).
2. **Sub-Millisecond Hot Paths (`< 1.0 ms` under `amx_perflog_ms 1.0`)**:
   - **Single Consolidated Scheduler**: Only `reze_core.sma` runs master `10 Hz` (`0.1s`) and `1 Hz` (`1.0s`) ticks (`reze_fw_tick_10hz` / `reze_fw_tick_1hz`), eliminating dozens of competing per-player `set_task()` timers and per-frame `PreThink` loops.
   - **O(1) State Caching**: Player team, role, alive counts, effective stats, and parsed JSON settings are cached in flat arrays/variables and updated only on transitions or config reloads — never parsed or queried via JSON/entity scans inside combat hooks.
   - **Zero `AddToFullPack` Semiclip**: Teammate semiclip uses ReHLDS's native `RH_SV_AllowPhysent` hook (`O(1)` team array check), avoiding per-entity-per-client `AddToFullPack` overhead and `PreThink`/`PostThink` `var_solid` thrashing.
   - **Safe Batched Model Manager (`SVC_BAD` Prevention)**: Mass `rg_set_user_model()` calls during round start or multi-infection are queued in `reze_classes.sma` and drained at a bounded rate (e.g., 2–3 players per `0.1s` tick) so client reliable channels never overflow.
3. **Composable, Non-Destructive Modding**:
   - **Cancellable Pre/Post Forwards**: All `_pre` forwards use `ET_CONTINUE` with `REZE_CONTINUE (0)`, `REZE_HANDLED (1)`, `REZE_SUPERCEDE (2)` (highest return wins) so every addon observes events cleanly without silent swallowing.
   - **Composable Stat Modifiers / Buffs**: Addons never fight over raw `var_maxspeed` or `var_gravity`. Every buff/debuff registers a keyed modifier `(id, RezeStatType, source_key, RezeModOp, value, duration, priority)` so frost slow, rage speed, class base speed, and hero buffs compose deterministically.
   - **Cascading JSON Config + Live Hot-Reload**: `core.json` → `maps/prefixes/<prefix>.json` → `maps/<map>.json` with `reze_reload` firing `reze_fw_config_reloaded(revision)`.

---

## 2. System Topology & Load Order

```mermaid
flowchart TD
    CFG["1. reze_config.sma\nCascading JSON + Hot-Reload"]
    CORE["2. reze_core.sma\nState Machine, Player Store, Modes, Scheduler, Profiler"]
    CLS["3. reze_classes.sma\nClasses, Stat Modifiers, Batched Model Queue"]
    CMB["4. reze_combat.sma\nKnockback v2, Infection, Damage/Assists, Grenade Registry"]
    DIR["5. reze_director.sma\nMap Intelligence, Defend Timers, Bosses, Semiclip, Unstuck, AFK"]
    ECO["6. reze_economy.sma\nZE Credits, Rewards, nVault / Pluggable Storage"]
    SHP["7. reze_shop.sma\nExtra Items & Active Skills, Limits, Cooldowns, Menus"]
    HUD["8. reze_hud.sma\nHUD/DHUD, Boss & Defend Bars, StatusText"]
    ADM["9. reze_admin.sma\nAdmin Menu & Console Commands"]
    ADD["10. Addons\nGrenades | Weapons | Leader | Round Modes"]

    CFG --> CORE
    CORE --> CLS
    CLS --> CMB
    CORE --> DIR
    CMB --> ECO
    DIR --> ECO
    ECO --> SHP
    CORE --> HUD
    DIR --> HUD
    ECO --> HUD
    CORE --> ADM
    CFG --> ADM
    SHP --> ADD
    CMB --> ADD
    CLS --> ADD
    DIR --> ADD
```

### Declarative Load Order (`configs/plugins-reze.ini`)

AMX Mod X 1.10 automatically loads `addons/amxmodx/configs/plugins-*.ini` in addition to `plugins.ini`. ReZE deploys exclusively via `configs/plugins-reze.ini` (never overwriting base `plugins.ini`):

```ini
; ReZE Core Microkernel (strict order)
reze_config.amxx debug
reze_core.amxx debug
reze_classes.amxx debug
reze_combat.amxx debug
reze_director.amxx debug
reze_economy.amxx debug
reze_shop.amxx debug
reze_hud.amxx debug
reze_admin.amxx debug

; ReZE Official Showcase Addons
reze_addon_rounds.amxx debug
reze_addon_grenades.amxx debug
reze_addon_weapons.amxx debug
reze_addon_leader.amxx debug
```

> **Note on `reze_config.amxx` first**: Putting `reze_config.amxx` first ensures its JSON tree is parsed in `plugin_precache()` / `plugin_init()` before downstream modules query defaults (such as precache model lists in `reze_classes.sma` or round timers in `reze_core.sma`). Each module registers its library name (`register_library(REZE_LIB_*)`) in `plugin_natives()`.

---

## 3. Core Modules & Responsibilities

### 3.1 `reze_config.sma` (`REZE_LIB_CONFIG`)
- **Modules**: `<amxmodx>`, `<amxmisc>`, `<json>`, `<reze_const>`
- **Cascading Config Layers** (deep-merged object-by-object; arrays & primitives replace):
  1. `configs/reze/core.json` — global engine defaults (timers, combat, director, economy, hud)
  2. `configs/reze/maps/prefixes/<prefix>.json` — map prefix overrides (extracted before first `_`, e.g. `ze.json`, `zm.json`, `de.json`)
  3. `configs/reze/maps/<mapname>.json` — per-map overrides (custom defend timers, boss entities, escape zones, knockback tweaks, shop overrides)
- **Additional Domain Files** (parsed by their owning modules via `amxmisc` + `<json>` or embedded sections):
  - `configs/reze/classes.json` (read by `reze_classes.sma`)
  - `configs/reze/weapons.json` (read by `reze_combat.sma` / `reze_addon_weapons.sma`)
  - `configs/reze/shop.json` (price/cooldown/limit overrides read by `reze_shop.sma`)
- **Hot-Reload**: `reze_cfg_reload()` re-reads and re-merges all JSON files, increments `revision`, and emits `reze_fw_config_reloaded(revision)`. Modules cache primitive fields locally and refresh only when notified.
- **Memory Discipline**: `reze_cfg_get_json()` returns a `json_deep_copy()` handle; callers must call `json_free()`. Internal cached root handle is freed on reload and `plugin_end()`.

### 3.2 `reze_core.sma` (`REZE_LIB_CORE`)
- **Modules**: `<amxmodx>`, `<reapi>`, `<reze_const>`, `<reze_config>`
- **State Machine**:
  - `REZE_STATE_WAITING` → fewer than `core.min_players` active players.
  - `REZE_STATE_WARMUP` → initial map warmup duration (`core.warmup_seconds`, skippable if `0`).
  - `REZE_STATE_COUNTDOWN` → round started, humans run & buy/equip while countdown ticks (`core.countdown_seconds`, emits `reze_fw_countdown_tick(secs)`).
  - `REZE_STATE_ACTIVE` → countdown hits `0`; mode is selected (forced next mode or weighted roll respecting `min_players` and `reze_fw_mode_select_pre`), `reze_fw_mode_start(mode_id)` executes, infection & win checks active.
  - `REZE_STATE_ROUND_END` → triggered by `reze_end_round()` or `RG_RoundEnd`; emits `reze_fw_round_end(reason, mode_id)`.
- **Win Condition Ownership**:
  - Hooks `RG_CSGameRules_CheckWinConditions` (`PRE`) to prevent vanilla CS objective/team-extermination logic from prematurely ending rounds during Waiting/Warmup/Countdown or while zombie respawn is enabled.
  - Evaluates ReZE win conditions cleanly on infection, death, disconnect, escape trigger, or round timer expiry (`IsRoundExpireEvent(event)`).
  - Forces round end via `rg_round_end(delay, WinStatus, ScenarioEventEndRound, message, sentence, trigger)`.
- **Player State Store**:
  - Single source of truth for `RezeTeam`, `RezeRole`, alive human/zombie counts, and safe team transitions via `rg_set_user_team(id, TEAM_CT/TEAM_TERRORIST, MODEL_UNASSIGNED, true, false)` (using `MODEL_UNASSIGNED` so `reze_classes` owns model updates through the batched queue).
  - Infection/humanization pipeline:
    1. Validate player & state.
    2. Fire `reze_fw_infect_pre` / `reze_fw_humanize_pre` (`ET_CONTINUE`; abort if return >= `REZE_SUPERCEDE`).
    3. Update logical team & role, CS team (`rg_set_user_team`), weapons (`rg_remove_all_items` + `rg_give_item(id, "weapon_knife")` for zombies), cached counts, and death/kill score messages (`rg_send_death_message` / frags when infected by attacker).
    4. Fire `reze_fw_infect_post` / `reze_fw_humanize_post`.
    5. Check if zero humans remain → `reze_end_round(REZE_WIN_ZOMBIES_INFECTED_ALL)`.
- **Unified Scheduler & Micro-Profiler (`reze_perf`)**:
  - Single `set_task_ex(0.1, "Task_Tick10Hz", ..., SetTask_Repeat)` drives `reze_fw_tick_10hz(gametime)`, and every 10th tick drives `reze_fw_tick_1hz(gametime)` (zero drift, single task slot).
  - `reze_perf_begin(label)` / `reze_perf_end(token)` measure durations using `rh_get_realtime()` (wall-clock precision) into a `Trie` of rolling stats (count, avg ms, max ms), printed via server/admin command `reze_perf`.

### 3.3 `reze_classes.sma` (`REZE_LIB_CLASSES`)
- **Modules**: `<amxmodx>`, `<amxmisc>`, `<reapi>`, `<json>`, `<reze_const>`, `<reze_core>`, `<reze_config>`
- **Data-Driven Classes**:
  - Parses `configs/reze/classes.json` in `plugin_precache()` so all player models (`models/player/<m>/<m>.mdl`) and zombie claw view/world models (`v_`/`p_`) are precached once at map start (falling back gracefully to vanilla CS models if a custom `.mdl` file does not exist on disk — critical so servers without custom assets never crash!).
  - Supports Human, Zombie, First-Zombie, Boss, and Hero classes, plus dynamic runtime registration via `reze_class_register()`.
  - Chat/menu class selection (`/class`, `/zclass`, `/hclass`) stores preferred next class and applies on next spawn/infection.
- **Composable Stat Modifiers / Buffs Engine**:
  - Per-player fixed-capacity slot pool (`REZE_MAX_MODIFIERS = 32` per player — zero dynamic heap allocations at runtime!).
  - Each slot holds `{ active, RezeStatType:stat, source_key[32], RezeModOp:op, Float:value, Float:expire_time, priority }`.
  - On `reze_stat_add_modifier` / `remove` / expiry (checked in `reze_fw_tick_10hz`):
    - Recomputes `g_flEffectiveStat[id][stat]` in O(active_mods):
      - If any active `REZE_MOD_OVERRIDE` exists for `stat`, the highest-priority override value wins.
      - Otherwise: `(base_class_stat + sum(ADD)) * product(MUL)`.
      - Clamped to safe bounds (e.g., speed `[0.0 .. 600.0]`, gravity `[0.1 .. 4.0]`, multipliers `[0.0 .. 10.0]`).
    - Pushes `REZE_STAT_SPEED` via `rg_reset_maxspeed(id)` (applied in `RG_CBasePlayer_ResetMaxSpeed` POST hook by setting `var_maxspeed`) and `REZE_STAT_GRAVITY` via `set_entvar(id, var_gravity, eff_grav)`.
    - Weapon deploy hook (`RG_CBasePlayerWeapon_DefaultDeploy` POST) applies custom zombie claw `var_viewmodel` / `var_weaponmodel` for `WEAPON_KNIFE` and prevents zombies from holding guns.
- **Batched Model Queue (`SVC_BAD` Prevention)**:
  - Stores pending `{ bool:pending, bool:reset, bool:update_index, model[64] }` per player slot (coalescing multiple rapid updates into the latest desired model).
  - Drained during `reze_fw_tick_10hz`: at most `classes.model_batch_per_tick` (default `3`) players execute `rg_set_user_model()` / `rg_reset_user_model()` per `0.1s` tick.

### 3.4 `reze_combat.sma` (`REZE_LIB_COMBAT`)
- **Modules**: `<amxmodx>`, `<amxmisc>`, `<reapi>`, `<json>`, `<reze_const>`, `<reze_core>`, `<reze_config>`, `<reze_classes>`
- **Knockback v2 Engine**:
  - Hooks `RG_CBasePlayer_TakeDamage` (`PRE`/`POST`), `RG_CBasePlayer_TraceAttack` (`PRE`), and `RG_CBasePlayer_TakeDamageImpulse` (`PRE`)!
  - Uses `RG_CBasePlayer_TakeDamageImpulse` to control vanilla CS pain-shock (`flVelModifier`) cleanly without fighting the engine.
  - Knockback calculation formula on Human → Zombie bullet/blast damage:
    ```
    force = base_scale
          * weapon_kb[weapon_id]
          * (damage / reference_damage)
          * hitgroup_mult[m_LastHitGroup]        // head > chest/stomach > limbs
          * stance_mult                          // ducking resistance (FL_DUCKING)
          * airborne_mult                        // airborne multiplier (!FL_ONGROUND)
          * distance_falloff(dist)               // linear falloff between min_dist..max_dist
          * reze_stat_get_effective(attacker, REZE_STAT_KNOCKBACK_DEALT)
          * reze_stat_get_effective(victim,   REZE_STAT_KNOCKBACK_TAKEN)
    ```
  - Fires `reze_fw_knockback_pre(victim, attacker, weapon_id, hitgroup, force)`. If not superceded, adds `dir * force` (+ configurable `z_boost`, clamped to `max_velocity`) onto `victim`'s `var_velocity`.
  - Applies `REZE_STAT_DAMAGE_DEALT` and `REZE_STAT_DAMAGE_TAKEN` multipliers in `RG_CBasePlayer_TakeDamage` (`PRE`) via `SetHookChainArg(4, ATYPE_FLOAT, scaled_dmg)`.
- **Infection Mechanics**:
  - On Zombie → Human melee damage (`RG_CBasePlayer_TakeDamage` PRE):
    - Respects anti-re-infection grace (`reze_combat_has_infect_grace(victim)`).
    - Supports configurable **Armor Shield** mode (`combat.infection.armor_protects`): absorbs infection hits while `var_armorvalue > 0.0` (depleting armor by configured cost per claw hit + spark/sound feedback) vs **Instant** mode.
    - When infection triggers, calls `reze_infect_player(victim, attacker, REZE_INFECT_CLAW)` and supercedes lethal claw damage (`SetHookChainReturn(ATYPE_INTEGER, 0); return HC_SUPERCEDE;`).
    - If `combat.infection.last_human_kill` is enabled and only 1 human remains, allows lethal kill instead of infection if desired.
  - Dynamic First-Zombie Ratio helper: computes `clamp(round(active_players * ratio), min_first, max_first)` and prevents consecutive first-zombie repeats via per-player last-infected-round tracking.
- **Damage & Assist Tracker**:
  - Tracks `g_flDamageTo[attacker][victim]` and `g_flRoundDamage[attacker]` (reset on `reze_fw_round_start`).
  - On `RG_CBasePlayer_Killed` (POST) or infection, resolves top assister (`reze_combat_get_assister`) and emits `reze_fw_assist`.
- **Pluggable Custom Grenade Registry**:
  - Hooks `RG_ThrowHeGrenade`, `RG_ThrowFlashbang`, `RG_ThrowSmokeGrenade` (`POST`) to tag thrown grenade entities (`var_iuser4 = grenade_id + 1`), attach `TE_BEAMFOLLOW` trail + glow shell, adjust `var_dmgtime` if `fuse_time >= 0.0`, and attach `SetTouch` if `detonate_on_impact` is true.
  - Hooks `RG_CGrenade_ExplodeHeGrenade`, `RG_CGrenade_ExplodeFlashbang`, `RG_CGrenade_ExplodeSmokeGrenade` (`PRE`) to fire `reze_fw_grenade_explode(owner, ent, grenade_id, origin)`. If an addon returns `REZE_SUPERCEDE`, removes the grenade cleanly via `rg_remove_entity(ent)` and suppresses vanilla CS detonation!

### 3.5 `reze_director.sma` (`REZE_LIB_DIRECTOR`)
- **Modules**: `<amxmodx>`, `<reapi>`, `<hamsandwich>`, `<engine>`, `<reze_const>`, `<reze_core>`, `<reze_config>`
- **ZE Map Intelligence**:
  - Hooks map entities cleanly via `RegisterHam`:
    - `Ham_Use` (`POST`) on `"func_button"`: announces button activation (`reze_fw_trigger_activated`) with player name, debounced per entity, and matches map JSON `director.triggers` rules (label, defend duration, stage change, escape win).
    - `Ham_Touch` (`POST`) on `"trigger_once"` / `"trigger_multiple"`: detects checkpoint/escape triggers matching map JSON rules (debounced per round).
    - `Ham_Use` (`POST`) on `"game_text"`: reads `var_message` and auto-parses defend countdown durations (e.g., `"Defend for 25 seconds"`, `"30 sec"`, `"15s"`) using lightweight string scanning (no heavy regex in hot paths!) to automatically drive the synced HUD defend bar on *any* ZE map with zero manual config!
    - `Ham_TakeDamage` (`PRE`/`POST`) & `Ham_Killed` (`POST`) on `"func_breakable"`: tracks registered map bosses (from map JSON or `reze_director_register_boss()`), dynamically scales HP at first activation (`base_hp + alive_humans * hp_per_human`), updates HUD boss bar, and fires `reze_fw_boss_killed`.
  - Dynamic Escape Zones (`reze_director_create_escape_zone`): spawns a `trigger_multiple`-like `info_target` brush box with `SOLID_TRIGGER`, `var_mins`/`var_maxs`, and ReAPI `SetTouch` callback for maps lacking native win triggers (e.g., testing on `de_dust2` or custom maps!).
- **Zero-`AddToFullPack` Semiclip**:
  - Registers `RH_SV_AllowPhysent` (`PRE`).
  - When enabled (`director.semiclip.enabled`): if both `entity` and `client` are valid alive players (`1..MaxClients`, `entity != client`) and `g_TeamCache[entity] == g_TeamCache[client]` (configurable for Humans-only or both teams), returns `SetHookChainReturn(ATYPE_BOOL, false); return HC_SUPERCEDE;`.
- **QoL Systems**:
  - **`/unstuck` (`say /unstuck`, `say !unstuck`, `reze_unstuck`)**: Tests candidate radial + vertical offsets around the player's current origin using `engine`'s `trace_hull(vecTry, (flags & FL_DUCKING) ? HULL_HEAD : HULL_HUMAN, id)` (0 = completely free) and teleports safely with a cooldown.
  - **Late-Join Auto-Zombie**: Hooks `RG_CBasePlayer_GetIntoGame` / `RG_HandleMenu_ChooseAppearance` (`POST`); if joined during `REZE_STATE_ACTIVE` after grace window, respawns player as `REZE_TEAM_ZOMBIE` (`REZE_INFECT_LATE_JOIN`).
  - **AFK-to-Zombie**: In `reze_fw_tick_1hz`, compares alive human origin/angles (`var_origin`, `var_v_angle`) against previous sample; after `director.afk_seconds`, converts AFK human to zombie (`REZE_INFECT_AFK`) so rounds never stall on AFK campers.

### 3.6 `reze_economy.sma` (`REZE_LIB_ECONOMY`) & `reze_shop.sma` (`REZE_LIB_SHOP`)
- **`reze_economy.sma`**:
  - Tracks per-player credits, awards credits on:
    - Damage thresholds (e.g. every `500` damage dealt via `reze_fw_damage_dealt`)
    - Infection (`reze_fw_infect_post`)
    - Assist (`reze_fw_assist`)
    - Escape win (`reze_fw_round_end` / `reze_fw_escape_triggered`)
    - Trigger activation (`reze_fw_trigger_activated`)
  - Persistence: On `client_authorized`, fires `reze_fw_econ_load_pre(id, authid)`. If not superceded, loads from `nvault` (`reze_economy`). On `client_disconnected` and `reze_fw_round_end`, fires `reze_fw_econ_save_pre(id, authid, credits)`; if not superceded, writes to `nvault`. Bots use in-memory balances (skipped for vault writes).
- **`reze_shop.sma`**:
  - Registry of Extra Items and Active Skills (`reze_shop_register_item`).
  - Applies JSON overrides from `configs/reze/shop.json` (cost, cooldown, limits, enabled) on registration and `reze_fw_config_reloaded`.
  - Enforces team/role mask, round state, admin flags, per-player cooldown, per-player round/map limits, global round limits, and credit affordability.
  - Unified paginated AMXX `newmenus` UI (`say /shop`, `say /buy`, `say /zshop`, `reze_shop`) + instant chat quick-buy (`say /buy <key>`).

### 3.7 `reze_hud.sma` (`REZE_LIB_HUD`) & `reze_admin.sma`
- **`reze_hud.sma`**:
  - Driven exclusively by `reze_fw_tick_1hz` (plus immediate push on countdown tick / defend start / boss hit throttled to `0.2s` max) using AMXX `CreateHudSyncObj()` + `ShowSyncHudMsg()` and `set_dhudmessage()`/`show_dhudmessage()` for high-impact banners.
  - Displays:
    - Player status HUD (Role/Class, HP, Armor, Credits, Round Mode, Alive H/Z counts) — toggleable per player via `/hud`.
    - Synced Defend Timer bar (`[ DEFEND GATE: 18s ]` + progress bar).
    - Boss HP Bar (`[ BOSS: TYRANT | 14,200 / 20,000 ]`).
    - Damage indicator & spectator target info.
- **`reze_admin.sma`**:
  - Admin console commands (respecting AMXX admin flags from config, default `ADMIN_SLAY` / `ADMIN_CFG`):
    - `reze_infect <target>` — Infect target player (`REZE_INFECT_ADMIN`)
    - `reze_human <target>` — Humanize target player (`REZE_HUMAN_ADMIN`)
    - `reze_respawn <target> [human|zombie]` — Respawn player
    - `reze_mode <mode_key>` — Force next round mode (or list modes)
    - `reze_reload` — Live-reload cascading JSON config (`reze_cfg_reload()`)
    - `reze_status` — Print full engine diagnostics (state, mode, round, player counts, stage, active defend/boss, config revision)
    - `reze_entdump [classname]` — Inspect map entities (`func_button`, `trigger_*`, `game_text`, `func_breakable`) with targetnames, origins, and messages for rapid map JSON authoring!
  - Paginated Admin Menu (`reze_admin`, `say /zeadmin`).

### 3.8 Official Showcase Addons (`legacy/amxx/addons/`)
1. **`reze_addon_rounds.sma`**: Registers 4 distinct round modes via `reze_register_mode()`:
   - `classic` — Classic Escape (dynamic First-Zombie ratio, respawn enabled)
   - `multi` — Multi-Infection (higher initial zombie ratio, intense push)
   - `nemesis` — Nemesis Chase (1 high-HP Boss Zombie with enhanced speed/KB resist, no respawn)
   - `swarm` — Swarm (50/50 Human vs Zombie split, no infection spread — pure kill battle, no respawn)
2. **`reze_addon_grenades.sma`**: Registers 4 custom grenades via `reze_grenade_register()` + shop entries via `reze_shop_register_item()`:
   - `napalm` (`REZE_GRENADE_HE`): AoE burn DoT + fire visual (`TE_SPRITE` / `TE_DLIGHT`) + brief slow modifier
   - `frost` (`REZE_GRENADE_FLASH`): AoE freeze (`REZE_MOD_OVERRIDE` speed `0.0` for 3.0s) + icy render glow + shatter effect (`TE_BEAMCYLINDER`)
   - `flare` (`REZE_GRENADE_SMOKE`): Persistent dynamic light entity (`TE_DLIGHT` on 10Hz/think) illuminating dark ZE corridors
   - `infect_bomb` (`REZE_GRENADE_HE`, zombie-only): AoE infection grenade (`REZE_INFECT_GRENADE`, respects grace/armor/pre-forward)
3. **`reze_addon_weapons.sma`**:
   - Clean Human Loadout Menu (`/guns`, auto-opened on human spawn) built from `configs/reze/weapons.json` (Primary + Secondary + Grenades).
   - Remembers last selection + "Auto-Rebuy" toggle (`reze_weapons_remember`).
   - Infinite backpack ammo (`RG_CBasePlayerWeapon_DefaultReload` POST / `rg_set_user_bpammo`) so humans never run dry during long ZE holds.
4. **`reze_addon_leader.sma`**:
   - Human Leader voting (`/leader`, `/vl`) + admin assignment via `reze_director_set_leader()`.
   - Leader menu (`/lmenu`): toggle visible beacon ring (`TE_BEAMCYLINDER` on 1Hz tick), place world Defend/Fall-Back/Follow ping markers (`TE_BEAMCYLINDER` + DHUD callout), and broadcast team defend callouts.

---

## 4. Verified ReAPI 5.29 / ReHLDS 3.15 / AMXX 1.10 API Surface

Every hook, member, entvar, and native listed below has been directly verified against the installed headers in `hlds/cstrike/addons/amxmodx/scripting/include/`.

### 4.1 Verified ReAPI Engine Hooks (`reapi_engine_const.inc`)
| Hook Constant | Signature | Used By | Purpose |
|---|---|---|---|
| `RH_SV_AllowPhysent` | `(const entity, const client) -> bool` | `reze_director` | Zero-`AddToFullPack` teammate semiclip (`ATYPE_BOOL`, `false`, `HC_SUPERCEDE`) |

### 4.2 Verified ReAPI GameDLL Hooks (`reapi_gamedll_const.inc`)
| Hook Constant | Signature | Used By | Purpose |
|---|---|---|---|
| `RG_CSGameRules_RestartRound` | `()` | `reze_core` | New round start, reset per-round state, transition to Countdown |
| `RG_CSGameRules_CheckWinConditions` | `()` | `reze_core` | Override vanilla CS win checks with ReZE win logic |
| `RG_RoundEnd` | `(WinStatus:status, ScenarioEventEndRound:event, Float:tmDelay)` | `reze_core` | Detect round end & timer expiry (`IsRoundExpireEvent(event)`) |
| `RG_CSGameRules_FPlayerCanRespawn` | `(const index) -> bool` | `reze_core` | Control respawn eligibility |
| `RG_CSGameRules_CanHavePlayerItem` | `(const index, const item) -> bool` | `reze_classes` | Prevent zombies from picking up human firearms |
| `RG_CBasePlayer_Spawn` | `(const this)` | `reze_core` | Initialize spawned player state & fire `reze_fw_player_spawn_post` |
| `RG_CBasePlayer_Killed` | `(const this, pevAttacker, iGib)` | `reze_core`, `reze_combat` | Update alive counts, zombie auto-respawn queue, assist & kill rewards |
| `RG_CBasePlayer_ResetMaxSpeed` | `(const this)` | `reze_classes` | Enforce effective composed `REZE_STAT_SPEED` via `var_maxspeed` |
| `RG_CBasePlayer_TraceAttack` | `(const this, pevAttacker, Float:flDamage, Float:vecDir[3], tracehandle, bitsDamageType)` | `reze_combat` | Capture shot direction vector for directional Knockback v2 |
| `RG_CBasePlayer_TakeDamage` | `(const this, pevInflictor, pevAttacker, Float:flDamage, bitsDamageType)` | `reze_combat` | Apply damage modifiers, Knockback v2, zombie claw infection & armor shield |
| `RG_CBasePlayer_TakeDamageImpulse` | `(const this, attacker, Float:flKnockbackForce, Float:flVelModifier)` | `reze_combat` | Control vanilla CS pain-shock (`flVelModifier`) cleanly |
| `RG_CBasePlayer_GetIntoGame` | `(const this) -> bool` | `reze_director` | Detect late-joining players for Auto-Zombie |
| `RG_CBasePlayer_HasRestrictItem` | `(const this, ItemID:item, ItemRestType:type) -> bool` | `reze_classes`, `reze_addon_weapons` | Restrict disallowed buys/pickups |
| `RG_CBasePlayerWeapon_DefaultDeploy` | `(const this, szViewModel[], szWeaponModel[], iAnim, szAnimExt[], skiplocal)` | `reze_classes` | Apply zombie claw `v_`/`p_` models cleanly |
| `RG_CBasePlayerWeapon_DefaultReload` | `(const this, iClipSize, iAnim, Float:fDelay)` | `reze_addon_weapons` | Refill backpack ammo for infinite BP ammo |
| `RG_ThrowHeGrenade` | `(const index, Float:vecStart[3], Float:vecVelocity[3], Float:time, const team, const usEvent)` | `reze_combat` | Tag custom HE grenades (Napalm, Infect Bomb) |
| `RG_ThrowFlashbang` | `(const index, Float:vecStart[3], Float:vecVelocity[3], Float:time)` | `reze_combat` | Tag custom Flashbang grenades (Frost) |
| `RG_ThrowSmokeGrenade` | `(const index, Float:vecStart[3], Float:vecVelocity[3], Float:time, const usEvent)` | `reze_combat` | Tag custom Smoke grenades (Flare) |
| `RG_CGrenade_ExplodeHeGrenade` | `(const this, tracehandle, const bitsDamageType)` | `reze_combat` | Fire `reze_fw_grenade_explode` & optionally supercede default explosion |
| `RG_CGrenade_ExplodeFlashbang` | `(const this, tracehandle, const bitsDamageType)` | `reze_combat` | Fire `reze_fw_grenade_explode` & optionally supercede flash blind |
| `RG_CGrenade_ExplodeSmokeGrenade` | `(const this)` | `reze_combat` | Fire `reze_fw_grenade_explode` & optionally supercede smoke cloud |
| `RG_CBasePlayer_Blind` | `(const this, Float:flUntilTime, Float:flHoldTime, Float:flFadeTime, iAlpha)` | `reze_combat` | Prevent accidental team-flash when Flashbang slot is Frost |

### 4.3 Entity Hooks Not in ReAPI 5.29 (Minimal HamSandwich in `reze_director.sma` ONLY)
ReAPI 5.29 does **not** expose `CBaseButton`, `CBaseTrigger`, `CGameText`, or `CBreakable` hookchains (`RG_CBaseButton_*` does not exist). Therefore `reze_director.sma` uses minimal class-level Ham hooks:
- `RegisterHam(Ham_Use, "func_button", "Ham_ButtonUse_Post", 1)`
- `RegisterHam(Ham_Use, "game_text", "Ham_GameTextUse_Post", 1)`
- `RegisterHam(Ham_Touch, "trigger_once", "Ham_TriggerTouch_Post", 1)`
- `RegisterHam(Ham_Touch, "trigger_multiple", "Ham_TriggerTouch_Post", 1)`
- `RegisterHam(Ham_TakeDamage, "func_breakable", "Ham_BreakableDamage_Post", 1)`
- `RegisterHam(Ham_Killed, "func_breakable", "Ham_BreakableKilled_Post", 1)`

For entities created by ReZE itself (escape trigger boxes, flare lights), ReAPI's native `SetThink`, `SetTouch`, and `SetUse` are used directly.

### 4.4 Verified ReAPI Members, EntVars & Natives
- **CSGameRules Members**: `m_bCompleteReset`, `m_bGameStarted`, `m_bRoundTerminating`, `m_iTotalRoundsPlayed`, `m_iRoundWinStatus`, `m_bFreezePeriod`, `m_fRoundStartTime`, `m_iRoundTimeSecs`.
- **CBasePlayer / CBaseMonster / CBasePlayerItem / CBasePlayerWeapon Members**: `m_iTeam`, `m_iKevlar`, `m_iModelName`, `m_LastHitGroup`, `m_flVelocityModifier`, `m_pActiveItem`, `m_rgpPlayerItems`, `m_rgAmmo`, `m_bHasNightVision`, `m_bNightVisionOn`, `m_iJoiningState`, `m_pPlayer`, `m_iId`, `m_Weapon_iClip`, `m_Weapon_iPrimaryAmmoType`.
- **EntVars**: `var_classname`, `var_target`, `var_targetname`, `var_message`, `var_origin`, `var_velocity`, `var_v_angle`, `var_angles`, `var_mins`, `var_maxs`, `var_absmin`, `var_absmax`, `var_solid`, `var_movetype`, `var_flags`, `var_health`, `var_max_health`, `var_armorvalue`, `var_maxspeed`, `var_gravity`, `var_viewmodel`, `var_weaponmodel`, `var_rendermode`, `var_renderamt`, `var_rendercolor`, `var_renderfx`, `var_effects`, `var_owner`, `var_dmgtime`, `var_nextthink`, `var_iuser4`, `var_fuser1`, `var_frags`, `var_deadflag`, `var_takedamage`.
- **ReAPI Natives**: `rg_set_user_team`, `rg_set_user_model`, `rg_reset_user_model`, `rg_round_respawn`, `rg_round_end`, `rg_reset_maxspeed`, `rg_give_item`, `rg_remove_all_items`, `rg_remove_items_by_slot`, `rg_remove_item`, `rg_set_user_bpammo`, `rg_get_user_bpammo`, `rg_set_user_armor`, `rg_get_user_armor`, `rg_get_weapon_info`, `rg_dmg_radius`, `rg_create_entity`, `rg_find_ent_by_class`, `rg_remove_entity`, `rg_send_death_message`, `rg_send_audio`, `rg_send_bartime`, `rh_emit_sound2`, `rh_get_realtime`, `rh_get_mapname`, `SetThink`, `SetTouch`, `SetUse`, `FClassnameIs`, `is_nullent`, `is_entity`.
- **AMXX 1.10 Built-ins**: `json_parse`, `json_object_get_*`, `json_object_has_value`, `json_object_get_count`, `json_object_get_name`, `json_array_*`, `json_deep_copy`, `json_free`, `CreateMultiForward`, `ExecuteForward`, `PrepareArray`, `register_native`, `register_library`, `LibraryExists`, `get_players_ex`, `set_task_ex`, `client_print_color`, `CreateHudSyncObj`, `ShowSyncHudMsg`, `set_dhudmessage`, `show_dhudmessage`, `message_begin_f`, `write_coord_f`, `nvault_open/lookup/set/close`.

---

## 5. Public SDK Reference (`legacy/amxx/include/`)

Include `<reze>` to import the entire SDK, or include individual module headers directly.

| Header | Contents |
|---|---|
| `reze_const.inc` | Version & library macros, `REZE_CONTINUE/HANDLED/SUPERCEDE`, enums `RezeGameState`, `RezeTeam`, `RezeRole`, `RezeWinReason`, `RezeInfectReason`, `RezeHumanReason`, `RezeStatType`, `RezeModOp`, `RezeGrenadeSlot`, `RezeShopCategory`, `RezeShopTeamMask`, `RezeCreditReason`, helper stocks `reze_is_valid_player()`, `reze_has_module()` |
| `reze_core.inc` | Game state & alive count queries, `reze_end_round`, team/role queries, `reze_infect_player`, `reze_humanize_player`, `reze_set_player_role`, `reze_respawn_player`, Round Mode registry (`reze_register_mode`..), `reze_perf_*` profiler, and core lifecycle/tick forwards |
| `reze_config.inc` | Dot-notation cascading JSON lookups (`reze_cfg_has`, `get_int`, `get_float`, `get_bool`, `get_string`, `get_json`), `reze_cfg_reload`, `reze_cfg_get_revision`, `reze_fw_config_reloaded` |
| `reze_classes.inc` | Class registration & queries (`reze_class_*`), batched model queue (`reze_model_queue_set/reset`), Composable Stat Modifiers (`reze_stat_add_modifier`, `remove`, `clear_source`, `clear_all`, `has`, `get_effective`, `recompute`), class/stat forwards |
| `reze_combat.inc` | Knockback v2 (`reze_combat_get/set_weapon_kb`, `apply_knockback`), damage & assist queries (`get_round_damage`, `get_damage_to`, `get_top_damager`, `get_assister`), infect grace (`has/set_infect_grace`), Custom Grenade registry (`reze_grenade_*`), combat/grenade forwards |
| `reze_director.inc` | Defend timer (`start/stop/is/get_defend_*`), trigger callouts, stage tracker, boss tracker (`register/clear/get_active_boss`), escape zones & `trigger_escape`, leader API, `unstuck_player`, semiclip toggle, AFK time, director forwards |
| `reze_economy.inc` | Credit balance & transactions (`get/set/add/can_afford/take_credits`), persistence (`is_loaded`, `save_player`, `save_all`), currency name, credit & pluggable storage forwards (`reze_fw_econ_load_pre`, `reze_fw_econ_save_pre`) |
| `reze_shop.inc` | Extra Item / Active Skill registry (`reze_shop_register_item`..), dynamic cost/enable toggles, cooldown & purchase queries, `reze_shop_buy_item`, `reze_shop_open_menu`, `reze_fw_shop_buy_pre/post` |
| `reze.inc` | Umbrella header including all 8 headers above |

### Example: Creating a Third-Party Skill Addon in ~35 Lines

```pawn
#include <amxmodx>
#include <reze>

new g_iItemAdrenaline;

public plugin_init()
{
    register_plugin("ReZE Addon: Adrenaline", "1.0", "Author");
    g_iItemAdrenaline = reze_shop_register_item(
        "adrenaline", "Adrenaline Shot", "+35% speed for 5s",
        15, REZE_SHOP_TEAM_HUMAN, REZE_SHOP_SKILL, 30.0, 2
    );
}

public reze_fw_shop_buy_post(id, item_id, cost)
{
    if (item_id != g_iItemAdrenaline)
        return;

    // Composes safely with class speed, frost slow, or any other buff!
    reze_stat_add_modifier(id, REZE_STAT_SPEED, "adrenaline", REZE_MOD_MUL, 1.35, 5.0);
    client_print_color(id, print_team_default, "^4[ReZE]^1 Adrenaline active for 5s!");
}
```

---

## 6. JSON Configuration Schema (`configs/reze/`)

```
configs/reze/
├── core.json                  # Base engine settings (timers, combat, director, economy, hud)
├── classes.json               # Human, Zombie, First-Zombie, Boss, Hero class definitions
├── weapons.json               # Human loadout menu weapons & per-weapon Knockback v2 powers
├── shop.json                  # Optional price/cooldown/limit/enabled overrides by item key
└── maps/
    ├── prefixes/
    │   ├── ze.json            # Default overrides for all ze_* maps
    │   └── de.json            # Dev/testing overrides for de_* maps (e.g. de_dust2)
    └── de_dust2.json          # Example map-specific config (escape zone, defend timers)
```

---

## 7. Performance & Reliability Guardrails

- **No `PreThink` / `PostThink` / `AddToFullPack` loops** in any ReZE module.
- **No `json_parse()` or `reze_cfg_get_*()` inside damage/knockback/physent hooks** — cache config primitives on `reze_fw_config_reloaded`.
- **Safe Model Fallback**: Before calling `precache_model()` on custom class models, verify `file_exists()` so missing custom assets log a clean warning and fall back to default CS models instead of crashing HLDS.
- **Zero Memory Leaks**: Every `JSON:` handle returned by `reze_cfg_get_json()`, every `Trie`, `Array`, and `nvault` handle is freed on reload / `plugin_end()`.
- **Continuous Verification**: All plugins compile with `-d2` and zero warnings, and pass automated server tests (`tests/run_server_test.sh`) asserting zero AMXX runtime errors, zero bad loads, and zero `amx_perflog_ms 1.0` violations.
