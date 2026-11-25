# ReZE Native v2 — Engineering Handoff Guide for Mistral AI CLI

> **Purpose**: Self-contained technical handoff for continuing development of **ReZE Native v2** (`reze_mm_i386.so` + QuickJS-ng ES2023 scripts) in `/home/loicck/Dev/CS-Server`. Every API signature, file path, command, and gotcha below is verified directly against the live codebase and headers.

---

## 1. Current State of ReZE Native v2

ReZE Native v2 is **built, ported, and verified** with **100% standalone zero-AMXX feature parity** alongside full Phase A AMXX coexistence support.

### 1.1 Native C++20 Metamod-R Engine (`native/src/` → `build/native/reze_mm_i386.so`)
- **Stack**: ReHLDS `3.15.0.896` (`IRehldsApi` v`3.15`) + ReGameDLL_CS `5.30.0.814` (`IReGameApi` v`5.30`) + Metamod-R `1.3.0.149` + QuickJS-ng `0.18.0` (pure C11 statically linked; `ldd` links **only** `libc.so.6` + `libm.so.6`).
- **28 ReGameDLL 5.30 Hookchains** (`InitReGameHooks` in `native/src/reapi_bridge.cpp`): round lifecycle (`RestartRound`, `CheckWinConditions`, `FPlayerCanRespawn`, `RoundEnd`), player lifecycle/combat/movement (`Spawn`, `Killed`, `TraceAttack`, `TakeDamage`, `TakeDamageImpulse`, `ResetMaxSpeed`, `PM_Jump`), weapons/grenades (`DefaultDeploy`, `DefaultReload`, `DefaultShotgunReload`, `ThrowHeGrenade`, `ThrowFlashbang`, `ThrowSmokeGrenade`, `ExplodeHeGrenade`, `ExplodeFlashbang`, `ExplodeSmokeGrenade`), multi-damage (`ClearMultiDamage`, `AddMultiDamage`, `ApplyMultiDamage`), and UI/restrictions (`ShowVGUIMenu`, `HandleMenu_ChooseTeam`, `HasRestrictItem`, `CanHavePlayerItem`, `PlayerBlind`).
- **C++ O(1) Hot-Path Superpowers**:
  - **ReHLDS `SV_AllowPhysent` Semiclip**: O(1) array lookup (`reze.semiclip`), zero `AddToFullPack` / `var_solid` thrashing.
  - **Network-Level `/hide`**: O(1) `uint32_t g_HideMask[33]` bitmask + optional distance culling in Metamod `pfnAddToFullPack` **PRE** (`MM_AddToFullPack`, `g_DllFuncTable` — runs before `cs.so` touches render fields) (`reze.hide`).
  - **Per-Viewer Through-Wall ESP**: `pfnAddToFullPack` **POST** (`MM_AddToFullPack_Post`, `g_DllFuncTablePost` — runs *after* `cs.so`) patches `kRenderGlow` render fields on the packed `entity_state_s` copy only for viewers/targets whose bit is set in the `1u << (id - 1)` 32-slot bitmasks (slots 1..32) (`reze.esp`). `AddToFullPack` is only invoked for real/HLTV clients — YaPB bots never receive client packet snapshots.
  - **Native GoldSrc BSP v30 Entity-Graph Parser** (`native/src/bsp_parser.cpp`): Parses `LUMP_ENTITIES` + `LUMP_MODELS` brush centroids and `targetname` → `target` / `multi_manager` delay chains in **~0.25 ms** on map start (`reze.bsp.getMapData()`).
  - **QuickJS-ng 0.18.0 VM Host** (`native/src/js_host.cpp`, `js_bindings.cpp`): `< 2 ms` atomic mid-round live hot-reload (`reze_js_reload` / `reze_scripts_reload`) with automatic rollback on syntax/init errors, crash-proof exception barrier, and a **5 ms per-callback runaway-loop watchdog**.
  - **Non-Blocking Loopback UDP Telemetry** (`reze.telemetry.configure` / `reze.telemetry.emit`): `SOCK_DGRAM | O_NONBLOCK`, never blocks HLDS even when no listener is running.
  - **Fast Bhop & Double-Jump C++ Policy** (`reze.physics`) + native `TRACE_HULL` unstuck + interactive 1–9/0 CS menus + `g_PlayerIsBot` latched bot cache (safe across `CBasePlayer::Spawn` clearing `FL_FAKECLIENT`).

### 1.2 Complete Ported ES2023 JS Engine (`native/scripts/`)
All 15 modules & addons are ported and auto-wired in `native/scripts/main.js` (auto-detects **STANDALONE** mode when `amxmodx_version` cvar is empty or `reze_native_standalone "1"`, vs **COEXISTENCE** mode when AMXX is loaded):
- **Core**: `core/config.js` (cascading JSON + hot-reload), `core/engine.js` (state machine `WAITING → WARMUP → COUNTDOWN (15s, look/jump hold until 10s) → ACTIVE → ROUND_END`, First Zombie own-spawn teleport, bot-safe VGUI/buyzone blocks, `M` Main Menu)
- **Modules**: `modules/classes.js` (composable stat modifiers `ADD`/`MUL`/`OVERRIDE`, instant once-per-round class switching with proportional HP preservation, batched model queue, zombie claw arms, human double-jump), `modules/combat.js` (Knockback v2, 1-slash 0-armor infection, armor-breaks-first, assists, custom grenade registry), `modules/director.js` (BSP/trigger callouts, auto `game_text` defend timers, boss HP scaling, escape zones, semiclip, `/unstuck`, AFK/late-join), `modules/economy.js` (Ammo Points + XP/Level progression + disk `reze.storage` persistence), `modules/shop.js` (Extra Items, Active Skills, `M` Main Menu), `modules/hud.js` (Status HUD, XP bar, DHUD banners, 10Hz 4-tier Bhop Speedometer), `modules/admin.js` (Admin Menu, `users.ini` parser, `reze_status`, `reze_entdump`, `reze_reload`, etc.)
- **Addons**: `addons/rounds.js` (Classic default + Multi/Nemesis/Swarm/LowGrav), `addons/grenades.js` (Napalm, Frost, Flare, Infect Bomb, Zombie Jump Bomb), `addons/weapons.js` (loadout menu, auto-rebuy, infinite BP ammo, 1 Fire + 1 Frost spawn loadout), `addons/items.js` (human extra items `anti_armor`, `adrenaline`, `nade_pack`, `kb_boost`, `low_grav`; zombie extra items `madness`, `hp_surge`; zombie active skill `zm_esp` ESP Sense via G drop-key/`/esp` — the old Antidote, Kevlar, Bio-Shield, Fury and Shockwave items were removed/replaced, as was Zombie Leap), `addons/leader.js` (vote-leader, beacon, ping markers)
- **In-Server Tests**: `tests/native_selftest.js` (Phase A) + `tests/standalone_selftest.js` (full Phase B standalone parity suite)

### 1.3 Production Setup (Native v2 + AMXX in parallel for third-party plugins)
**SINCE 2026-11-24** the live server (port 27015) runs **ReZE Native v2 as the full game engine, with AMX Mod X loaded in parallel** purely so server owners can use their own `.amxx` plugins. `hlds/cstrike/addons/metamod/plugins.ini`:
```ini
linux addons/reze/dlls/reze_mm_i386.so      # FIRST — boots full native engine, wins amx_map registration
linux addons/amxmodx/dlls/amxmodx_mm_i386.so # parallel AMXX for third-party plugins only
linux addons/yapb/bin/yapb.so
```
Key points:
- The plugin registers cvar **`reze_native_standalone` (default `"1"`)** at attach; `main.js` boots the **full native stack** whenever it is `"1"` (the default), even with AMXX present. Set it to `"0"` only for legacy Phase A coexistence with the old ReZE `.amxx` plugins. (Note: server.cfg / command-line `+` args execute *after* the VM boots at first map activate, so the registered default is what counts at boot.)
- The legacy ReZE AMXX manifest `configs/plugins-reze.ini` stays fully commented out ("RETIRED") — the old engine never double-runs. Third-party `.amxx` go into the base `addons/amxmodx/configs/plugins.ini` as usual.
- Tracked templates: `configs/plugins-metamod-coexistence.ini` (production parallel mode) and `configs/plugins-metamod-native.ini` (pure zero-AMXX: reze + yapb). Runtime rollback copy: `plugins-amxx-legacy.ini` (pre-cutover AMXX-only layout).
- To reproduce on a fresh checkout: `cp configs/plugins-metamod-coexistence.ini hlds/cstrike/addons/metamod/plugins.ini && ./scripts/deploy.sh --clean`, then `./start.sh`.
- Verified on port 27099 with the production ini: `meta list` → `ReZE Native RUN` + `AMX Mod X RUN` + `YaPB RUN` (+ ReAPI/Ham/CSX modules), `6 plugins, 6 running`, `Mode: STANDALONE (full native engine; AMXX … loaded in parallel)`, `amxx plugins` shows stock plugins only (no `reze_*.amxx`), `amx_map de_dust2` works, zero AMXX errors / JS exceptions. The zero-AMXX `METAMOD_REPLACE` scenario (`tests/reze_native_standalone.scenario`) asserts **67+ `[REZE_NATIVE_TEST] PASS`** (9 Phase A `reze_native_selftest` + 58 standalone parity `reze_standalone_selftest`), 0 FAIL, with `2 plugins, 2 running` and no AMX Mod X.

---

## 2. Repo Layout & Development Loop Commands

```text
/home/loicck/Dev/CS-Server/
├── native/
│   ├── CMakeLists.txt
│   ├── src/                      # C++20 Metamod-R plugin (reze_mm_i386.so)
│   │   ├── engine_api.h          # Frozen internal C++20 contract
│   │   ├── plugin.cpp            # Metamod-R entry, server cmds, tick pump
│   │   ├── reapi_bridge.cpp      # ReHLDS 3.15 + ReGameDLL 5.30 hooks & primitives
│   │   ├── js_host.cpp           # QuickJS-ng VM, atomic reload, 5ms watchdog
│   │   ├── js_bindings.cpp       # "reze" ES module bindings
│   │   └── bsp_parser.cpp        # GoldSrc BSP v30 entity-graph & brush centroid parser
│   └── scripts/                  # ES2023 JavaScript (hot-reloadable, NO C++ rebuild needed!)
│       ├── types/reze.d.ts       # Single source of truth for "reze" API types
│       ├── main.js               # Entrypoint & module initialization order
│       ├── core/                 # config.js, engine.js
│       ├── modules/              # classes.js, combat.js, director.js, economy.js, shop.js, hud.js, admin.js
│       ├── addons/               # rounds.js, grenades.js, weapons.js, items.js, leader.js (+ new features!)
│       └── tests/                # native_selftest.js, standalone_selftest.js
├── configs/reze/                 # Cascading JSON configs (core, classes, weapons, items, maps/)
├── scripts/                      # build-native.sh, deploy.sh, gitops-check.sh, fastdl.py, fetch-sdk.sh
├── tests/                        # run_server_test.sh + *.scenario files
├── docs/                         # ARCHITECTURE.md, NATIVE_ARCHITECTURE.md, GITOPS.md, MISTRAL_HANDOFF.md
└── hlds/                         # Runtime server (gitignored — NEVER edit directly; use deploy.sh!)
```

### Standard Edit → Check → Deploy → Verify Loop
```bash
# 1. Syntax-check any modified JS module (ES module mode)
node --input-type=module --check < native/scripts/addons/my_addon.js

# 2. If you touched C++ under native/src/, rebuild 32-bit reze_mm_i386.so
./scripts/build-native.sh

# 3. Declaratively deploy scripts/configs/binaries to hlds/cstrike/addons/reze/
#    (--build-native rebuilds reze_mm_i386.so; syncs addons/reze/{dlls,scripts,configs}/
#     too and does NOT require AMXX; also reconciles addons/amxmodx/ when present)
./scripts/deploy.sh --build-native --clean

# 4. Run full GitOps validation (no tracked binaries, JSON, shell, JS ES-modules,
#    Python AST, manifest, Pawn + Native v2 C++20 builds)
./scripts/gitops-check.sh

# 5. Run live isolated HLDS verification on port 27099 (NEVER touch port 27015!)
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario

# 6. On a running dev server, hot-reload JS mid-round without restarting HLDS:
#    reze_js_reload   (alias: reze_scripts_reload)
```

> **CRITICAL SAFETY RULE**: Never kill, restart, or bind port `27015` (the user's live server). All automated tests run on isolated port `27099` via `tests/run_server_test.sh` with `FASTDL=0`.

---

## 3. QuickJS-ng `"reze"` SDK Reference & Critical Gotchas

**Single Source of Truth**: Always read `native/scripts/types/reze.d.ts` before writing or modifying JS code. Import with `import * as reze from "reze";`.

### 3.1 `"reze"` Built-in Namespaces (`native/src/js_bindings.cpp`)
| Namespace / Symbol | Key Methods & Properties |
|---|---|
| `reze.on(ev, fn)` | Subscribe to the **38 events** of the `EventMap` in `reze.d.ts` (`map_start`, `map_end`, `tick_10hz`, `tick_1hz`, `before_reload`, `after_reload`, `round_start_pre`, `round_start`, `round_end`, `check_win_conditions`, `player_connect`, `player_putinserver`, `player_disconnect`, `player_spawn`, `player_killed`, `player_can_respawn`, `player_reset_maxspeed`, `player_trace_attack`, `player_take_damage`, `player_take_damage_impulse`, `player_jump_pre`, `player_jump_post`, `weapon_deploy`, `weapon_reload`, `grenade_throw`, `grenade_explode`, `client_command`, `show_vgui_menu`, `choose_team`, `has_restrict_item`, `can_have_player_item`, `player_blind`, `entity_use`, `entity_touch`, `entity_breakable_damage`, `entity_breakable_killed`, `game_text`, `menu_response`). Cancellable events have `ev.cancel()` / `ev.cancelled`. |
| `reze.registerCommand(name, fn)` | Register server/RCON console command `(args: string[]) => void`. |
| `reze.players` | `all()`, `alive()`, `byId(id)`, `count()`. Each `Player` exposes `id`, `connected`, `joined`, `alive`, `bot`, `isBot`, `hltv`, `name`, `authId`, `ip`, `userId`, `team`, `health`, `maxHealth`, `armor`, `armorType`, `frags`, `deaths`, `account`, `origin`, `velocity`, `viewAngles`, `viewOfs`, `flags`, `buttons`, `oldButtons`, `maxSpeed`, `gravity`, `fov`, `activeWeaponId`, `activeWeaponEnt`, `setTeam()`, `setArmor()`, `respawn()`, `forceJoinTeam(team, respawnIfAllowed?)`, `kill(silent?)`, `resetMaxSpeed()`, `setModel(m, false)`, `resetModel(false)`, `setViewModel()`, `setWeaponModel()`, `setRendering()`, `setNightVision()`, `giveItem()`, `removeAllItems()`, `removeItem()`, `removeSlot()`, `dropItem()`, `hasItem()`, `getBpAmmo()`, `setBpAmmo()`, `applyKnockback()`, `unstuck()`, `getInfoKey(key)`, `clientCommand()`, `chat()`, `centerText()`, `consolePrint()`, `hud()`, `dhud()`, `barTime2(sec, pct)`, `scenarioIcon(active, sprite, alpha, rate, delay)`, `screenFade()`, `statusText()`, `showMenu(spec, cb)`, `closeMenu()`. |
| `reze.entities` | `byId(ent)`, `create(classname)`, `createTriggerBox(mins, maxs, targetname)`, `findByClass(cls)`, `findInSphere(origin, r)`, `isHullVacant(origin, ducked, ignore)`, `traceLine(start, end, ignoreEnt?, ignoreMonsters?)`, `getWeaponClip()`, `setWeaponClip()`, `getWeaponMaxBpAmmo()`, `getWeaponIdByName()`. Each `Entity` exposes `id`, `valid`, `classname`, `targetname`, `target`, `message`, `origin`, `velocity`, `mins`, `maxs`, `health`, `maxHealth`, `owner`, `solid`, `moveType`, `setBounds()`, `getIntUser(1..4)`, `setIntUser(1..4, v)`, `setNextThink()`, `remove()`. |
| `reze.server` | `version`, `mapName`, `cstrikeDir`, `scriptsDir`, `gameTime`, `realTime`, `maxPlayers`, `gameStarted`, `freezePeriod`, `roundElapsed`, `apiVersions`, `print()`, `command()`, `log()`, `error()`, `getCvarFloat()`, `getCvarString()`, `setCvarFloat()`, `setCvarString()`, `endRound()`, `changeMap(map, landmark?)` (direct `pfnChangeLevel`), `precacheModel()`, `precacheSound()`, `radiusDamage()`, `readFile(rel)`, `writeFile(rel, str)` (**restricted to `addons/reze/data/`** under the cstrike dir — escaping paths are rejected), `fileExists(rel)`, `vmStats()` (QuickJS VM diagnostics snapshot). *(Alias: `reze.cvar.{getFloat,getString,setFloat,setString}`)* |
| `reze.hud` / `reze.sound` / `reze.fx` | Broadcast/targeted HUD, DHUD, `barTime2`, `scenarioIcon`, `screenFade`, `statusText`, `deathMessage`; `sound.emit()`, `sound.emitAt(origin, sample, vol?, attn?, flags?, pitch?)` (world-anchored), `sound.sendAudio()`; TempEntities: `fx.beamCylinder()`, `fx.beamFollow()`, `fx.beamPoints()`, `fx.dlight()`, `fx.tempSprite()`. |
| `reze.bsp` | `getMapData()` (`valid`, `bspVersion`, `parseTimeMs`, `entities[]`, `objectives[]`), `getEntities(classname?)`, `getObjectives()`. |
| `reze.hide` / `reze.semiclip` / `reze.physics` | `hide.setMode(id, "off"\|"teammates"\|"distance", r)`, `hide.setMask/getMask/refresh`; `semiclip.setMode("off"\|"humans"\|"all")`, `semiclip.setPlayerTeam(id, 0\|1\|2)`; `physics.setFastBhop(bool)`, `physics.setDoubleJump(enabled, boostZ, mask)`. |
| `reze.esp` | `setViewers(mask)`, `setTargets(mask)`, `configure(viewers, targets, r, g, b, amt, rendermode)`, `clear()` — **per-viewer** through-wall glow applied in `MM_AddToFullPack_Post` (`g_DllFuncTablePost.pfnAddToFullPack`, POST — runs after `cs.so`): the packed `entity_state_s` render fields of a target player entity are overridden with rendermode 3 = kRenderGlow (no depth test) + color only for hosts whose bit is set. Masks are 32-slot bitmasks: bit `i - 1` (`1 << (id - 1)`) = player slot `id`, slots 1..32. The live edicts are never mutated (`ApplyEspEdictGlow` was removed); `AddToFullPack` fires only for real/HLTV clients, never for bots. |
| `reze.telemetry` | `configure(enabled, host, port)`, `emit(topic, payload)` — stringifies `{topic, payload}` and sends non-blocking UDP. |
| `reze.state` / `reze.storage` | `state.{get,set,del,has,clear}` (RAM store surviving `reze_js_reload`); `storage.{load,save,remove}(ns, key, val)` (disk JSON under `hlds/cstrike/addons/reze/data/`). |
| Timers, `perf`, `vec` | `setTimeout`, `setInterval`, `clearTimer` (pumped from `SV_Frame`); `perf.{nowMs,begin,end,snapshot}`; `vec.{add,sub,scale,dot,length,length2D,distance,normalize}`. |

### 3.2 Internal JS Module Exports (for Addons to Import)
- **`core/config.js`**: `loadConfig`, `reloadConfig`, `has`, `get`, `getDomain`, `getRevision`, `onReload`
- **`core/engine.js`**: `State`, `Team`, `Role`, `InfectReason`, `HumanReason`, `WinReason`, `initCore`, `getState`, `getStateTimeLeft`, `getRoundNumber`, `getRoundElapsed`, `isZombie`, `isHuman`, `getTeam`, `getRole`, `setRole`, `isFirstZombie`, `isBoss`, `isHero`, `isCountdownHold`, `isFirstZombieFrozen`, `getCounts`, `infect`, `humanize`, `respawn`, `registerMode`, `getModes`, `getCurrentMode`, `getNextMode`, `setNextMode`, `endRound`, `setOpenMainMenuHandler`, `on`, `emit`
- **`modules/classes.js`**: `Stat`, `ModOp`, `initClasses`, `registerClass`, `findClass`, `getClasses`, `getPlayerClass`, `setPlayerClass`, `openClassMenu`, `addModifier`, `removeModifier`, `clearModifiers`, `hasModifier`, `getStat`, `recomputeStats`, `enqueueModelSet`, `enqueueModelReset`
- **`modules/combat.js`**: `initCombat`, `getWeaponKb`, `setWeaponKb`, `applyKnockback`, `getRoundDamage`, `getDamageTo`, `getTopDamager`, `getAssister`, `hasGrace`, `setGrace`, `registerGrenade`, `findGrenade`, `giveGrenade`, `getPlayerGrenade`, `setPlayerGrenade`, `getEntityGrenade`
- **`modules/director.js`**: `initDirector`, `startDefend`, `stopDefend`, `getDefendState`, `getStage`, `getStageName`, `setStage`, `setBoss`, `clearBoss`, `getBossState`, `triggerEscapeWin`, `getLeader`, `setLeader`, `tryUnstuck`, `getSemiclipMode`, `setSemiclipMode`
- **`modules/economy.js`**: `initEconomy`, `getCredits`, `addCredits`, `takeCredits`, `canAfford`, `getCurrencyName`, `getXp`, `getLevel`, `getNextLevelXp`, `addXp`
- **`modules/shop.js`**: `initShop`, `registerItem`, `registerSkill`, `buyItem`, `getItems`, `getSkills`, `openShopMenu`, `openSkillsMenu`, `openMainMenu`, `registerMainMenuAction`, `setAdminChecker`, `setCanChooseGunsProvider`
- **`modules/hud.js`**: `initHud`, `openHudMenu`, `toggleHud`, `toggleHudMode`, `toggleSpeedometer`
- **`modules/admin.js`**: `initAdmin`, `openAdminMenu`, `isAdmin`
- **`modules/los.js`**: `isEnabled`, `eyeOf(p)`, `hasLOS(from, to, opts?)`, `losInfo(from, to, opts?)` — software LOS via `reze.entities.isHullVacant` segment sampling
- **`modules/mapprofile.js`**: `isEnabled`, `buildProfile(mapName)`, `ensureProfile`, `profileCurrentMap(force?)`, `getProfile`, `toTriggerRules/toBossRules/toEscapeZones(profile)`, `getBalance(profile)`, `initMapProfiler`
- **`modules/stagehud.js`**: `isEnabled`, `formatProgressBar`, `formatStageLine`, `formatNextStage`, `getStageHudState`, `initStageHud` (stage line/banner are opt-in per map — only when the map JSON defines stages)
- **`addons/weapons.js`**: `initWeapons`, `openGunsMenu`, `canChooseGuns`
- **`addons/grenades.js`**: `initGrenades` (Napalm/Frost/Flare/Infect Bomb/Jump Bomb; frost freeze enforced via `player_jump_pre` cancel + `player_reset_maxspeed` maxSpeed=1)
- **`addons/items.js`**: `initItems`, `pickDropSkill(pid)` (G drop-key skill priority — `zm_esp` is the only registered skill now; `zm_leap` was removed)
- **`addons/rounds.js`**: `initRounds`
- **`addons/leader.js`**: `initLeader`

### 3.3 Hard-Won GoldSrc & QuickJS-ng Gotchas (Do NOT Repeat!)
1. **No `node:*` imports**: QuickJS-ng runs embedded in HLDS with only ES2023 built-ins + `"reze"` + relative `./` / `../` ES modules. Never import `fs`, `path`, `net`, or npm packages. Use `reze.server.readFile`/`writeFile`/`fileExists` and `reze.storage`.
2. **5 ms Callback Watchdog**: Any single JS event callback exceeding `5.0 ms` is interrupted by `JS_SetInterruptHandler`. Never run heavy loops or disk writes inside `player_take_damage` or `tick_10hz`; cache config values in `cfg.onReload()` and flush disk writes on round end / disconnect.
3. **Exact GoldSrc Bitmasks**: `FL_ONGROUND = 1 << 9` (`512`), **`FL_FROZEN = 1 << 12` (`4096`)**, `FL_DUCKING = 1 << 14` (`16384`), `IN_USE = 1 << 5` (`32`), `IN_JUMP = 1 << 1` (`2`), `WEAPON_KNIFE = 29`, `WEAPON_HEGRENADE = 4`, `WEAPON_SMOKEGRENADE = 9`, `WEAPON_FLASHBANG = 25`.
4. **Slot 4 Grenades Require `GiveType.Append`**: Passing `GiveType.Replace` for Flashbang deletes an existing HE grenade in CS 1.6's shared Slot 4! Always give grenades with `player.giveItem("weapon_...", reze.GiveType.Append)`.
5. **Model Swaps (`updateIndex = false`)**: Always call `player.setModel(name, false)` (never `true`) so HLDS never triggers `SVC_BAD` or hitbox desync, and batch mass model changes through `classes.enqueueModelSet()`.
6. **Stock CS 1.6 Asset Safety**: Before calling `reze.server.precacheModel()` or `precacheSound()` on custom paths, check `reze.server.fileExists()` and fall back to stock CS 1.6 sprites (`sprites/laserbeam.spr`, `sprites/shockwave.spr`, `sprites/flare1.spr`, `sprites/glow01.spr`) and sounds (`buttons/blip1.wav`, `fvox/warning.wav`, `weapons/c4_beep1.wav`) so HLDS never crashes on missing assets!
7. **Always Guard `player.bot` on Human-Only UI/Team Hooks**: Never cancel `show_vgui_menu`, `choose_team`, or `jointeam`/`joinclass` for `player.bot === true` (canceling `joinclass` traps YaPB bots dead permanently!). Never send HUD/DHUD/menus to bots.
8. **Hot-Reload Persistence (`reze_js_reload`)**: Module-level `let` variables reset on reload. Store anything that must survive mid-round hot-reload in `reze.state.set/get(...)` and subscribe to `reze.on("before_reload", ...)` / `reze.on("after_reload", ...)`.
9. **Persisted Player Data (`reze.storage`)**: Key by `player.authId`, skip bots (`if (p.bot) return`), and keep JSON payloads small.
10. **Test harness boots the DEPLOYED hlds copy**: after editing tracked `native/scripts/` or `configs/reze/`, deploy before running scenarios — `./scripts/deploy.sh --build-native --clean` syncs `native/scripts/` → `addons/reze/scripts/`, `configs/reze/` → `addons/reze/configs/` (and `addons/amxmodx/configs/reze/` when AMXX is present), and the built `reze_mm_i386.so` → `addons/reze/dlls/`. Otherwise `./tests/run_server_test.sh …` tests stale code.
11. **`EXPECT_NATIVE_PASS` scenario lines are ERE**: self-test case names must avoid regex-special characters (parentheses in a case name broke matching once) — keep names `[A-Za-z0-9_]+`.
12. **`pfnAddToFullPack` PRE vs POST semantics (ReHLDS 3.15 + Metamod-R)**: the DLL_FUNCTIONS `pfnAddToFullPack` **PRE** (`MM_AddToFullPack`, `g_DllFuncTable`) runs *before* `cs.so` overwrites render fields — this is where the O(1) `/hide` culling (`g_HideMask`) lives. The **POST** table (`g_DllFuncTablePost.pfnAddToFullPack` = `MM_AddToFullPack_Post`) runs *after* `cs.so` and is where per-viewer ESP glow is patched cleanly onto the packed `entity_state_s` (rendermode/color) for real clients — YaPB bots never receive client packet snapshots, so `AddToFullPack` is only ever called for human/HLTV hosts. Do NOT mutate live edict render fields from `MM_StartFrame` for per-viewer effects (the old `ApplyEspEdictGlow` approach was removed): the POST packet-state override only rewrites the intended viewer's copy.

---

## 4. Prioritized Next-Gen Feature Roadmap (Implementation Specs)

Implement features one at a time, registering each new addon in `native/scripts/main.js` (inside standalone init) and adding deterministic `[REZE_NATIVE_TEST] PASS:` / `FAIL:` assertions in `native/scripts/tests/standalone_selftest.js`.

---

### Feature 1 — First-Class ZE Materia Engine (`native/scripts/addons/materia.js`)
Iconic ZE map items (Heal, Wind/Push, Wall, Gravity, Electro, Ammo) that spawn as glowing 3D pickupable orbs on the map, attach to a human carrier, show native `BarTime2` cooldowns, drop on infection/death, and let admins place spawns live into `configs/reze/maps/<map>.json`.

- **Files to Create / Edit**:
  - Create `native/scripts/addons/materia.js` (export `initMateria()`, `spawnMateria(type, origin)`, `getActiveMateria()`).
  - Wire `initMateria()` in `native/scripts/main.js` after `leader.initLeader()`.
  - Optional: add default `"materia"` config block in `configs/reze/maps/ze_jurassicpark4.json`.
- **Exact `"reze"` APIs Already Available (Zero C++ Changes Required!)**:
  - Orb spawning: `reze.entities.create("info_target")` + `ent.origin`, `ent.solid = 1` (`SOLID_TRIGGER`), `ent.setBounds({x:-24,y:-24,z:0}, {x:24,y:24,z:48})`, visual glow/ring via `reze.fx.dlight` + `reze.fx.beamCylinder` on `tick_10hz` (`reze.server.precacheModel("sprites/shockwave.spr")`).
  - Pickup: `reze.on("entity_touch", ev => ...)` checking orb entity ID + `core.isHuman(other)`.
  - Casting (`+use` / `E` rising edge in `tick_10hz` checking `(p.buttons & (1 << 5)) && !(p.oldButtons & (1 << 5))`, OR `/mat` / `reze_mat` in `client_command`).
  - Cooldown progress bar: `player.barTime2(cooldownSec, 0)` + `reze.hud.dhud` cast announcement.
  - Effects:
    - **Heal**: heal humans within `280u` + green `fx.beamCylinder` + `classes.addModifier(..., Stat.SPEED, "mat_heal", ModOp.MUL, 1.15, 4.0)`.
    - **Wind/Push**: `p.applyKnockback(pushVec, carrier.id, 950, 420)` on all zombies in a `350u` forward cone + cyan `fx.beamCylinder`.
    - **Gravity**: pull zombies toward cast origin for `4.0s` on `tick_10hz` + purple `fx.dlight` + `fx.beamCylinder`.
    - **Electro**: `classes.addModifier(z.id, Stat.SPEED, "mat_electro", ModOp.MUL, 0.35, 4.5)` + `fx.beamPoints` lightning arcs + `reze.server.radiusDamage`.
    - **Ammo**: refill clip (`entities.setWeaponClip`) & BP ammo for nearby humans for `8.0s` + gold `fx.beamCylinder`.
    - **Wall**: spawn temporary solid brush/bbox `info_target` (`solid = 2` `SOLID_BBOX`, `setBounds`) in front of carrier for `5.0s` (auto-removed via `setTimeout`) + orange `fx.beamPoints` outline.
  - Drop on infect/death/disconnect: listen to `core.on("infect_post")`, `reze.on("player_killed")`, `reze.on("player_disconnect")` → drop orb at player's `origin` (with 1.5s re-pickup delay).
  - Live placement `/mat_place <type>`: admin-only (`admin.isAdmin(id)`), reads `configs/reze/maps/<map>.json` via `reze.server.readFile`, appends `{ type, origin: [x,y,z] }` under `director.materia`, writes back with `reze.server.writeFile`, and spawns the orb immediately!
- **Required `[REZE_NATIVE_TEST]` Cases**:
  - `materia_spawn_and_pickup`: spawn a `heal` orb via `spawnMateria`, assign carrier, verify `getActiveMateria()` tracks it.
  - `materia_cast_and_cooldown`: trigger cast, assert cooldown active and second immediate cast rejected.
  - `materia_drop_on_infect`: infect carrier, assert orb drops and `carrierId === 0`.

---

### Feature 2 — Auto-Objective 3D Waypoints & `Scenario` Timer (`native/scripts/addons/objectives.js`)
Zero-config map guidance powered by the C++ GoldSrc BSP v30 Entity-Graph parser (`reze.bsp.getMapData().objectives`, already parsed in `0.25 ms` on every map!).

- **Files to Create / Edit**:
  - Create `native/scripts/addons/objectives.js` (export `initObjectives()`, `getProgress()`, `getCurrentObjective()`).
  - Wire `initObjectives()` in `native/scripts/main.js`.
  - Optionally display `Map: XX%` in `modules/hud.js` status HUD.
- **Exact `"reze"` APIs Already Available (Zero C++ Changes Required!)**:
  - `reze.bsp.getMapData().objectives` returns ordered `{ bspIndex, classname, targetname, label, position, defendSeconds, isEscape, order }[]`.
  - Track completed objectives by listening to `core.on("trigger_activated", ...)` and `reze.on("entity_use", ...)` matching `targetname` or proximity (`vec.distance(ent.origin, obj.position) < 128`).
  - Render pulsing 3D beacon every `1.0s` (`tick_1hz`) at `currentObj.position` via `reze.fx.beamCylinder` + `reze.fx.tempSprite` (using stock `sprites/shockwave.spr` / `sprites/glow01.spr`).
  - During active defend timers (`director.getDefendState()`), push CS's native right-hand HUD **`Scenario`** icon via `player.scenarioIcon(true, "d_skull", 255, 1, 0)` (or `"stopwatch"` / `"c4"` stock HUD sprite) and clear with `player.scenarioIcon(false, "")` on defend end!
  - Compute live progress `% = Math.round((completed / total) * 100)` and distance to next waypoint (`reze.vec.distance(p.origin, obj.position)`).
- **Required `[REZE_NATIVE_TEST]` Cases**:
  - `objectives_bsp_loaded`: on `ze_jurassicpark4`, assert `getCurrentObjective() !== null` and `getProgress().total > 0`.
  - `objectives_advance_progress`: mark objective #0 completed and assert `progress.percent` increases cleanly.

---

### Feature 3 — LiveSplit Escape Timers & 3D World-Record Ghost (`native/scripts/addons/speedrun.js`)
Competitive ZE speedrunning with per-stage splits, Personal Bests (PB), Server World Records (WR), and a translucent 3D replay ghost of the WR runner!

- **Files to Create / Edit**:
  - Create `native/scripts/addons/speedrun.js` (export `initSpeedrun()`, `getWorldRecord(map)`, `getPlayerBest(authId, map)`).
  - Wire `initSpeedrun()` in `native/scripts/main.js`.
- **Exact `"reze"` APIs Already Available (Zero C++ Changes for Entity Ghost!)**:
  - Timing: start split clock on `core.on("mode_start")`, record stage splits on `core.on("stage_changed")` / `director.getStage()`, finalize on `core.on("escape_triggered")` or `core.on("round_end")` when `reason === WinReason.HUMANS_ESCAPED`.
  - Persistence: `reze.storage.load("speedrun", mapName)` / `reze.storage.save("speedrun", mapName, { wr, splits, ghostFrames })`.
  - Recording: sample leading alive human(s) at `10 Hz` (`tick_10hz`) storing quantized `[Math.round(x), Math.round(y), Math.round(z), Math.round(yaw)]` (capped at e.g. 3000 frames = 5 min ≈ 45 KB JSON).
  - **3D Ghost Playback**: Spawn a single non-solid `info_target` entity (`solid = 0` `SOLID_NOT`), set its model (if a small C++ helper `SetEntityModel` / `SetEntityRendering` is desired for full player studio model, add 15 lines in `engine_api.h` + `reapi_bridge.cpp` + `js_bindings.cpp`; otherwise use `fx.tempSprite` + `fx.beamFollow` glowing holographic trail at `10 Hz` for zero C++ changes!).
  - Chat/HUD split delta: `"-1.42s vs WR"` (green) or `"+0.85s vs WR"` (red), plus `/wr` and `/pb` chat commands.
- **Required `[REZE_NATIVE_TEST]` Cases**:
  - `speedrun_record_and_wr_persist`: simulate escape completion, verify WR saved & reloaded via `reze.storage.load`, verify `/wr` formatting.

---

### Feature 4 — Live 2D Web Tactical Radar & Config Studio (`native/scripts/addons/radar_telemetry.js` + `scripts/fastdl.py`)
Real-time browser tactical map showing live human/zombie positions, leader, active defend timer, boss HP, and BSP objectives on port `8080`!

- **Files to Create / Edit**:
  - Create `native/scripts/addons/radar_telemetry.js` (export `initTelemetry()`): calls `reze.telemetry.configure(true, "127.0.0.1", 27098)` and emits compact JSON at `5 Hz` (every 2nd `tick_10hz`) via `reze.telemetry.emit("frame", { map, state, round, timeLeft, defend, boss, stage, players: [...], objectives: [...] })`.
  - Wire `initTelemetry()` in `native/scripts/main.js`.
  - Extend `scripts/fastdl.py`:
    - Add a daemon UDP listener thread on `127.0.0.1:27098` storing the latest JSON frame in memory (`--telemetry-port 27098`, disabled cleanly if `0`).
    - Add read-only HTTP routes (preserving the strict `/cstrike/` security allowlist!):
      - `GET /radar` → self-contained HTML5 Canvas 2D live tactical radar (auto-scales world X/Y bounds from BSP + players, draws blue Humans, red Zombies, gold Leader, pulsing objective markers, defend timer bar, and Boss HP bar).
      - `GET /api/telemetry` → latest JSON snapshot.
      - `GET /api/telemetry/stream` → Server-Sent Events (`text/event-stream`) pushing updates at `5 Hz`.
- **Exact `"reze"` APIs Already Available (Zero C++ Changes Required!)**:
  - `reze.telemetry.configure(true, "127.0.0.1", 27098)` and `reze.telemetry.emit("frame", payload)` are **already implemented and tested** in `reapi_bridge.cpp` & `js_bindings.cpp`!
- **Required Tests**:
  - `[REZE_NATIVE_TEST]` `telemetry_emit_ok`: configure loopback UDP and assert `reze.telemetry.emit("test", { ok: true })` executes without throwing.
  - Python unit test verifying `scripts/fastdl.py` ingests a loopback UDP packet and serves it on `GET /api/telemetry` and `GET /radar` (HTTP 200) while `GET /cstrike/server.cfg` still returns `403`.

---

### Feature 5 — Modern Visuals, Combat Polish & Adaptive Balance
Four high-impact gameplay polish upgrades:

1. **Hitmarkers (White / Red Headshot / Gold Boss-Crit)** (`native/scripts/modules/hud.js`):
   - Listen to `core.on("damage_dealt", ...)` and `reze.on("entity_breakable_damage", ...)`.
   - Show crisp crosshair HUD hitmarker (`X` at `x: -1.0, y: -1.0`, `holdTime: 0.12`, dedicated channel `4`, throttled to `>= 0.08s` per attacker): white for body, red for `hitgroup === 1` (`HITGROUP_HEAD`), gold for Boss damage, plus optional subtle tick sound (`buttons/lightswitch2.wav`, toggleable via `/hitmarker`).
2. **Pro Bhop Strafe Sync % & Pre-Strafe Meter** (`native/scripts/modules/hud.js`):
   - In `tick_10hz`, track per-player `prevYaw`, `prevSpeed2D`, `airTicks`, `goodStrafeTicks`, and takeoff `preStrafeSpeed` (latched on ground→air transition via `FL_ONGROUND`).
   - Append `Sync: 84% | Pre: 274` beneath the existing 10Hz Bhop Speedometer when airborne/jumping.
3. **Adaptive Balance Director** (`native/scripts/addons/balancer.js`):
   - Track rolling human vs zombie win streak in `reze.state` (last 5 rounds).
   - If Zombies win 3+ in a row → gently nudge `combat.knockback` multiplier `+8%` per streak (capped `+25%`) or reduce First-Zombie HP scaling `-10%` via `classes.addModifier`; if Humans win 3+ in a row → nudge zombie speed `+3%` or HP `+10%`. Announce cleanly on round start (`[ReZE Director] Adaptive Balance: +8% Human KB`).
4. **Objective-Aware YaPB Steering** (`native/scripts/addons/bot_director.js`):
   - Use `reze.bsp.getObjectives()` + `reze.server.command(...)` / YaPB waypoint guidance (`yb` cvars) or gentle waypoint nudge when bots cluster away from the active objective; keep strictly guarded so bots never get stuck or kill server FPS.

- **Required `[REZE_NATIVE_TEST]` Cases**:
  - `hud_hitmarker_toggle`, `balancer_streak_adjustment`, `hud_strafe_sync_state`.

---

### Feature 6 — Legacy ZP 4.3/5.0 & ZE Config Importer (`scripts/migrate.py`)
Zero-pain migration CLI for server owners coming from Zombie Plague 4.3/5.0 or legacy ZE plugins.

- **Files to Create**:
  - Create `scripts/migrate.py` (pure Python 3 stdlib, `--dry-run`, `--output configs/reze/`).
  - Parses legacy `zp_zombieclasses.ini`, `zp_extraitems.ini`, `zombieplague.cfg`, and `zombie_escape.cfg` into valid ReZE cascading JSON (`classes.json`, `items.json`, `core.json`) with clear migration summary warnings for unsupported legacy cvars.
- **Required Tests**:
  - Run `python3 scripts/migrate.py --dry-run` against sample `.ini`/`.cfg` fixtures and validate generated JSON passes `python3 -m json.tool` and `./scripts/gitops-check.sh`.

---

## 5. Checklist Before Committing Any Feature

1. Every edited/new `.js` file passes `node --input-type=module --check < file.js`.
2. `./scripts/deploy.sh --build-native --clean` succeeds cleanly (syncs `addons/reze/{dlls,scripts,configs}/` too and does **not** require AMXX).
3. `./scripts/gitops-check.sh` passes 100% (zero tracked binaries/assets under `hlds/`, valid JSON, shell `bash -n`(+shellcheck), JS ES-module syntax, Python `ast.parse`, manifest cross-check, Pawn + Native v2 C++20 builds).
4. All 3 live HLDS scenarios pass **100% GREEN** on isolated port `27099` with **0 crashes, 0 JS exceptions, 0 `[REZE_NATIVE_TEST] FAIL`** — the standalone scenario alone asserts **67+ native PASS** (9 Phase A + 58 standalone parity):
   - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario`
   - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario`
   - `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario`
5. Commit with Conventional Commits (`feat(addons): add ZE Materia engine`, etc.) on `main` (never push unless the user asks).
