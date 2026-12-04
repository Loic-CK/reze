# Bot Architecture Audit and 2026 Alternatives

Research-only document. It contains no implementation patch. It audits the current ReZE bot stack
and compares it with current, evidence-backed alternatives for the native Metamod module that hosts
QuickJS.

> **Implementation note:** this report records the 1.9.x baseline audit that motivated the ReZE
> 2.0.0 migration. The recommended YaPB hybrid was implemented after this analysis; references to
> “current ReZE architecture” in this document mean the removed 1.9.x stack.

Context (user requirement, quoted verbatim):

> "The bots are terrible. I believe the way we do it is wrong. Analyze the whole implementation and see if there are other 2026 ways to do this, that would be simpler to implement and would actueally work."

Scope: the current native/JavaScript implementation, its validation coverage, and external bot
architectures practical for a 32-bit GoldSrc server.

Citation format: `org/repo:path:lines` for upstream sources, repo-relative paths for ReZE.
Upstream line numbers refer to the default branch as read during research and may drift; they are
orientation aids, not stable anchors. Every claim below was read in primary sources unless it is
listed under [Unverified / gaps](#9-unverified--gaps).

---

## 1. Verdict

The main problem is architectural, not a missing aim or movement tweak. ReZE is trying to infer a
general Zombie Escape (ZE) controller from arbitrary BSP topology, runtime traces and string
heuristics. That is the wrong abstraction:

1. ZE maps do not expose a reliable, universal "objective order" in the BSP. The most important
   state is encoded in map-specific entity chains, counters, timers, scripted sequences and spawn
   conditions, not only in geometry.
2. Geometry, action preconditions, tactical decisions, population policy and telemetry learning are
   spread across C++ and JavaScript behind several mutable contracts (`WorldSnapshot`, nav plans,
   sub-goals, commands and per-bot metadata).
3. The current tests prove that the engine stays alive, bots move, and most bots perform at least one
   inferred progression action. They do not prove that a bot population can complete a ZE map.

The preferred 2026 direction to test is not another home-grown AI framework. It is a **hybrid
controller candidate**: delegate fake-client locomotion, combat and stuck recovery to current YaPB;
keep a small ReZE director that supplies explicit ZE goals/actions; use authored goal/task data for
curated maps; then remove the custom grid, causal planner and learning graph only after equivalent
gameplay scenarios pass. YaPB remains a candidate, not the production default, until that proof
exists.

Behavior trees, utility-AI packages, Recast/Detour and learned policies either solve only one layer
of this problem or create more ReZE-specific maintenance. The YaPB option must still be proven
because ZE button chains, vehicles, boss triggers and timed doors are not covered by upstream
evidence.

## 2. Current ReZE implementation audit

### 2.1 What it does

- **9,518 direct bot implementation lines.** This excludes BSP parsing, map profiling, ReGame hooks,
  scenarios and the QuickJS host. It includes 982 lines in `planning.js`, 748 in `objectives.js`,
  723 in the native nav planner and 695 in the custom grid builder.
- **Native fake clients and motor.** `engine::CreateFakeClient()` creates clients; `RunPlayerMove()`
  synthesizes 60 Hz movement, aim, weapon, jump, crouch, ladder and swimming commands
  (`native/src/bot_engine.cpp`, `native/src/bots/bot_engine_*.cpp`).
- **BSP-derived world and nav.** A runtime snapshot polls doors, breakables, vehicles, teleports and
  buttons at 10 Hz. A 128-unit, engine-trace flood fill builds a graph capped at 3,000 nodes and
  18,000 edges, then A* adds jump, crouch, ladder, water and semantic portal edges
  (`native/src/bot_world.cpp`, `native/src/bots/bot_nav_{grid,graph,geometry,planner}.cpp`).
- **QuickJS game policy.** The 10 Hz event selects up to five bots per pass, with a global limit of
  ten nav queries and a nominal 12 ms deadline. A 1.5 second native command TTL lets the motor
  continue between JavaScript decisions (`integration.js`, `runtime.js`, `bot_engine_internal.h`).
- **Progression and combat policy.** JavaScript chooses targets, requests paths, performs
  use/shoot/touch actions, pursues enemies, reacts to lasers, buys equipment, casts Materia and
  handles vehicles (`planning.js`, `objectives.js`, `combat.js`, `economy.js`).
- **Telemetry learning.** Only real, non-HLTV players are sampled. Matured observations are promoted
  into per-map movement edges, persisted to a custom binary format, and weighted into path queries
  (`bot_telemetry*.cpp`).

### 2.2 Why this is unreliable on real ZE maps

1. **The progression model ranks by distance rather than available causality.** `ComputeSpawnDistances()` adds
   every reachable button, obstacle, vehicle and BSP "objective", then sorts them primarily by
   shortest walk distance from spawn (`bot_nav_graph.cpp`). `ExtractObjectives()` labels
   player-actionable entities in BSP order (`bsp_entity_parser.cpp`). A nearby side room, optional
   shortcut, decorative/alternate button or blocked branch can therefore outrank the action that
   actually unlocks the current stage. ReZE does extract activator links and uses them for some
   sub-goals; the failure is that this causal evidence does not drive global task ranking.
2. **There is no authoritative completion model.** Generic objectives are marked complete merely by
   a human entering a radius. Button completion is inferred from cooldown state and local timers;
   doors, trigger relays, counters, delayed managers and scripted sequences are only partially
   represented. The planner cannot distinguish "pressed it" from "the map advanced."
3. **The parser is heuristic.** Bosses, denial bridges, escape vehicles and escape intent depend on
   names, keywords, dimensions and high-level BSP relationships (`bsp_causal.cpp`). This is useful
   fallback information, not a stable gameplay contract across arbitrary community maps.
4. **The grid is a second navigation representation.** BSP goals and semantic portals are connected
   to a runtime trace-derived grid, then patched by learned human routes. This duplicates mature bot
   pathing concerns—hulls, ledges, water, ladders, doors, jumps and smoothing—inside ReZE.
5. **The JavaScript brain carries too many fallback branches.** Human planning retains partial
   frontiers, safe anchors, dry waypoints, leader-following, blocked-target timers, gap motion and
   random roaming. These can move a bot confidently away from the actual objective and make failures
   nondeterministic.
6. **Decision freshness degrades as population grows.** Fifteen bots receive new work over roughly
   three 10 Hz passes; 24 bots over roughly five. Cached commands are renewed, but perception and
   objective choice can be stale while command expiration is at 1.5 seconds.
7. **"Coordination" is not coordination.** `coordinateNarrowCrossings()` assigns each bot as its
   own `narrowLeader`; it records segments but does not change any command or implement a queue.
8. **Learning cannot solve first-time map comprehension.** It ignores bots, promotes only repeated
   real-player movement, and records no proof of objective causality. Bot-only servers therefore
   start with no learned graph.
9. **Archetypes are mostly parameter labels.** Human archetypes mainly change threat range and
   loadout. Zombie "flanker" changes cost preference; there is no distinct lateral target selection
   or strategic model.

The result is many safety and recovery rules that can make isolated tests pass while the population
still lacks a reliable game plan.

### 2.3 What the current tests establish

- Focused C++, learning and JavaScript planner tests pass.
- The isolated accelerated-Lima `reze_native_bot_traversal.scenario` run passed 12/12 assertions on
  `ze_jurassicpark4` (73 seconds) on 2026-12-04. This is functional evidence, not authoritative
  performance evidence.
- `progressed=6-8` means six to eight bots reached code paths counted as a break, press or safe
  crossing. It does not assert that a specific map trigger fired, a door opened, a stage advanced,
  an escape was completed or combat contributed to the round.
- `reze_native_bots.scenario` asserts movement, population, a world snapshot and clean reload output,
  not map completion.
- The 31-bot soak explicitly expects zero learning nodes/edges, confirming that learning is inactive
  in bot-only populations.
- Most navigation tests construct synthetic graphs and stub traces. They validate route mechanics,
  not the semantics of a real ZE map.

The present suite is a good regression suite for the existing machinery, but a weak acceptance test
for "bots that play Zombie Escape."

## 3. Current ReZE architecture (external comparison facts)

- **Fake clients + engine motor.** Bots are created with `g_engfuncs.pfnCreateFakeClient`
  (`native/src/bridge/engine_movement.cpp`) and driven by `pfnRunPlayerMove` at 60 Hz
  (`native/src/bridge/engine_movement.cpp`, `native/src/bots/bot_engine.cpp`).
- **Home-grown navigation.** The nav graph is built at runtime from BSP data and engine traces
  with a 128-unit grid flood fill (`kGridStep`, `kMaxNodes = 3000`, `kMaxEdges = 18000` in
  `native/src/bots/bot_nav_private.h`), plus portals for doors, breakables, vehicles, teleports and
  buttons, plus routes learned from human telemetry
  (`native/src/bots/bot_nav_{graph,grid,planner,geometry,behavior}.cpp`,
  `bot_telemetry_{learning,persistence}.cpp`).
- **JS brain.** Objectives, a 10 Hz staggered GOAP-lite planner, combat, economy and lifecycle live in
  `native/scripts/addons/bots/*.js` (`planning.js`, `objectives.js`, `integration.js`,
  `lifecycle.js`, `combat.js`, `economy.js`, `runtime.js`).
- **Size.** About 9.5k lines across native + JS bot code. Git history shows roughly 28 bot-related
  commits, mostly "traversal/navigation hardening" fixes.
- **Existing optional YaPB path.** `scripts/install_assets.py` pins YaPB **4.4.957** and
  `scripts/install/_assets.py` downloads a `ze_jurassicpark4.graph`; YaPB is appended to
  `plugins.ini` and installed idle (`yb_quota 0`). `docs/NATIVE_ARCHITECTURE.md` says generic bots
  require hand-authored `.graph` files and do not understand ZE.
- **Toolchain constraints.** The module is `reze_mm_i386.so`: C++20, 32-bit i386 GCC, QuickJS-ng
  statically linked (`native/CMakeLists.txt`). SDK revisions are pinned in `scripts/fetch-sdk.sh`;
  ReGameDLL is fetched as headers only (no `.cpp`).
- **Stack versions.** ReHLDS 3.15.0.896, ReGameDLL_CS 5.30.0.814, Metamod-R 1.3.0.149
  (`docs/NATIVE_ARCHITECTURE.md`, `scripts/fetch-sdk.sh`).

The "docs say YaPB needs hand-authored graphs" premise is outdated relative to upstream master (§4.1).
The pinned 4.4.957 does not contain the analyzer or the graph-download cvars: at tag `4.4.957`
`src/analyze.cpp` has no matches for the analyzer symbols and `inc/cvars.h` has none of the
`graph_analyze_*` / `graph_url` names, whereas master has them.

---

## 4. Alternatives

### 4.1 Upstream YaPB (current 4.8.x) as the bot brain

**What it is.** Standalone Metamod plugin descended from POD-Bot. `plugin_info_t` declares
`.loadable = PT_CHANGELEVEL`, `.unloadable = PT_ANYTIME`. Linux release tarball ships
`addons/yapb/bin/yapb.so` (the leading ELF bytes of the 4.8.1432 `yapb.so` read `7f45 4c46 01 01 … 03 00`,
i.e. ELF32, EM_386, same ABI class as `reze_mm_i386.so`), an optional AMXX module
`yapb_amxx_i386.so`, `yapb.inc`, and sample `.sma` scripts.

**Evidence of what it already does (all master source):**

| Capability | Source |
|---|---|
| Automatic graph generation by flood-fill over 16 directions, time-sliced (`graph_analyze_slice_ms`, default 4 ms, with a frame-time circuit breaker), auto-start/auto-save cvars, `graph_analyze_on_finish` post-processing (optimize / clean / goals / camps / teams) | `yapb/yapb:src/analyze.cpp`, `yapb/yapb:inc/cvars.h` |
| Auto-download of missing graphs from a community DB (`graph_url`, default `@github`), upload via `graph_url_upload` | `yapb/yapb:inc/cvars.h` |
| Node flags: Button, Lift, Crouch, Crossing, Goal, Ladder, Rescue, Camp, DoubleJump, Narrow, Sniper, team-only; path flag Jump | `yapb/yapb:inc/graph.h` (flag enum near the top) |
| Door / breakable / plat / train handling in navigation; `func_button*` detection; `func_escapezone` registered as a Goal node | `yapb/yapb:src/engine.cpp` (≈250–261, 1741–1742, 1805, 1850), `src/navigate.cpp` (≈2192), `src/graph.cpp` (≈3307) |
| Escape-map mode: `MapFlags::Escape` toggles terrorist "rush to escape zone" goal selection | `yapb/yapb:src/engine.cpp` (≈250), `src/navigate.cpp` (≈165–170) |
| Zombie-mod detection: `GameFlags::ZombieMod` set when a configured cvar exists (`ZMDetectCvar`, default `zp_delay,zp_on`, `conf/custom.cfg`); infected team handled by `Bot::IsCreature()`; `ignore_enemies_after_spawn_time` documented for Zombie Plague | `yapb/yapb:src/engine.cpp` (≈1201–1269), `src/behavior.cpp` (≈2681–2726), `conf/custom.cfg` |
| Path planner choices (A*, Dijkstra, Floyd) and smoothing cvars | `yapb/yapb:inc/cvars.h` (`path_*`) |

**Community graph DB.** `yapb/graph` holds 33 `ze_*.graph` files, including
`ze_jurassicpark4.graph` and `ze_jurassicworld_escape_fr3_v1.graph`. Per its `LICENSE-GRAPH`,
graph files are **CC BY-SA 4.0** (tooling is Unlicense); uploading implies agreeing to CC BY-SA 4.0
and existing graphs cannot be overwritten.

**Programmatic control surface (key for ReZE).**
- Binary exports `GetBotAPI(int version)` (`yapb/yapb:src/module.cpp` ≈627, version script
  `ext/ldscripts/version.lds` lists `GetBotAPI`). It returns a C++ abstract class `IBotModule`
  (`yapb/yapb:inc/module.h`, API version 3.6 at read time).
- Methods verified in the header include `SetBotGoal(entity,node)`, `SetBotGoalOrigin(entity,origin)`,
  `GetBotGoal`, `GetBotTask`/`GetBotTaskData`, `GetNearestNode`, node/link/flag accessors,
  `SetBotMovement`, `SetBotLookAt`, `SetBotSimulation`, `IsBotStuck`, `AddBot`, `KickBot`,
  `SetQuota`, plus `SetEventSink` for spawned/killed/removed events and an optional chat API.
- The AMXX module is a thin consumer of that same interface: it `dlopen`s
  `addons/yapb/bin/yapb.so`, resolves `GetBotAPI`, and wraps it in `yb_*` natives
  (`yapb/yapb:ext/amxx/yapb_amxx.cpp` `YaPBModule::Load`, natives table ≈1115–1173,
  `yb_set_bot_goal_origin` ≈350–362). So a non-AMXX host can use it the same way.
- Docs: yapb.github.io/docs/en/ (≈110 cvars, "Scripting with AMX Mod X").

**License / build.** The Unlicense (public domain) for code. CMake ≥ 3.22, presets use zig
cross-compile, `YAPB_64BIT=OFF` gives i386, vendored mbedtls for HTTPS, submodules
`ext/linkage` and `ext/ystl` (`yapb/yapb:CMakeLists.txt`, `README.md`). Release binaries are
prebuilt, so ReZE would not need to build it.

**ReZE integration feasibility.**
- Two Metamod plugins coexisting is a supported shape: YaPB is already installable alongside ReZE in
  this repo today (idle).
- ReZE's native module could `dlopen` + `GetBotAPI` (as the AMXX module does) and expose a small
  surface to QuickJS (`setGoalOrigin`, `getTask`, `isStuck`, quota). `inc/module.h` is Unlicense, so
  the header can be vendored. The interface is a C++ virtual table, so the ReZE module and
  `yapb.so` must agree on compiler ABI (both i386 GCC today) and API major version.
- Only one system should own a given fake client. If YaPB owns locomotion/combat, ReZE's
  `bot_engine*` motor and its nav/planner would be unused for those clients.

**Tradeoffs.**
- (+) Years of locomotion, combat, stuck recovery and ladder/door handling already shipped; map
  graphs are generated automatically and community ZE graphs exist; actively released.
- (+) A goal-override API gives ReZE JS an objectives layer without owning movement.
- (−) ZE-specific mechanics (button chains, boss triggers, timed doors, vehicle rides) are not in
  YaPB core; the only ZE-related code verified is escape-zone goals, the zombie-mod cvar and
  `IsCreature()`. Behavior on `ze_jurassicpark4` is **unverified**.
- (−) Graph quality for a given ZE map depends on the analyzer or a CC BY-SA community graph;
  analyzer output on this map is unverified.
- (−) The API is "if you need additional stuff, please post an issue" (comment in
  `inc/module.h`): upstream-controlled surface.
- (−) Version pin in the repo (4.4.957) predates all of the above.

### 4.2 ReGameDLL_CS built-in CS/CZ bot ("zBot", CCSBot) with auto-learned `.nav`

**Evidence.** `rehlds/ReGameDLL_CS` (the `s1lentq` URL redirects) contains the reversed Valve bot
under `regamedll/dlls/bot/cs_bot*.cpp` and `states/` (attack, buy, defuse, escape_from_bomb,
fetch_bomb, follow, hide, hunt, idle, investigate_noise, move_to, plant_bomb, use_entity), and the nav
system under `regamedll/game_shared/bot/nav_*.cpp` (`NAV_VERSION` 5, magic `0xFEEDFACE`, attributes
`NAV_CROUCH/JUMP/PRECISE/NO_JUMP`; also present as headers in `sdk/regamedll/game_shared/bot/` of this
repo).
- If no nav exists, `CCSBot::SpawnBot()` starts `StartLearnProcess()`, which flood-fills from the
  bot position, analyzes, and saves `maps/<map>.nav` (`rehlds/ReGameDLL_CS:regamedll/dlls/bot/cs_bot_init.cpp`
  ≈337–352, `cs_bot_learn.cpp` ≈169–485).
- Enabled with `bot_enable 1` (default 0) and a `bot_profiles` set from `regamedll/extra/zBot`.
- Cvar `bot_zombie` exists; the only effect found was an early return in `CCSBot::Attack()` ("zombies
  never attack", `cs_bot_statemachine.cpp` ≈298), i.e. a stub, not a ZE mode.
- `IReGameApi` exposes a `CBotManager_OnEvent` hook (`regamedll/public/regamedll/regamedll_api.h`
  ≈591, 794); other bot hooks not enumerated.

**License.** The repo is MIT since July 2025 (`LICENSE-TRANSITION.md`), but individual source files
still carry GPL-2.0+ headers with a Valve link exception, so any copying of code must check the file
header.

**Feasibility.** Already in the game DLL that ReZE runs on, so no extra binary. But the repo only
fetches ReGameDLL headers (`scripts/fetch-sdk.sh`), and the bot logic is in the DLL, not callable by
ReZE except through cvars, the bot manager, and hooks.

**Tradeoffs.**
- (+) Zero new dependency; first-party Valve-derived behavior for standard CS modes.
- (−) Nav is static walking nav; no doors/buttons/breakables/triggers are modeled in
  `nav_area` (verified attribute list only; not exhaustively searched). Objective AI is bomb/hostage
  specific.
- (−) Limited external goal override surface compared with YaPB's `IBotModule`.
- (−) Learned nav quality on large ZE maps is unverified.

### 4.3 Recast/Detour navmesh as the navigation layer (keep or replace the ReZE grid)

**Evidence.** `recastnavigation/recastnavigation`: license zlib; CMake ≥ 3.15 (`CMakeLists.txt`
line 1), pure C++ library (Recast = build from triangles, Detour = query/runtime). Relevant APIs read
in headers: off-mesh connections in `DetourNavMeshBuilder.h` (`offMeshConVerts`, `offMeshConRad`, …)
and dynamic obstacles in `DetourTileCache.h` (`addObstacle`, `addBoxObstacle`).

**GoldSrc fit.** Standing hull is ±16 × ±16 × −36..+36 (72 tall), duck hull −18..+18
(`sdk/regamedll/dlls/util.h` `VEC_HULL_MIN/MAX`, `VEC_DUCK_HULL_MIN_Z`; `sdk/regamedll/pm_shared/pm_shared.h`
`PM_VEC_*`). These would map to agent radius/height/step parameters; no GoldSrc-specific Recast
importer was found in primary sources (BSP → triangle soup would be custom work).

**Feasibility.** Small, dependency-free, zlib; i386 build is plausible but a ReZE-side build
integration (`native/CMakeLists.txt`, `scripts/fetch-sdk.sh` pin) would be new and was not tested.
Replaces only the nav-query layer; motor, combat and objectives remain ReZE's, so it does not by itself
address "bots are terrible" if the cause is outside pathing.

**Tradeoffs.**
- (+) Standard, well-documented queries (path corridors, funnel smoothing, off-mesh links for
  jumps/teleports/ladders, tile cache for opening/closing doors).
- (−) You must still author traversal semantics for GoldSrc (ladders, `func_door` states,
  `func_train`, bhop-free jumps, water); same class of work as the current grid.
- (−) Needs BSP geometry extraction and agent-bounds validation on each map.

### 4.4 Keep the ReZE motor; change the decision layer (behavior trees / utility AI)

**Evidence.** The repo already runs a GOAP-lite planner in JS (`native/scripts/addons/bots/planning.js`).
`BehaviorTree/BehaviorTree.CPP` is MIT, C++17, depends on TinyXML2, plus Threads and optionally
SQLite/ZeroMQ/flatbuffers (`CMakeLists.txt` lines 7, 88–134), i.e. a heavier build than the problem
needs and not native to a QuickJS-driven design. The decision layer in YaPB is a priority task system
(`TaskId`/`TaskPri`, `src/behavior.cpp`), showing that a fixed-priority task stack suffices in
production for this genre.

**Tradeoffs.**
- (+) No change to nav/motor; smaller diff.
- (−) Does not address failures in traversal/stuck recovery, which dominate recent commits.
- (−) A new framework is not needed for what a JS state machine can express; adds dependencies.

### 4.5 Hybrid: external bot for locomotion + combat, ReZE JS for ZE objectives

Combines §4.1 with ReZE's existing scenario knowledge (door/button/boss objectives in
`objectives.js`):
- YaPB handles movement, aiming, firing, stuck recovery, ladders; ReZE calls
  `SetBotGoalOrigin` for objective waypoints and reads `GetBotTask`/`IsBotStuck` for monitoring.
- Needs a nav-source agreement: YaPB goals are resolved against YaPB's graph, so objectives must be
  coordinates the graph can reach (`FindNearestNode`, `IsNodeReachable` exist in the API).
- `SetBotSimulation`/`SetBotMovement` let ReZE pause YaPB's control of a bot, for example while a
  scripted action runs.

Tradeoffs: lowest code volume if YaPB behaves acceptably on ZE maps; coupling to a C++ ABI and an
upstream API version; two bot systems to configure; the ReZE nav/planner/learning stack
(~2.7k+ lines under `native/src/bots/bot_nav*` and `bot_telemetry*`) would become redundant for
YaPB-controlled clients.

### 4.6 Not viable on a server (noted for completeness)

Learned policies such as behavioural cloning on CS:GO footage are research projects, not drop-in
GoldSrc server bots; no primary-source evidence of a GoldSrc-compatible, CPU-cheap deployment was
found, so they are excluded.

---

## 5. Comparison

| | YaPB 4.8.x | ReGameDLL zBot | Recast/Detour | New decision layer | Hybrid |
|---|---|---|---|---|---|
| New binary needed | yes (prebuilt i386) | no | yes (build) | maybe | yes |
| License | Unlicense (graphs CC BY-SA 4.0) | MIT repo, per-file GPL-2.0+ headers | zlib | MIT (BT.CPP) | Unlicense/CC BY-SA |
| Auto nav per map | yes (analyzer + graph DB) | yes (`.nav` learn) | custom BSP import | none | via YaPB |
| Door/button/lift aware | doors/breakables/plat/train, `func_button`, Button/Lift flags | not in nav areas | via off-mesh/tile cache (authored) | n/a | partial |
| ZE-specific support | escape-zone, zombie-mod cvar | `bot_zombie` stub | none | none | ReZE JS |
| External goal API | `IBotModule` (`SetBotGoal*`) | CBotManager hook only | n/a (library) | n/a | yes |
| Replaces ReZE nav/motor | yes | yes | nav only | no | yes for those clients |

---

## 6. Integration constraints for the Metamod + QuickJS module

- Only one controller per fake client: either ReZE's `pfnRunPlayerMove` motor or the external bot.
- `yapb.so` is ELF32/i386 (verified for 4.8.1432), compatible with the module's 32-bit target.
- A C++ virtual interface across modules requires matching toolchain/ABI. Mitigation available in
  principle: the AMXX module is itself C++ and uses it the same way.
- Pinned versions: any move off 4.4.957 changes `scripts/install_assets.py`, its checksums and the
  `ze_jurassicpark4.graph` artifact handling in `scripts/install/_assets.py`.
- Licensing: vendoring `inc/module.h` (Unlicense) is unencumbered; shipping or re-hosting community
  graphs carries CC BY-SA 4.0 attribution/share-alike duties; borrowing ReGameDLL code needs per-file
  header review.

---

## 7. Recommended migration

### 7.1 Phase 0 — spike, do not replace production

Pin YaPB 4.8.x only in an isolated branch/configuration and prove both its analyzer and a community
graph. Add a minimal native adapter only if YaPB's ordinary goals are inadequate:

- `AddBot` / quota ownership;
- `SetBotGoalOrigin` and task/status inspection;
- `SetBotMovement` / `SetBotSimulation` for scripted actions;
- stuck/reachability diagnostics.

One controller must own each bot. Do not run `reze::bots::Tick()` and YaPB movement for the same
fake client.

### 7.2 Phase 1 — simplest useful product behavior

After the Phase 0 gates pass, enable YaPB as the candidate/default locomotion-combat backend behind a
feature flag. Keep a small ReZE task director with this priority:

1. board/ride an active escape vehicle or enter an escape zone;
2. execute the next known map action (button, shootable, touch trigger or door wait);
3. complete a direct stage movement goal;
4. engage, defend or break an objective;
5. follow a real human on the same causal route;
6. roam without inventing a "progress gap."

For curated maps, store the task sequence and its observable completion transitions in map config;
the task is not merely a coordinate. Compare this against a generic state-transition observer rather
than claiming that authored data is universally required. For unknown maps, fail conservatively:
YaPB combat/roam plus real-human following is better than claiming zero-config autonomy through
unreliable heuristics.

Ownership must be exclusive and explicit:

- YaPB creates and moves YaPB-owned bots; ReZE no longer calls `create` for that backend.
- Existing ReZE bots are kicked before switching a server to the YaPB backend; they are not
  transferred with `setExternalControl`.
- The native `bots::Tick()` motor only sees slots marked by `bots::Create()`. A delegated client
  must never be inserted into that registry while YaPB controls it.
- ReZE observes YaPB bots through the adapter and may set goals, but it must not synthesize
  `RunPlayerMove()` input for them.

### 7.3 Phase 2 — remove only proven-redundant systems

After gameplay scenarios pass:

- remove the ReZE fake-client motor, nav grid/planner, live nav snapshot and custom learning graph
  for YaPB-controlled bots;
- retain only shared map semantics and event hooks that produce ZE goals;
- keep population policy, diagnostics and the YaPB adapter;
- reduce JavaScript planning to lifecycle and task selection rather than movement policy.

That should remove several thousand lines and most of the "one more traversal fix" maintenance loop.

### 7.4 Acceptance gate

Run at least `ze_jurassicpark4`, one narrow/parkour map and one mixed boss/vehicle map. For each
candidate backend, record the same gameplay outcomes:

| Measure | Provisional pass/fail evidence |
|---|---|
| Progression | All scripted required map actions are observed at least once per round through the matching door/trigger/stage event |
| Completion | At least 6 of 8 initially human bots reach the final escape/vehicle or complete the scripted boss outcome before the normal map deadline in 3 of 3 clean rounds |
| Stuck rate | At most 1 of 8 bots remains below 32 units of displacement for more than 5 seconds on a persistent goal after its recovery routine |
| Combat | Median time-to-first-contact and infections/defends per bot-minute are no worse than the current measured baseline by more than 20% |
| Server cost | At 15 and 31 bots on native x86_64, p95 added frame cost is no more than 1 ms or no more than 10% above the current measured baseline, whichever is larger |
| Reliability | Zero crashes, JS exceptions, command-expiry cascades or reports of two controllers driving one client |
| Repeatability | The completion and stuck criteria pass in at least 5 cold rounds, with generated-graph and community-graph results reported separately |

These limits are intentionally conservative starting points, not upstream SLAs. Record the current
backend baseline first; a release gate may only be tightened with measured native x86_64 evidence.

Do not use `travel_max`, graph-node count or `progressed` as the completion criterion.

## 8. Suggested verification (measurement only, not a change)

To replace the unverified items with facts before any decision:
1. On an isolated test port (never the live port), run YaPB 4.8.x with `graph_analyze_auto_start 1` on
   `ze_jurassicpark4` and record: graph generation time, nodes, whether human-reachable objective
   points are reachable, and how often bots get stuck.
2. Repeat with the community `ze_jurassicpark4.graph` from `yapb/graph`.
3. Compare movement and frame-cost data against the existing CHANGELOG 1.9.1 scenario (6–8 of 8 bots
   reaching a safe point in 30 s), while treating that only as the current locomotion baseline.
4. Apply the Phase 0/1 gameplay acceptance gate from §7.4 before allowing a default switch.

---

## 9. Unverified / gaps

- How YaPB behaves on ZE maps (button chains, boss triggers, timed doors) — no evidence either way.
- Quality of YaPB's analyzer output on large, vertical, trigger-heavy ZE maps.
- Whether the zBot `bot_zombie` cvar has any further effect beyond the `Attack()` early return.
- Complete list of ReGameDLL bot hooks in `IReGameApi` (only `CBotManager_OnEvent` checked).
- Recast/Detour: no GoldSrc BSP importer reference found; i386 build not attempted.
- Source SDK (NextBot) and other Metamod bots (podbot-mm, jk_botti, RealBot) were not evaluated.
- No exact upstream commit SHA was pinned for the "master" statements; the line numbers are approximate.
- ReAPI (GPL-3.0 per repository metadata) bot natives were not inspected.
