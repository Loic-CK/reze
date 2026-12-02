# ReZE Native — Autonomous Zombie Escape Bot Architecture

**Status**: Phases 1-4 implemented; authoritative native x86_64 gameplay and performance validation remains map-specific
**Target Runtime**: ReZE Native (`reze_mm_i386.so`, Metamod-R + ReHLDS + ReGameDLL_CS + QuickJS-ng)  
**Related Docs**: [NATIVE_ARCHITECTURE.md](NATIVE_ARCHITECTURE.md) · [MODDING_GUIDE.md](MODDING_GUIDE.md) · [OPERATIONS.md](OPERATIONS.md)

---

## Implementation contract (1.6.0)

The four phases below describe the design goals, not a guarantee that every
third-party map is solvable or that the performance targets have been measured.
The implementation is map-independent: it reads BSP objectives and live entities,
validates movement with hull/support traces, and adds surviving real-player
routes. It contains no Jurassic Park-specific route table. Unsupported scripted
mechanics, absent/unsafe paths, and unknown denial topology fail closed; bots
may stop rather than run into a drop or strand real teammates.

- Native bots are the fresh-install default. `--with-yapb` retains optional
  compatibility; existing installations keep their Metamod configuration.
- The native motor runs at 60 Hz. Commands expire after **1.5 seconds** without
  refresh and reset on spawn. Fire requires reaction delay, weapon readiness,
  aim alignment and line of sight. Dead, frozen or idle bots cannot keep firing.
- Five bots are planned per 10 Hz tick: about 3.3 updates/sec at 15 bots and
  1.6 at 31 bots. Navigation is capped at ten queries per planner tick, with
  short-lived per-bot path caches. Incoming `waypointKinds` preserve jump,
  double-jump, crouch, ladder and water transitions through path smoothing.
- Path search uses Dijkstra (A* with zero heuristic), because shortcut portals
  make Euclidean distance an inadmissible heuristic. Dynamic blockers and
  traversal capabilities are checked at query time; unreachable endpoints are
  never appended to partial paths.
- Combat uses bounded visible contacts; lost enemies are searched at their last
  seen positions for 2.5 seconds, not their hidden live positions. Blindness
  suppresses target acquisition and firing. Grenades retain their selected
  weapon through press/release and await the real throw event, with a timeout.
- Laser evasion predicts the whole moving segment, including long beams. Boss
  telegraphs expose slam radius, charge lane and vortex timing to the planner.
- Shop purchases use ordinary earned-credit/limit checks. Materia uses normal
  pickups and cooldowns, yields nearby items to real players, and prioritizes
  useful casts. No credits or items are granted through admin bypasses.
- Bridge denial compares route costs and rejects unknown routes or stranded
  real players. Departure waits for the real human crew; brush interactions
  honor touch/use/damage activation rather than assuming a timed press worked.
  Route checks are spread across planner ticks while the ten-query tick budget
  remains enforced.
- Boss loadout changes replace firearm slots without refilling grenades or
  round-limited inventory.

Focused behavior checks:

```bash
python3 -m unittest discover -s tests -p 'test_bot_*.py'
./scripts/docker.sh image
./scripts/docker.sh --include-untracked verify
./scripts/docker.sh --include-untracked test tests/reze_native_bots.scenario tests/reze_native_bots_soak.scenario
```

The Docker runner builds Linux i386 and isolates all HLDS tests on **27099**,
without published ports or host runtime mounts. Use `--include-untracked` only
while testing new source files before they are added to Git. Population/movement
and synthetic tests do not establish full autonomous escapes, PvP fairness, or
native-frame performance; those require representative map playtests and
native-Linux measurements. The 31-bot scenario covers population, reload, drain
and a bot-only learning isolation check, not a real-player learning session.

---

## 1. Goals & Locked Design Decisions

Generic CS 1.6 bots (such as YaPB) are built for defuse/hostage gameplay: they require hand-authored `.graph` waypoint files per map, do not understand Zombie Escape triggers, vehicles, breakable bridges, bosses, or swept lasers, and conflict with ReZE's dynamic zombie class models.

ReZE Native's custom bot system replaces external bot dependencies with **100% autonomous, map-aware human and zombie bots** tailored specifically to fast-paced CS 1.6 Zombie Escape:

| Area | Locked Decision |
|---|---|
| **Population & Auto-Fill** | Designed primarily for waiting/low-pop hours (`real_players + bots = target_total`, default **`15`**, owner-configurable via [`configs/reze/bots.json`](../configs/reze/bots.json)). Dynamically adds and removes bots as real players join or disconnect. |
| **Autonomy & Pace** | **100% autonomous.** Bots operate independently without relying on `/leader` or `/mark` radio commands, matching fast-paced CS 1.6 ZE flow. |
| **Locomotion & Movement** | **No bhop.** Bots **do** switch to knife when sprinting between holds, use selective double-jump (when enabled in [`core.json`](../configs/reze/core.json)), backpedal while firing at zombies, crouch-tank knockback as zombies, and navigate ladders, water, and crouch vents. |
| **Real-Round Parity** | Bots participate normally in Mother Zombie selection, zombie classes ([`classes.json`](../configs/reze/classes.json)), weapons ([`weapons.json`](../configs/reze/weapons.json)), shop items ([`items.json`](../configs/reze/items.json) / [`shop.js`](../native/scripts/modules/shop.js)), grenades, Materia ([`materia.js`](../native/scripts/addons/materia.js)), bosses ([`bosses.js`](../native/scripts/addons/bosses.js)), and swept lasers ([`laser_engine.cpp`](../native/src/laser_engine.cpp)). |
| **Skill Tiers & Archetypes** | Three skill tiers (**`casual`**, **`regular`**, **`veteran`**) governing aim smoothness, reaction time, knife-running discipline, laser dodge rate, grenade/jump-bomb timing, and boss kiting. Combined with human archetypes (**Runner**, **Defender**, **Flex**) and zombie archetypes (**Rusher**, **Flanker**, **Tank**). |
| **Real-Player Round-Skip Rule** | If **all real players are dead** (and none are pending `zombie_respawn`), auto-skip the round after a short grace delay (`2.5s`) so real players do not wait on bot-only escapes. If any real player is **alive as a zombie** (or pending zombie respawn), the round **continues normally** so real zombies can hunt escaping human bots. |
| **Learning Scope** | **Strictly local per server** — no centralized cross-server telemetry sharing (every server runs different maps, knockback/gravity settings, and addons). Learns automatically from real human players (never from bot traces) with higher trust weight for veteran/trusted players and anti-grief team-outcome validation. |

---

## 2. High-Level Architecture & C++20 / QuickJS Split

Following ReZE Native's core rule from [NATIVE_ARCHITECTURE.md](NATIVE_ARCHITECTURE.md) — **C++ owns the 60 Hz hot loop; QuickJS owns ZE tactics and game rules** — all frame-critical bot simulation runs in pure C++20 translation units that include **only** [`engine_api.h`](../native/src/engine_api.h) (zero HLSDK/ReGameDLL macro pollution, matching [`boss_motor.cpp`](../native/src/boss_motor.cpp) and [`laser_engine.cpp`](../native/src/laser_engine.cpp)).

```mermaid
flowchart TD
    subgraph "Native C++20 (reze_mm_i386.so)"
        BSP["bsp_parser.cpp (Extended)\nCausal Entity DAG + Vehicles + TPs"]
        WORLD["bot_world.cpp\nLive Entity State Tracker\n(Doors, Breakables, Trains, TPs)"]
        TELEM["bot_telemetry.cpp\nReal-Player Ring Buffer\nAnti-Grief Filter + Async Flush"]
        NAV["bot_nav.cpp\nStage-Keyed Tactical Nav-Graph\nDynamic A* + Precondition Solver"]
        MOTOR["bot_engine.cpp (60 Hz)\nFakeClient Lifecycle + pfnRunPlayerMove\nAim Curves, Steering, Knife-Run, Ladders"]
    end

    subgraph "QuickJS-ng (5-10 Hz Staggered)"
        BRAIN["addons/bots.js\nQuota, Round-Skip, Skill Profiles\nGOAP-Lite / Utility Planner"]
        REZE["ReZE Subsystems\ndirector.js, classes.js, shop.js,\nbosses.js, lasers.js, materia.js"]
    end

    BSP --> WORLD
    BSP --> NAV
    WORLD --> NAV
    TELEM -->|"Round/Map End\nOutcome-Weighted Merge"| NAV
    NAV -->|"Paths + Sub-Goals\n(Break/Press/Board/TP)"| BRAIN
    REZE --> BRAIN
    BRAIN -->|"BotCommand\n(Goal, Aim, Fire, Weapon, Action)"| MOTOR
    MOTOR -->|"pfnRunPlayerMove"| HLDS["ReHLDS / ReGameDLL"]
```

### Module Interfaces (`engine_api.h` & `reze.bots.*`)

- **C++ namespaces in [`native/src/engine_api.h`](../native/src/engine_api.h)**:
  - `reze::bots`: fake-client spawn/kick/identity, per-slot `BotCommand` / `BotState`, `Tick(gameTime)` pumped from `MM_StartFrame` in [`plugin.cpp`](../native/src/plugin.cpp).
  - `reze::bot_world`: live dynamic entity snapshots (doors, breakables, vehicles, teleports, buttons) refreshed at 10 Hz via [`reapi_bridge.cpp`](../native/src/reapi_bridge.cpp).
  - `reze::bot_nav`: stage-keyed nav-graph queries, A* pathing with precondition sub-goals (`BREAK`, `PRESS`, `BOARD`, `TELEPORT`), and cold-start frontier fallback.
  - `reze::bot_telemetry`: post-`pfnCmdEnd` movement capture (real players only), delayed survival validation, round-boundary navigation publication, and async atomic persistence.
- **JS bindings in [`native/src/js_bindings.cpp`](../native/src/js_bindings.cpp)** (`reze.bots.*` + [`native/scripts/types/reze.d.ts`](../native/scripts/types/reze.d.ts)):
  - `reze.bots.create(name, opts)`, `reze.bots.kick(id, reason)`, `reze.bots.isManaged(id)`
  - `reze.bots.setCommand(id, cmd)`, `reze.bots.getState(id)`
  - `reze.bots.getWorldSnapshot()`, `reze.bots.planPath(from, to, opts)`
  - `reze.bots.configureLearning(opts)`, `setLearningContext(stage, active)`, `beginLearningRound()`
  - `reze.bots.setPlayerTrust(playerId, weight, rehabilitate?)`, `invalidatePlayerLearning(id)`
  - `reze.bots.recordOutcome(...)`, `getTacticalHint(...)`, `resetMapGraph()`, `getLearningStats()`

---

## 3. Native Fake-Client & 60 Hz Motor (`native/src/bot_engine.cpp`)

### 3.1 Fake-Client Lifecycle & Slot Hygiene
- **Creation**: Calls `g_engfuncs.pfnCreateFakeClient(netname)`, drives standard ReGameDLL join flow (`ClientConnect`, `ClientPutInServer`, `ForceJoinPlayerTeam`), and latches `g_isRezeBot[id] = true` in [`reapi_bridge.cpp`](../native/src/reapi_bridge.cpp) so `IsPlayerBot(id)` remains reliable even though `CBasePlayer::Spawn` clears `FL_FAKECLIENT`.
- **Zero Model Conflict**: Unlike YaPB, ReZE owns bot spawn and model assignment directly in [`classes.js`](../native/scripts/modules/classes.js) — eliminating delayed model reapply hacks when YaPB is disabled.
- **Graceful Population Scaling**: When real players join and `real + bots > target_total`, removal priority is:
  1. Dead or spectator bots.
  2. Trailing bots farthest from active combat/objectives.
  3. Alive bots not currently holding a critical choke or carrying Materia.

### 3.2 60 Hz Input Synthesis (`pfnRunPlayerMove`)
Driven every server frame from `MM_StartFrame` with exact clamped frame `msec` (`viewangles`, `forwardmove`, `sidemove`, `upmove`, `buttons`, `impulse`):

- **Locomotion Modes**:
  - `RUN_TO`: Sprints forward along the active steering vector. Automatically equips `weapon_knife` when `sprintKnifeAllowed` is true and no immediate firing threat or breakable target requires guns.
  - `BACKPEDAL_SHOOT`: Faces the zombie/boss threat behind while moving along the retreat vector (`forwardmove`/`sidemove` projected onto current view yaw), giving authentic CS 1.6 ZE knockback cover.
  - `RIDE_ENTITY`: Tracks a moving `func_tracktrain` / `func_plat` entity (`groundentity == vehicleEnt` or inside safe interior bbox), keeping relative position inside walkable bounds while aiming outward at boarding ramps.
  - `CLIMB_LADDER` / `SWIM`: Detects `MOVETYPE_FLY` (ladders) and `waterlevel >= 2` (water), adjusting pitch and `IN_FORWARD` / `IN_JUMP` / `upmove` cleanly so bots climb and swim without slipping off.
  - `EXECUTE_JUMP` / `DOUBLE_JUMP` / `CROUCH_VENT`: Executes timed takeoff `IN_JUMP`, mid-air double-jump release/re-press near jump apex when an edge or laser requires vertical clearance, or `IN_DUCK` when low-ceiling traces or edge metadata demand crouching.
- **Local Reactive Steering**:
  - 8-ray hull whiskers (reusing the [`boss_motor.cpp`](../native/src/boss_motor.cpp) obstacle-avoidance pattern) for smooth wall sliding, teammate separation where semiclip is off, and step clearance.
  - **Stuck Detection & Recovery**: Monitors 2D progress vs. intended speed over a `1.2s` window; escalates from jump-crouch wiggle -> lateral strafe clear -> local re-path -> ReZE's `TryUnstuckPlayer(id)` fallback.

### 3.3 Human-Like Aim, Knockback Counterplay & Anti-Boost-Grief
- **Critically Damped Aim Spring**: View angles smoothly converge toward target points with clamped angular velocity (`deg/s`), tier-scaled reaction latency (`120–320 ms`), micro tracking noise, and recoil-controlled bursts — never robotic instant snapping.
- **Anti-Boost-Griefing (Humans)**: Before firing at an airborne zombie, evaluates `dot(bulletDir, dirToHumanPlatform)`. If knockback impulse (`airborne_mult: 1.20` in [`core.json`](../configs/reze/core.json)) would launch the zombie upward onto a human hold platform, bridge, or helicopter, `regular`/`veteran` bots briefly hold fire or aim to push sideways/downward instead.
- **Knockback Counterplay (Zombies)**: Because ReZE applies `duck_mult: 0.75` vs. `airborne_mult: 1.20`, `regular`/`veteran` zombie bots intentionally crouch-push (`IN_DUCK`) into sustained gunfire rather than jumping straight into knockback, reserving jumps for obstacle clearance and `jump_bomb` breaches.

---

## 4. Causal Map Understanding (`bsp_parser.cpp` + `native/src/bot_world.cpp`)

Trajectory replay alone fails whenever map state changes (a gate closes, a bridge breaks, a helicopter moves). Bots combine static BSP entity analysis with live runtime entity inspection to genuinely **understand** map mechanics from Round 1.

### 4.1 Extended BSP Causal DAG (`native/src/bsp_parser.cpp`)
[`bsp_parser.cpp`](../native/src/bsp_parser.cpp) already parses GoldSrc BSP v30 `LUMP_ENTITIES` and `LUMP_MODELS` (brush bounds and `multi_manager` target wiring). Extending it at `map_start` builds a **bidirectional causal entity graph** (`forwardOutputs` + `reverseActivators`):

- **Doors & Gates** (`func_door`, `func_door_rotating`, `func_wall_toggle`):
  - Linked backward to every `func_button`, `func_rot_button`, `trigger_once`, `trigger_multiple`, and `multi_manager` that opens, closes, or toggles them (including activation method: `+use` vs. `SF_BUTTON_DAMAGE_ACTIVATES`, delay, and cooldown).
- **Breakables** (`func_breakable` with `health > 0`):
  - **Obstacle Breakable**: Blocks a walkable corridor, doorway, or vent (`solid` floor beneath) → must be destroyed to pass.
  - **Denial Bridge**: Spans a large drop (`> 128u`) or sits above a `trigger_hurt` → humans cross first, then shoot to drop pursuing zombies.
  - **Boss Breakable**: High HP (`>= 3000` or boss-named, matching [`mapprofile.js`](../native/scripts/modules/mapprofile.js)).
- **Escape Vehicles & Elevators** (`func_tracktrain`, `func_train`, `func_plat`):
  - Traces `path_track` / `path_corner` chains to determine boarding origin, total travel distance, intermediate stops, final escape destination, and safe walkable deck/cabin bounds (filtering out intersecting `trigger_hurt` volumes such as rotor blades or undercarriages).
- **Zombie Shortcut Teleports** (`trigger_teleport` → `info_teleport_destination`):
  - Mapped as directed zero-cost portals in the nav graph whenever the trigger is active.

### 4.2 Live World State (`bot_world.cpp`) & GOAP-Lite Precondition Solver
At 10 Hz, `bot_world.cpp` polls live `edict_t` state for all tracked map entities (`solid`, `health`, `origin`, `velocity`, `toggle_state` / open-closed phase, button cooldown, teleport active flag). Nav-graph edges intersecting dynamic brushes carry `{ entId, kind }`.

When A* encounters a blocked edge, the precondition solver evaluates real causal chains:
1. **Closed Gate (`BLOCKED_DOOR`)**:
   - Compares open detour path cost vs. `cost(reach activator button) + press + cost(return to gate)`.
   - Supports recursive chains: e.g., **zombie gate closes → zombie bot backtracks → `BREAK(breakable_vent)` → `PRESS(btn_zm_open)` → gate opens → resume path to humans**.
2. **Intact Breakable (`BLOCKED_BREAKABLE`)**:
   - Adds time-to-break cost (`ent.health / botDPS`) and emits `BREAK(ent)` (shoot for humans, slash for zombies).
3. **Escape Vehicle (`BOARD_ENTITY`)**:
   - Targets the vehicle's **live** `origin` + safe deck offset rather than a stale static point; switches to `RIDE_ENTITY` once aboard; disembarks when the vehicle halts at an intermediate `path_track`.
4. **Zombie Forward Teleport (`TELEPORT_SHORTCUT`)**:
   - Respawned or trailing zombies (`dist > 1200u` behind frontline) treat active forward `trigger_teleport` volumes as high-priority portals in A*.

---

## 5. Local Per-Server Telemetry & Tactical Nav-Graph (`bot_telemetry.cpp` + `bot_nav.cpp`)

Player telemetry teaches bots the unwritten ZE meta unique to **this server's** maps, knockback values, and custom plugins: exact jump-crouch spots, effective defend lines, winning grenade angles, weird multi-brush helicopters, and which bridges players actually break.

### 5.1 Real-Player Capture (`bot_telemetry.cpp`)
- Post-`pfnCmdEnd` records actual movement, not raw client intent, only during
  active rounds. Bots, HLTV, dead/frozen/noclip players and moving-platform
  passengers are excluded.
- Each slot has a fixed 1024-entry ring. Keyframes are sampled at most 20 Hz
  after 64 units of motion or a movement-kind transition. At most eight mature
  samples are processed per capture.
- Samples wait six seconds before acceptance. Death, infection, spawn,
  disconnect, stage changes, invalid speed, discontinuities and trust revocation
  discard pending evidence. Stage transitions do not shortcut survival checks.
- Takeoff/landing pairs distinguish real air-jump execution from repeated jump
  presses. Teleports and vehicle motion are **not** inferred as walk edges;
  these mechanics come from the live BSP-derived navigation graph.

### 5.2 Stage-Keyed Spatial Graph & Bounded Disk Storage
- Local file: `cstrike/addons/reze/data/bot_maps/<map>.rzn`. RZN1 uses explicit
  little-endian fields, a checksum and a full BSP fingerprint. At 2,500 nodes
  and 8,000 edges the payload is about **322 KB**, not the original 250 KB target.
- Nodes are keyed by `(stage, team, floor(x/64), floor(y/64), floor(z/32))`.
  They store position, aim and defend/grenade/denial/grief/hazard weights. Edges
  store endpoints, movement kind, weight, distinct-round count and last round.
- A route earns evidence at most once per round. Only routes with evidence in
  at least two rounds influence navigation, and new geometry still needs live
  feasibility checks. Promotion is capped at 256 segments per graph rebuild;
  learned geometry cannot invent teleports, doors or vehicle portals.
- Navigation publication happens at round boundaries, load, configuration and
  reset, **never on each player's movement tick**. Graph caps reject excess
  evidence with a visible `capacityDrops` counter. Round-boundary compaction
  reclaims weak edges, one-round edges older than eight rounds, routes unused
  for 32 rounds, and orphan nodes without meaningful tactical outcomes.
- Disk operations, including BSP hashing, run on a joined worker thread.
  Checkpoints coalesce, use `fflush`/`fsync` and atomic rename, and carry reset
  epochs so an in-flight save cannot resurrect cleared data. Unchanged graphs
  are not rewritten. No names, SteamIDs, IPs or chat are stored.
- Bad format/checksum/fingerprint files are quarantined as `.rejected`;
  an existing quarantine is never overwritten. Transient I/O failures preserve
  the original and disable writes for the session, reporting the error.
- `session_decay` defaults to `0.985` and applies once on map load. Runtime
  physics/config changes are not fingerprinted; reset stale habits manually
  with `reze_bot_graph_reset` after major rule changes.

### 5.3 Anti-Grief Filter & Veteran Trust Weighting
To avoid the **"Griefer Survival Paradox"** (where a player who closes a door on teammates survives and would falsely teach bots to grief):

- Standard real-player trust is 1; RPG level 15+ defaults to 2, configurable up
  to 2.5. `reze_bot_trust` explicitly sets/reinstates trust. Unsafe bridge
  denial revokes trust for the connection; automatic level/round updates cannot
  restore it. This is not an identity-based ban: disconnect clears slot trust.
- Grenade observations require an actual affected zombie and subsequent
  thrower survival. Defense observations require dealt damage and survival.
  Pending outcomes never survive a life/team/stage change.
- Bridge reinforcement requires safe route topology, at least 60% of humans
  ahead, no real human stranded, subsequent teammate survival and a pursuing
  zombie delayed/killed. Unknown topology earns no reward. This conservative
  heuristic is not proof of causation or immunity to coordinated poisoning.
- Grief/hazard weights penalize local tactics; navigation still validates
  learned segments independently rather than trusting their scores blindly.

---

## 6. Autonomous ZE Tactical Planner (`addons/bots.js` & `configs/reze/bots.json`)

To keep QuickJS overhead negligible, `addons/bots.js` staggers high-level planner updates across `10 Hz` ticks (evaluating `3–5` bots per tick → each bot re-plans at `~2–3 Hz`, while `bot_engine.cpp` executes aiming, firing, and steering continuously at `60 Hz`).

### 6.1 Skill Tiers & Behavioral Archetypes

| Tier | Reaction Time | Aim Tracking & Burst | Knife-Run Discipline | Laser Dodge Rate | Zombie Knockback Play |
|---|---|---|---|---|---|
| `casual` | `260–340 ms` | Wider spread, slower turn clamp | Occasional late switch | `~55–65%` | Standard pursuit |
| `regular` | `170–240 ms` | Solid tracking, burst control | Switches cleanly on rotations | `~75–85%` | Crouches under heavy fire |
| `veteran` | `110–160 ms` | Tight lead & headshot bias | Immediate knife-sprint & pre-aim | `~90–95%` | Crouch-tanks, smart jump-bombs & flanks |

- **Human Archetypes**:
  - **Runner** (`35%`): Knife-runs to the front, presses unactivated progression buttons, scouts and boards escape vehicles early.
  - **Defender** (`45%`): Holds the rear of the human group, backpedal-fires for knockback, throws frost/napalm nades into chokes, executes safe bridge/door denial once teammates are clear.
  - **Flex** (`20%`): Switches dynamically between Runner and Defender based on proximity of pursuing zombies.
- **Zombie Archetypes**:
  - **Rusher** (`45%`): Fastest route to humans; triggers `jump_bomb` / `madness` to breach dense holds.
  - **Flanker** (`35%`): Prefers secondary vents, breakable shortcuts, and open-button detours when the primary choke is heavily defended.
  - **Tank** (`20%`): Selects `zm_heavy`, leads pushes while crouch-tanking knockback.

### 6.2 Decision Priority Stacks

**Human Bot Stack (Top = Highest Priority)**
1. **Immediate Survival**: Evade active swept lasers (jump or duck based on laser Z-height and tier dodge roll) and boss AoE telegraphs.
2. **Escape / Vehicle Boarding**: Enter final escape zone or board active escape vehicle (`BOARD_ENTITY` / `RIDE_ENTITY`) when countdown/departure triggers.
3. **Combat & Knockback Cover**: If zombies are within threat range (`~550–850u` depending on archetype), backpedal-shoot, reload safely, or toss frost/napalm grenade at clustered zombies.
4. **Boss Fight**: Kite while maintaining line-of-sight DPS on active ReZE bosses or boss breakables.
5. **Safe Tactical Denial**: If `humans_safely_past >= 80%` (and no real player is still crossing unless zombies are already on top of them) and zombies are within `450u` behind a denial bridge or closable gate, break/close it and immediately knife-sprint forward.
6. **Objective Progression**: Knife-run along the stage-aware nav-graph toward the next unpressed progression button, breakable obstacle, or escape point.

**Zombie Bot Stack**
1. **Shortcut Catch-Up**: If newly respawned or `> 1200u` behind humans, take the nearest active forward `trigger_teleport`.
2. **Infection Melee**: Within close range (`< 96u`), track target and slash (`IN_ATTACK` / `IN_ATTACK2`).
3. **Breach / Causal Bypass**: If blocked by a closed gate, execute causal sub-goal (`BREAK` -> `PRESS` -> return); if pinned by heavy knockback, crouch-advance, pop `jump_bomb` / `madness`, or re-route via Flanker branch.
4. **Pursuit**: Follow human heat/nav edges directly toward the frontline.

### 6.3 Economy, Shop, Weapons & Materia Parity
- **Weapons**: Picks role-fit loadouts from [`weapons.json`](../configs/reze/weapons.json) (e.g., `p90` / `m249` / `xm1014` for Defenders, `p90` / `m4a1` / `mp5` for Runners, `awp` / `m249` when a boss stage is active).
- **Shop**: Spends real earned credits in [`shop.js`](../native/scripts/modules/shop.js) using contextual utility scoring (`frost_grenade`, `napalm_grenade`, `anti_armor`, `adrenaline` for humans; `jump_bomb`, `madness`, `hp_surge`, `infect_bomb` for zombies). Respects all ReZE limits (`limit_per_round`, `limit_global_round`, cooldowns) and enforces a staggered human-like buy delay (`3–12s` into active round) so bots never frame-0 snipe global-limit items away from real players.
- **Materia**: Bots can pick up unclaimed Materia and trigger casts contextually (Ice/Wind/Earth when zombies breach close range; Heal when nearby humans drop below 65% HP), subject to standard cooldowns.

### 6.4 Real-Player Round-Skip Guard
Evaluated at `1 Hz` during `ACTIVE` gameplay (`bots.round_skip.enabled: true`):
1. Inspect all connected real players (`!bot && !hltv`) assigned to CT or Terrorist.
2. Count:
   - `realHumansAlive` (`team == CT && alive`)
   - `realZombiesAlive` (`team == TERRORIST && alive`)
   - `realPendingRespawn` (dead real players queued under `core.zombie_respawn` when `enabled && infect_dead_humans`, respecting `delay: 3.0s`)
3. **Trigger skip** only when `realPlayersInTeams > 0` AND `realHumansAlive === 0` AND `realZombiesAlive === 0` AND `realPendingRespawn === 0` continuously for `skip_grace_seconds` (`2.5s`).
4. **Never skip** while any real player is alive as a zombie (or about to respawn as one), ensuring real zombie players always get to hunt surviving human bots.

### 6.5 Configuration (`configs/reze/bots.json`) & Commands

```json
{
  "enabled": true,
  "fill": {
    "target_total": 15,
    "min_bots": 0,
    "max_bots": 24,
    "join_delay_sec": 1.0,
    "kick_prefer_dead": true
  },
  "round_skip": {
    "enabled": true,
    "grace_seconds": 2.5
  },
  "skills": {
    "casual": 0.25,
    "regular": 0.50,
    "veteran": 0.25
  },
  "learning": {
    "enabled": true,
    "influence_nav": true,
    "max_nodes_per_map": 2500,
    "max_edges_per_map": 8000,
    "session_decay": 0.985,
    "trusted_rpg_level": 15,
    "trusted_weight": 2.0
  },
  "shop": {
    "enabled": true,
    "min_buy_delay_sec": 4.0,
    "allow_global_limit_items": true
  }
}
```

Console/admin commands:
- `reze_bot_target_total <n>` — set `real_players + bots` target (`15` default).
- `reze_bot_quota <n>` — fixed bot count override (`-1` = use `target_total` auto-fill).
- `reze_bot_add [team] [tier]` / `reze_bot_kick <name|all>` — manual control.
- `reze_bot_debug <real-player-slot|0>` — private nearby-bot path overlay; `0` disables it.
- `reze_bot_trust <real-player-slot> <0..2.5>` — override/reinstate connection trust.
- `reze_bot_graph_reset` — clear this map's learned graph, preserving BSP navigation.
- `reze_bot_learning` — learning counts, dropped evidence, saved checkpoints and last I/O error.

---

## 7. Cold-Start Fallback & Edge-Case Mitigations

On a brand-new map with **0 recorded rounds**, bots do not sit idle:
1. `bsp_parser.cpp` + `bot_world.cpp` immediately expose spawns, progression triggers, doors, breakables, vehicles, and zombie teleports.
2. Bots combine **BSP objective targeting + pack cohesion + frontier exploration** while C++ reactive steering handles walls, steps, ladders, and vents.
3. After repeated surviving real-player traversal across at least two rounds,
   `bot_telemetry.cpp` can supplement the graph with feasible movement and
   tactical hints; learning does not guarantee an escape within a fixed number
   of rounds and does not synthesize vehicle portals.
4. Server owners can optionally override/pin custom hints in `configs/reze/maps/<map>.json`.

| Edge Case | Mitigation |
|---|---|
| **Griefer closes gate / breaks bridge early & survives** | Denial reinforcement uses **team-wide survival delta** (`>= 60%` humans safely ahead + zombie delay), never single-player survival. |
| **Multi-stage `.bsp` locks Round 1 routes in Stage 3** | Graph nodes/edges are keyed by `stage` and validated against live brush entity states (`solid` / `open` / `broken`). |
| **Bots training on their own mistakes** | `bot_telemetry.cpp` hard-ignores all bot slots (`isBot == true`). |
| **Human gunfire boosts airborne zombie onto hold/heli** | Anti-boost check inspects `dot(bulletDir, dirToHumanPlatform)` before firing at mid-air zombies. |
| **Instant-buy bots stealing `infect_bomb` / Materia** | Staggered buy delay (`4–12s`), respect for all ReZE limits, and contextual Materia casting rather than spam. |
| **Multi-brush helicopter with lethal rotor `trigger_hurt`** | Safe deck bbox computed by subtracting intersecting `trigger_hurt` volumes + learned surviving-player ride offsets. |
| **Bot stuck on ladder / water / crouch vent** | Native 60 Hz `MOVETYPE_FLY` & `waterlevel` handlers + hull height checks + `1.2s` progressive unstuck + `TryUnstuckPlayer`. |
| **Server owner changes knockback or map rules** | Per-session `0.985` graph decay + strictly local per-server `.rzn` storage allow rapid re-adaptation. |

---

## 8. Performance Budget & Phased Implementation Roadmap

### Performance Targets (32-Slot Server at 100 Hz Tick)
- **C++ Bot Motor + Steering + World Poll (`15` bots)**: `< 0.4 ms/frame` average, `< 0.8 ms` peak.
- **QuickJS Staggered Planner (`15` bots)**: `< 0.15 ms` per `10 Hz` tick (`~3–5` bots evaluated per tick).
- **Telemetry Capture**: `< 10 µs/frame` (in-memory ring buffer only; async disk flush off the main thread).
- **Memory Footprint target**: `< 4 MB` RAM per loaded map graph; implemented
  serialized cap is about **322 KB/map**, with additional bounded per-slot rings.

### Phased Rollout & Verification Plan

| Phase | Scope | Isolated Port-`27099` Verification |
|---|---|---|
| **Phase 1: Native Bot Core & Playable MVP** | `bot_engine.cpp` (fake-client lifecycle, 60 Hz `pfnRunPlayerMove`, smooth aim, knife-sprint, backpedal-shoot, ladders/water, double-jump, crouch-on-KB) + `addons/bots.js` (auto-fill to `15`, skill tiers, archetypes, real-round parity, boss/laser dodging, real-player round-skip guard) + `configs/reze/bots.json`. | Standalone, `ze_jurassicpark4`, and 15-bot frame-time stress test (zero YaPB dependency). |
| **Phase 2: Causal Map Understanding** | Extended `bsp_parser.cpp` (reverse causal links, vehicles/tracks, denial bridges, zombie TPs) + `bot_world.cpp` (live 10 Hz brush polling) + `bot_nav.cpp` (dynamic A* + `BREAK`/`PRESS`/`BOARD`/`TELEPORT` sub-goals). | `ze_jurassicpark4` progression/vehicle/gate scenarios + synthetic BSP causal tests. |
| **Phase 3: Local Telemetry & Self-Learning** | Implemented: post-`pfnCmdEnd` ring-buffer capture, delayed survival, anti-grief scoring, veteran trust weights, stage/team quantization, bounded publication and async atomic `.rzn` persistence, plus debug/admin commands. | Unit coverage includes bot exclusion, poisoning rejection, movement kinds, publication, reset, persistence, corruption, quarantine and I/O retention. Real-player trace gameplay remains a native playtest gate. |
| **Phase 4: Polish & Meta Depth** | Implemented: contextual shop/Materia utility, stage/boss loadout switching, anti-boost protection, and incremental denial assessment. Live balance remains data-driven. | Focused regressions and 32-slot soak coverage are implemented; full map balance and native-Linux performance still require the documented playtest runner. |
