# Escapers-Zone Compatibility Guide

`reze_ez_amxx_i386.so` provides bidirectional AMX Mod X compatibility for third-party **Escapers-Zone Zombie Escape** Extra Items and Extra Gameplay `.amxx` plugins. Both **Classic Zombie Escape 1.x** (`zombie_escape.inc` + `cs_weap_models_api.inc`) and **ZE Rebuild 1.x** ([`z0h1r-LK/Zombie_Escape`](https://github.com/z0h1r-LK/Zombie_Escape)) run simultaneously without `.sma` rewrites.

> [!NOTE]
> **Optional legacy migration bridge:** ReZE is an independent standalone C++20 + ES2023 Zombie Escape engine—not an Escapers-Zone fork. `reze_ez_amxx_i386.so` is an optional bridge for servers transitioning from legacy AMXX plugins and adds zero overhead when omitted.

---

## Architecture

```text
Third-party Escapers-Zone .amxx plugins (AMX Mod X 1.9 / 1.10 + ReAPI)
        │  ze_* natives / x_* XVars / ze_* forwards
        ▼
addons/amxmodx/modules/reze_ez_amxx_i386.so    (C++20 AMXX Module ABI v4)
        │  same-process C ABI (Reze_GetEzCompatHost)
        ▼
addons/reze/dlls/reze_mm_i386.so               (ReZE Native Metamod-R host)
        │  reze.ezCompat QuickJS-ng bindings + DefaultDeploy model hook
        ▼
addons/reze/scripts/addons/ez_compat.js        (shop, classes, economy, HUD)
```

- **Zero standalone overhead:** When `reze_ez_amxx_i386.so` is absent, forward dispatch and XVar sync short-circuit.
- **Unified state:** Registered extra items appear in `/shop` and `/items`; coins sync to Ammo Points; XP/levels sync to ReZE Economy; `v_*`/`p_*` models apply in `CBasePlayerWeapon_DefaultDeploy`; custom classes appear in `/hclass` and `/zclass`.
- **Hot-reload safe:** `reze_js_reload` preserves registered items, classes, gamemodes, ambience tracks, weapon model overrides, and per-player JS-side state (local coins/XP/levels/max-XP override, knockback, speed bonus/factor, current/next human and zombie classes, nemesis/survivor flags, rendering override, starting/ambience sound toggles, VIP flags, multijump/parachute flags, last name, and join time). Looping ambience timers are cleared on reload teardown and listeners/native handlers are re-installed cleanly.

---

## Setup

1. **Enable coexistence mode** in `hlds/cstrike/addons/metamod/plugins.ini` (`configs/plugins-metamod-coexistence.ini`):
   ```ini
   linux addons/reze/dlls/reze_mm_i386.so
   linux addons/amxmodx/dlls/amxmodx_mm_i386.so
   ```
   Load `reze_mm_i386.so` first. Do **not** load Escapers-Zone's `ze_core.amxx`, `ze_items_manager.amxx`, `ze_coins_system.amxx`, `ze_class_human.amxx`, `ze_class_zombie.amxx`, `ze_gamemodes.amxx`, or `ze_weap_models_api.amxx`.
2. **Build and deploy:**
   ```bash
   ./scripts/deploy.sh --build-native --clean
   ```
   When `hlds/cstrike/addons/amxmodx/` exists, `deploy.sh` installs `reze_ez_amxx_i386.so`, adds `reze_ez` to `modules.ini`, and compiles `configs/amxx/reze_ez_xvars.sma` into `reze_ez_xvars.amxx` (if `amxxpc` is available).
3. **Optional XVar bridge:** For plugins using `get_xvar_id("x_...")`, list `reze_ez_xvars.amxx` near the top of `addons/amxmodx/configs/plugins.ini`. Tarball/SFTP installs ship the source at `configs/amxx/reze_ez_xvars.sma` (compile it on your host or staging box with `amxxpc`):
   ```bash
   ./addons/amxmodx/scripting/amxxpc \
     -iaddons/amxmodx/scripting/include \
     configs/amxx/reze_ez_xvars.sma \
     -oaddons/amxmodx/plugins/reze_ez_xvars.amxx
   ```
4. **Install plugins:** Compile `.sma` plugins against AMXX 1.9/1.10 + ReAPI + Escapers-Zone `.inc` headers, copy `.amxx` files to `addons/amxmodx/plugins/`, and register them in `plugins.ini`. Reference items (`ze_extra_vip_laser_minigun.amxx`, `ze_extra_buffm4.amxx`) are bundled by `./scripts/install.sh --with-amxx` / `python3 scripts/install_assets.py install-ez-items`.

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

- `enabled`: Master toggle for EZ native/forward handling.
- `sync_coins_to_credits` / `sync_levels_to_economy`: Sync EZ coins/XP/levels with ReZE Economy (`false` keeps isolated counters).
- `expose_items_in_shop`: Show EZ extra items in `/shop` and `/items`.
- `ranks`: Threshold table for `ze_get_user_rank`.

---

## Supported API Surface (185+ Natives, 36 Forwards, 21 Libraries, 14 XVars)

<details>
<summary>Inspect supported libraries, natives, forwards, and XVars</summary>

### Libraries (21 — `LibraryExists(..., LibType_Library)`)
`ze_core`, `ze_items_manager`, `ze_coins_system`, `ze_levels`, `ze_class_human`, `ze_class_zombie`, `ze_class_nemesis`, `ze_class_survivor`, `ze_gamemodes`, `ze_weap_models_api`, `ze_weapons_menu`, `ze_resources`, `ze_kb_system`, `ze_hud_info`, `ze_frost`, `ze_fire`, `zombie_escape`, `cs_weap_models_api`, `ze_vip`, `ze_multijump`, `ze_parachute`.

### Natives (185+)
- **Core (`ze_core.inc`):** `ze_is_user_zombie`, `ze_is_user_zombie_ex`, `ze_set_user_human`, `ze_set_user_zombie`, `ze_force_set_user_human`, `ze_force_set_user_zombie`, `ze_is_last_human`, `ze_is_last_zombie`, `ze_set_user_speed`, `ze_reset_user_speed`, `ze_round_end`, `ze_is_zombie_frozen` (0-arg Rebuild & 1-arg Classic), `ze_is_game_started`, `ze_get_humans_number`, `ze_get_zombies_number`.
- **Extra Items (`ze_items_manager.inc`):** `ze_item_register`, `ze_register_item`, `ze_item_register_ex`, `ze_item_get_name`, `ze_item_get_cost`, `ze_item_get_limit`, `ze_item_get_level`, `ze_item_get_glimit`, `ze_item_get_num_pur`, `ze_item_get_index`, `ze_item_add_text`, `ze_item_force_buy`, `ze_item_is_valid`, `ze_item_set_name`, `ze_item_set_cost`, `ze_item_set_limit`, `ze_item_set_level`, `ze_item_set_glimit`, `ze_item_set_num_pur`, `ze_item_show_menu`.
- **Coins, Levels & XP (`ze_core.inc`, `ze_levels.inc`):** `ze_get_user_coins`, `ze_set_user_coins`, `ze_show_coins_message`, `ze_get_user_xp`, `ze_set_user_xp`, `ze_get_user_level`, `ze_set_user_level`, `ze_get_user_maxxp`, `ze_set_user_maxxp`, `ze_get_user_rank`.
- **Classes, Nemesis & Survivor:** all 26 `ze_hclass_*` natives (`ze_class_human.inc`), all 25 `ze_zclass_*` natives (`ze_class_zombie.inc`), `ze_is/set/remove_user_nemesis`, `ze_is/set/remove_user_survivor`.
- **Gamemodes & Weapons Menu:** all 10 `ze_gamemode_*` natives (`ze_gamemodes.inc`), `ze_auto_buy_enabled`, `ze_set_auto_buy`, `ze_show_weapons_menu`.
- **Weapon Models (`ze_weap_models_api.inc` & `cs_weap_models_api.inc`):** `ze_set_user_view_model`, `ze_set_user_weap_model`, `ze_remove_user_view_model`, `ze_remove_user_weap_model`, `cs_set_player_view_model`, `cs_set_player_weap_model`, `cs_reset_player_view_model`, `cs_reset_player_weap_model`.
- **Frost, Fire, Knockback, HUD & Resources (`ze_core.inc`):** `ze_user_in_frost`, `ze_set_user_frost`, `ze_set_user_frost_ex`, `ze_user_in_fire`, `ze_set_user_fire`, `ze_set_user_fire_ex`, `ze_get_zombie_knockback`, `ze_set_zombie_knockback`, `ze_add_user_frags`, `ze_add_user_deaths`, `ze_hud_info_set`, `ze_res_ambience_register`, `ze_res_ambience_play`, `ze_res_ambx_register`, `ze_res_ambx_play`, `ze_res_menu_sound`.
- **Classic ZE 1.x (`zombie_escape.inc`):** `ze_get_round_number`, `ze_set_human_speed_factor`, `ze_reset_human_speed`, `ze_set_zombie_speed`, `ze_reset_zombie_speed`, `ze_get_user_knockback`, `ze_set_user_knockback`, `ze_reset_user_knockback`, `ze_set_user_gravity`, `ze_reset_user_gravity`, `ze_remove_zombie_freeze_msg`, `ze_get_escape_coins`, `ze_set_escape_coins`, `ze_get_escape_leader_id`, `ze_stop_mod_rendering`, `ze_set_fire_grenade`, `ze_zombie_in_fire`, `ze_set_frost_grenade`, `ze_zombie_in_forst`, `ze_zombie_in_frost`, `ze_zombie_in_madness`, `ze_show_items_menu`, `ze_force_buy_item`, `ze_get_item_id`, `ze_get_item_cost`, `ze_add_text_to_item`, `ze_get_item_limit`, `ze_get_item_global_limit`, `ze_is_valid_itemid`, `ze_get_item_name`, `ze_set_item_level`, `ze_get_item_level`, `ze_set_item_vip`, `ze_get_item_vip`, `ze_show_weapon_menu`, `ze_is_auto_buy_enabled`, `ze_disable_auto_buy`, `ze_set_starting_sounds`, `ze_is_starting_sounds_enabled`, `ze_set_ambiance_sounds`, `ze_is_ambiance_sounds_enabled`.

### Forwards (36)
- **Rebuild 1.x (32):** `ze_game_started_pre`, `ze_game_started`, `ze_user_humanized_pre`, `ze_user_humanized`, `ze_user_infected_pre`, `ze_user_infected`, `ze_user_infected_ex`, `ze_user_spawn_post`, `ze_user_killed_post`, `ze_user_last_human`, `ze_user_last_zombie`, `ze_user_authorized`, `ze_user_namechanged`, `ze_user_disconnected`, `ze_roundend`, `ze_frost_freeze_start`, `ze_frost_freeze_end`, `ze_fire_burn_start`, `ze_fire_burn_end`, `ze_res_fw_zombie_sound`, `ze_zombie_appear`, `ze_zombie_release`, `ze_grenade_exploded`, `ze_take_knockback`, `ze_select_item_pre`, `ze_select_item_post`, `ze_select_hclass_pre`, `ze_select_hclass_post`, `ze_select_zclass_pre`, `ze_select_zclass_post`, `ze_gamemode_chosen_pre`, `ze_gamemode_chosen`.
- **Classic ZE 1.x (4):** `ze_fire_pre`, `ze_frost_pre`, `ze_frost_unfreeze`, `ze_player_disconnect`.

### XVars (`reze_ez_xvars.amxx`)
`x_iRoundNum`, `x_iRoundTime`, `x_bFixSpawn`, `x_bGameStarted`, `x_bGameChosen`, `x_bRespawnAsZombie`, `x_bUpdateAvailable`, `x_bBlockInfectEff`, `x_i3DSkyEnt`, `x_bFreezeZombie`, `x_bWeaponsDisabled`, `x_iMaxItems`, `x_bItemsDisabled`, `x_iNumGames`.

</details>
