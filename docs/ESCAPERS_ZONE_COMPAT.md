# Escapers-Zone Zombie Escape Compatibility Guide

ReZE Native includes a first-class bidirectional compatibility bridge for third-party **Escapers-Zone Zombie Escape** AMX Mod X plugins:

- **Extra Items** (`https://escapers-zone.net/viewforum.php?f=32`) — custom weapons (AK-47 Paladin, Janus-I/3, M4A1 Dark Knight, Balrog-I/XI, Salamander, Plasma Gun, Coil MG, etc.), gadgets (Laser Sentry, Cube Shield, Helicopter Beacon, Human Shield, Antidote, Infection Bomb, Bomb Jump), and utility items (Buy XP).
- **Extra Gameplay** (`https://escapers-zone.net/viewforum.php?f=30`) — custom Human & Zombie classes, VIP systems, Daily Rewards, Costumes, Knockback/Damage Control, Health Bar / Beacon / Flashlight effects, Auto Round Terminator, Rescue Button Messages, Zombie HP Regeneration, and custom Gamemodes.

Built for **dual-generation compatibility** so both **Escapers-Zone Zombie Escape Rebuild 1.x** ([`z0h1r-LK/Zombie_Escape`](https://github.com/z0h1r-LK/Zombie_Escape)) and **Classic Zombie Escape 1.x** (`zombie_escape.inc` + `cs_weap_models_api.inc`) plugins run simultaneously on the same ReZE server without any shims or recompilation.

---

## Architecture

```text
Third-party Escapers-Zone .amxx plugins (AMX Mod X 1.9 / 1.10 + ReAPI)
        │  ze_* natives / x_* XVars / ze_* forwards
        ▼
addons/amxmodx/modules/reze_ez_amxx_i386.so    (C++20 AMXX Module ABI v4)
        │  synchronous same-process C ABI (Reze_GetEzCompatHost)
        ▼
addons/reze/dlls/reze_mm_i386.so               (ReZE Native Metamod-R host)
        │  reze.ezCompat QuickJS-ng bindings + native DefaultDeploy model hook
        ▼
addons/reze/scripts/addons/ez_compat.js        (ReZE shop/classes/core/economy/grenades/HUD)
```

- **Zero overhead on standalone zero-AMXX servers**: when `reze_ez_amxx_i386.so` is not loaded, forward dispatch and XVar syncing short-circuit immediately.
- **Unified player experience**:
  - Extra Items registered with `ze_item_register` / `ze_item_register_ex` / `ze_register_item` automatically appear inside ReZE's `/shop` and `/items` menus, respecting `ze_select_item_pre`, `ze_item_add_text`, level requirements, per-round/global limits, and ReZE Ammo Points.
  - Coins (`ze_get_user_coins` / `ze_set_user_coins`) synchronize directly with ReZE Ammo Points (`modules/economy.js`).
  - XP & Levels (`ze_get_user_xp`, `ze_set_user_xp`, `ze_get_user_level`, `ze_set_user_level`, `ze_get_user_maxxp`, `ze_get_user_rank`) synchronize directly with ReZE's progressive XP/level system.
  - Custom weapon `v_*` / `p_*` models (`ze_set_user_view_model`, `ze_set_user_weap_model`, `ze_remove_user_*`) apply natively inside ReZE's `CBasePlayerWeapon_DefaultDeploy` hook.
  - Custom Human & Zombie classes (`ze_hclass_register`, `ze_zclass_register`) register into ReZE's class system (`/hclass` and `/zclass`, plus `ze_hclass_show_menu` / `ze_zclass_show_menu`).
  - Hot-reload safe: `reze_js_reload` preserves all registered Escapers-Zone items, classes, gamemodes, ambience tracks, and weapon model overrides.

---

## Setup Instructions

1. **Run Metamod in coexistence mode** (`configs/plugins-metamod-coexistence.ini`):
   ```ini
   linux addons/reze/dlls/reze_mm_i386.so
   linux addons/amxmodx/dlls/amxmodx_mm_i386.so
   ```
   `reze_mm_i386.so` MUST be listed first so ReZE Native initializes before AMX Mod X. Do **not** load Escapers-Zone's own `ze_core.amxx`, `ze_items_manager.amxx`, `ze_coins_system.amxx`, `ze_class_human.amxx`, `ze_class_zombie.amxx`, `ze_gamemodes.amxx`, or `ze_weap_models_api.amxx` — ReZE provides all of those natively through `reze_ez_amxx_i386.so`.

2. **Build and deploy**:
   ```bash
   ./scripts/deploy.sh --build-native --clean
   ```
   When `hlds/cstrike/addons/amxmodx/` is present, `deploy.sh` automatically:
   - Installs `reze_ez_amxx_i386.so` to `addons/amxmodx/modules/`.
   - Ensures `reze_ez` is listed in `addons/amxmodx/configs/modules.ini`.
   - Copies `configs/amxx/reze_ez_xvars.sma` to `addons/amxmodx/scripting/` and compiles it to `addons/amxmodx/plugins/reze_ez_xvars.amxx` when `amxxpc` is available.

3. **Optional XVar bridge plugin** (only needed for plugins using `get_xvar_id("x_...")`):
   Add `reze_ez_xvars.amxx` near the top of `addons/amxmodx/configs/plugins.ini`, above your third-party Escapers-Zone plugins.

4. **Install your Escapers-Zone plugins**:
   Compile your `.sma` files with AMXX 1.9/1.10 + ReAPI + the Escapers-Zone `.inc` headers from `z0h1r-LK/Zombie_Escape/scripting/include/`, drop the resulting `.amxx` files into `addons/amxmodx/plugins/`, and list them in `addons/amxmodx/configs/plugins.ini`.

   Two reference extra items — **Laser Minigun** (Classic ZE 1.x, `ze_extra_vip_laser_minigun.amxx`) and **M4A1 Dark Knight** (Rebuild 1.x, `ze_extra_buffm4.amxx`) — are also integrated into the ReZE asset pipeline (`./scripts/install.sh --with-amxx`, `python3 scripts/install_assets.py install-ez-items`, and `./scripts/install.sh --pack-assets`).

---

## Configuration (`configs/reze/core.json`)

```json
"ez_compat": {
  "enabled": true,
  "sync_coins_to_credits": true,
  "sync_levels_to_economy": true,
  "expose_items_in_shop": true,
  "ranks": [
    { "min_level": 1, "name": "Survivor" },
    { "min_level": 5, "name": "Runner" },
    { "min_level": 10, "name": "Escaper" },
    { "min_level": 20, "name": "Veteran" },
    { "min_level": 35, "name": "Elite" },
    { "min_level": 50, "name": "Legend" }
  ]
}
```

- `enabled`: Master switch for Escapers-Zone native/forward handling.
- `sync_coins_to_credits`: Maps `ze_get_user_coins` / `ze_set_user_coins` to ReZE Ammo Points (`false` keeps an isolated local coin counter).
- `sync_levels_to_economy`: Maps `ze_*_xp` / `ze_*_level` to ReZE Economy XP & Levels (`false` keeps isolated local counters).
- `expose_items_in_shop`: Automatically surfaces registered Escapers-Zone extra items inside ReZE's `/shop` and `/items` menus.
- `ranks`: Threshold table used by `ze_get_user_rank`.

---

## Supported API Coverage

### Libraries (21 — `LibraryExists(..., LibType_Library)`)
`ze_core`, `ze_items_manager`, `ze_coins_system`, `ze_levels`, `ze_class_human`, `ze_class_zombie`, `ze_class_nemesis`, `ze_class_survivor`, `ze_gamemodes`, `ze_weap_models_api`, `ze_weapons_menu`, `ze_resources`, `ze_kb_system`, `ze_hud_info`, `ze_frost`, `ze_fire`, `zombie_escape`, `cs_weap_models_api`, `ze_vip`, `ze_multijump`, `ze_parachute`.

### Natives (185+)
- **Core (`ze_core.inc`)**: `ze_is_user_zombie`, `ze_is_user_zombie_ex`, `ze_set_user_human`, `ze_set_user_zombie`, `ze_force_set_user_human`, `ze_force_set_user_zombie`, `ze_is_last_human`, `ze_is_last_zombie`, `ze_set_user_speed`, `ze_reset_user_speed`, `ze_round_end`, `ze_is_zombie_frozen` (0-arg Rebuild global check & 1-arg Classic per-player check), `ze_is_game_started`, `ze_get_humans_number`, `ze_get_zombies_number`.
- **Extra Items (`ze_items_manager.inc`)**: `ze_item_register`, `ze_register_item`, `ze_item_register_ex`, `ze_item_get_name`, `ze_item_get_cost`, `ze_item_get_limit`, `ze_item_get_level`, `ze_item_get_glimit`, `ze_item_get_num_pur`, `ze_item_get_index`, `ze_item_add_text`, `ze_item_force_buy`, `ze_item_is_valid`, `ze_item_set_name`, `ze_item_set_cost`, `ze_item_set_limit`, `ze_item_set_level`, `ze_item_set_glimit`, `ze_item_set_num_pur`, `ze_item_show_menu`.
- **Coins (`ze_core.inc`)**: `ze_get_user_coins`, `ze_set_user_coins`, `ze_show_coins_message`.
- **Levels & XP (`ze_levels.inc`)**: `ze_get_user_xp`, `ze_set_user_xp`, `ze_get_user_level`, `ze_set_user_level`, `ze_get_user_maxxp`, `ze_set_user_maxxp`, `ze_get_user_rank`.
- **Human Classes (`ze_class_human.inc`)**: all 26 `ze_hclass_*` natives (including `ze_hclass_set_armor`).
- **Zombie Classes (`ze_class_zombie.inc`)**: all 25 `ze_zclass_*` natives.
- **Nemesis & Survivor (`ze_class_nemesis.inc`, `ze_class_survivor.inc`)**: `ze_is/set/remove_user_nemesis`, `ze_is/set/remove_user_survivor`.
- **Gamemodes (`ze_gamemodes.inc`)**: all 10 `ze_gamemode_*` natives.
- **Weapon Models (`ze_weap_models_api.inc` & `cs_weap_models_api.inc`)**: `ze_set_user_view_model`, `ze_set_user_weap_model`, `ze_remove_user_view_model`, `ze_remove_user_weap_model`, `cs_set_player_view_model`, `cs_set_player_weap_model`, `cs_reset_player_view_model`, `cs_reset_player_weap_model`.
- **Weapons Menu (`ze_weapons_menu.inc`)**: `ze_auto_buy_enabled`, `ze_set_auto_buy`, `ze_show_weapons_menu`.
- **Frost & Fire (`ze_core.inc`)**: `ze_user_in_frost`, `ze_set_user_frost`, `ze_set_user_frost_ex`, `ze_user_in_fire`, `ze_set_user_fire`, `ze_set_user_fire_ex`.
- **Knockback, Frags, HUD & Resources (`ze_core.inc`)**: `ze_get_zombie_knockback`, `ze_set_zombie_knockback`, `ze_add_user_frags`, `ze_add_user_deaths`, `ze_hud_info_set`, `ze_res_ambience_register`, `ze_res_ambience_play`, `ze_res_ambx_register`, `ze_res_ambx_play`, `ze_res_menu_sound`.
- **Classic Zombie Escape 1.x (`zombie_escape.inc`)**: `ze_get_round_number`, `ze_set_human_speed_factor`, `ze_reset_human_speed`, `ze_set_zombie_speed`, `ze_reset_zombie_speed`, `ze_get_user_knockback`, `ze_set_user_knockback`, `ze_reset_user_knockback`, `ze_set_user_gravity`, `ze_reset_user_gravity`, `ze_remove_zombie_freeze_msg`, `ze_get_escape_coins`, `ze_set_escape_coins`, `ze_get_escape_leader_id`, `ze_stop_mod_rendering`, `ze_set_fire_grenade`, `ze_zombie_in_fire`, `ze_set_frost_grenade`, `ze_zombie_in_forst`, `ze_zombie_in_frost`, `ze_zombie_in_madness`, `ze_show_items_menu`, `ze_force_buy_item`, `ze_get_item_id`, `ze_get_item_cost`, `ze_add_text_to_item`, `ze_get_item_limit`, `ze_get_item_global_limit`, `ze_is_valid_itemid`, `ze_get_item_name`, `ze_set_item_level`, `ze_get_item_level`, `ze_set_item_vip`, `ze_get_item_vip`, `ze_show_weapon_menu`, `ze_is_auto_buy_enabled`, `ze_disable_auto_buy`, `ze_set_starting_sounds`, `ze_is_starting_sounds_enabled`, `ze_set_ambiance_sounds`, `ze_is_ambiance_sounds_enabled`.

### Forwards (36)
**Rebuild 1.x (32):** `ze_game_started_pre`, `ze_game_started`, `ze_user_humanized_pre`, `ze_user_humanized`, `ze_user_infected_pre`, `ze_user_infected`, `ze_user_infected_ex`, `ze_user_spawn_post`, `ze_user_killed_post`, `ze_user_last_human`, `ze_user_last_zombie`, `ze_user_authorized`, `ze_user_namechanged`, `ze_user_disconnected`, `ze_roundend`, `ze_frost_freeze_start`, `ze_frost_freeze_end`, `ze_fire_burn_start`, `ze_fire_burn_end`, `ze_res_fw_zombie_sound`, `ze_zombie_appear`, `ze_zombie_release`, `ze_grenade_exploded`, `ze_take_knockback`, `ze_select_item_pre`, `ze_select_item_post`, `ze_select_hclass_pre`, `ze_select_hclass_post`, `ze_select_zclass_pre`, `ze_select_zclass_post`, `ze_gamemode_chosen_pre`, `ze_gamemode_chosen`.

**Classic ZE 1.x (4):** `ze_fire_pre`, `ze_frost_pre`, `ze_frost_unfreeze`, `ze_player_disconnect`.

### XVars (`reze_ez_xvars.amxx`)
`x_iRoundNum`, `x_iRoundTime`, `x_bFixSpawn`, `x_bGameStarted`, `x_bGameChosen`, `x_bRespawnAsZombie`, `x_bUpdateAvailable`, `x_bBlockInfectEff`, `x_i3DSkyEnt`, `x_bFreezeZombie`, `x_bWeaponsDisabled`, `x_iMaxItems`, `x_bItemsDisabled`, `x_iNumGames`.
