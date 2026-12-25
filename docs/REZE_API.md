# ReZE Native QuickJS API Reference

> Generated file. Run `python3 scripts/generate_reze_api.py`; verify with `python3 scripts/generate_reze_api.py --check`.

Embedded QuickJS module (`"reze"`). Types: `native/scripts/types/reze.d.ts`; machine manifest: `docs/reze-api.json`.

## Import and use

```js
import * as reze from "reze";

reze.on("player_spawn", (player) => {
  player.chat("Welcome to ReZE");
});
```

Call `cancel()` only for cancellable pre-hooks. Writable payload fields are meaningful to native code only when listed under **native mutable fields** below; arbitrary JavaScript assignment does not otherwise change engine state.

```js
reze.on("player_take_damage", (event) => {
  event.damage *= 0.5;
  if (event.damage <= 0) event.cancel();
});
```

### Lifecycle constraints

- **entrypoint**: The native host evaluates native/scripts/main.js in a fresh QuickJS context.
- **listeners-and-timers**: Listeners and timers belong to the active context and are not retained by JavaScript objects after reload.
- **prepare_reload**: Dispatched on the old context before the replacement context is evaluated.
- **before_reload**: Dispatched on the old context after the replacement context has initialized successfully, immediately before the context swap.
- **after_reload**: Dispatched on the new context after activation and receives its reload count.
- **persistent-state**: Use reze.state for JSON-compatible in-memory hot-reload state and reze.storage for disk-backed data.
- **watchdog**: Event callbacks execute in-process; keep synchronous handlers short to avoid the native VM watchdog.

## Surface summary

- Runtime exports: 34
- Namespaces: 22
- Enumerations: 5
- Events: 44 (44 typed, 0 source-only)
- Interfaces and records: 84

## Top-level functions

- `clearTimer(timerId: number): void`
- `off<K extends keyof EventMap>(event: K, handler: EventMap[K]): boolean` — Unsubscribe a handler previously registered with `on` (matched by function identity); returns true if a listener was removed.
- `on<K extends keyof EventMap>(event: K, handler: EventMap[K]): () => void` — Subscribe to an engine event; returns an unsubscribe function.
- `registerCommand(name: string, handler: (args: string[]) => void): void` — Register a server/RCON console command handled in JS.
- `registerServerCommand(name: string, handler: (args: string[]) => void): void` — Register a server/RCON console command handled in JS (alias of `registerCommand`).
- `setInterval(fn: () => void, intervalMs: number): number`
- `setTimeout(fn: () => void, delayMs: number): number`

## Namespaces and runtime objects

### `reze.bossMotor`

60 Hz native boss movement motor (context steering + swept hull moves).

| Kind | Member |
|---|---|
| method | `register(entId: number, config: BossMotorConfig): boolean` |
| method | `unregister(entId: number): void` |
| method | `clear(): void` |
| method | `setCommand(entId: number, cmd: BossMotorCommand): boolean` |
| method | `getState(entId: number): BossMotorState | null` |
| method | `pushNearby(entId: number, radius?: number, speed?: number): void` |

### `reze.bots`

Bot brain with selectable GoldSrc fakeclient or YaPB backend.

| Kind | Member | Description |
|---|---|---|
| method | `backend(): "yapb" | "native" | "unavailable"` |  |
| method | `setBackend(backend: "yapb" | "native"): boolean` |  |
| method | `setNativeConfig(difficulty: number, personality: number, thinkFps: number, namePrefix: string): void` |  |
| method | `available(): boolean` |  |
| method | `version(): string` |  |
| method | `list(): number[]` |  |
| method | `count(): number` |  |
| method | `isBot(playerId: number): boolean` |  |
| method | `add(queue?: boolean): boolean` |  |
| method | `kick(playerId: number, reasonOrOptions?: string | BotKickOptions): boolean` |  |
| method | `quota(): number` |  |
| method | `setQuota(count: number): boolean | void` |  |
| method | `setGoal(playerId: number, origin: Vec3): boolean | void` |  |
| method | `setGoalNode(playerId: number, node: number): boolean` |  |
| method | `setMovement(playerId: number, enabled: boolean): boolean` |  |
| method | `setLookAt(playerId: number, origin: Vec3 | null): boolean` |  |
| method | `brainStatus(): BotBrainStatus` | Native navigation and motor state for the current map. |
| method | `setTestOverrides(spec: { disableCombat?: boolean; bypassDoors?: boolean } | null): boolean` | Overrides native combat and door handling for this map. Pass null to reset both. |
| method | `startTrace(seed?: number): boolean` | Starts a .rezetrace on the loaded map. The optional uint32 seed defaults to zero. |
| method | `stopTrace(): { stopped: boolean; path: string; written: number; dropped: number }` | Drains pending records and returns final record counts. |
| method | `traceStatus(): BotTraceStatus` |  |
| method | `startRecording(playerId?: number): boolean` | Zero or omitted selects the first living human on a map with loaded navigation. |
| method | `stopRecording(save?: boolean): { stopped: boolean; saved: boolean; path: string; samples: number }` | Saves by default. A stopped recording can be unsaved if empty or if writing failed. |
| method | `setBrainProfile(profile: BotBrainProfile): boolean` | Each value must be finite and within its BotBrainProfile field range. Invalid profiles leave settings unchanged. Omitted fields reset to defaults. Persists across maps. |
| method | `setBrainEnabled(enabled: boolean): boolean` |  |
| method | `setBrainHold(hold: boolean): boolean` |  |
| method | `setCombatOverride(playerId: number, spec: { aimPos: Vec3; moveGoal?: Vec3; fire?: boolean; ttlSec?: number } | null): boolean` |  |
| method | `getPathNode(playerId: number, offset: number): number` |  |
| method | `setDifficulty(playerId: number, difficulty: number): boolean` |  |
| method | `setPersonality(playerId: number, personality: number): boolean` |  |
| method | `getState(playerId: number): BotState | null` |  |
| method | `hasGraph(): boolean` |  |
| method | `nodeCount(): number` |  |
| method | `findNearestNode(origin: Vec3, maxDistance?: number): number` |  |
| method | `getNodeOrigin(node: number): Vec3 | null` |  |
| method | `getNodeFlags(node: number): number` |  |
| method | `isNodeReachable(srcNode: number, destNode: number): boolean` |  |
| method | `getNodeDistance(srcNode: number, destNode: number): number` |  |
| method | `setChatMode(playerId: number, mode: Exclude<BotChatMode, "invalid">): boolean` |  |
| method | `getChatMode(playerId: number): BotChatMode` |  |
| method | `sendChat(playerId: number, message: string, teamOnly?: boolean, force?: boolean): boolean` |  |

### `reze.bsp`

| Kind | Member |
|---|---|
| method | `getMapData(): BspMapData` |
| method | `getEntities(classname?: string): BspEntityInfo[]` |
| method | `getObjectives(): BspObjectiveInfo[]` |
| method | `getCausalGraph(): BspCausalGraph` |
| method | `parseSynthetic(entityText: string, modelBounds?: BspModelBounds[], mapName?: string): BspMapData` |

### `reze.cvar`

Cvar convenience alias for `server.getCvarFloat/getCvarString/setCvarFloat/setCvarString`.

| Kind | Member |
|---|---|
| method | `getFloat(name: string): number` |
| method | `getString(name: string): string` |
| method | `setFloat(name: string, value: number): void` |
| method | `setString(name: string, value: string): void` |

### `reze.entities`

| Kind | Member |
|---|---|
| method | `byId(ent: number): Entity | null` |
| method | `create(classname: string): Entity | null` |
| method | `createTriggerBox(mins: Vec3, maxs: Vec3, targetname?: string): Entity | null` |
| method | `createSolidBox(mins: Vec3, maxs: Vec3, modelPath?: string, targetname?: string): Entity | null` |
| method | `useEntity(entId: number, activatorId?: number): boolean` |
| method | `fireTargets(targetname: string, activatorId?: number): number` |
| method | `createBoss(spec: BossEntitySpec): Entity | null` |
| method | `destroyBoss(entId: number): void` |
| method | `findByClass(classname: string): Entity[]` |
| method | `findInSphere(origin: Vec3, radius: number): Entity[]` |
| method | `isHullVacant(origin: Vec3, ducked?: boolean, ignoreEnt?: number): boolean` |
| method | `traceLine(start: Vec3, end: Vec3, ignoreEnt?: number, ignoreMonsters?: boolean): TraceLineResult | null` |
| method | `traceHull(start: Vec3, end: Vec3, hullType?: number, ignoreEnt?: number, ignoreMonsters?: boolean): TraceLineResult | null` |
| method | `getWeaponClip(weaponEnt: number): number` |
| method | `setWeaponClip(weaponEnt: number, clip: number): void` |
| method | `getWeaponMaxBpAmmo(weaponId: number): number` |
| method | `getWeaponMaxClip(weaponId: number): number` |
| method | `getWeaponIdByName(classname: string): number` |

### `reze.ezCompat`

Escapers-Zone Zombie Escape AMX Mod X compatibility bridge.

| Kind | Member |
|---|---|
| method | `isAttached(): boolean` |
| method | `setActionHandler(fn: ((kind: string, op: string, p1: number, p2: number, p3: number, f1: number, s1: string) => number | string) | null): void` |
| method | `setRegistryHandler(fn: ((kind: string, id: number) => void) | null): void` |
| method | `getItems(): EzItemRecord[]` |
| method | `getHumanClasses(): EzHumanClassRecord[]` |
| method | `getZombieClasses(): EzZombieClassRecord[]` |
| method | `getGamemodes(): EzGamemodesSnapshot` |
| method | `setGamemodeState(currentId: number, nextId: number): void` |
| method | `getAmbience(): EzAmbienceTrack[]` |
| method | `syncXVars(patch: EzXVarsPatch): void` |
| method | `setWeaponModel(playerId: number, weaponId: number, isWorldModel: boolean, model: string): boolean` |
| method | `removeWeaponModel(playerId: number, weaponId: number, isWorldModel: boolean): boolean` |
| method | `consumeMenuText(kind?: number): string` |
| method | `fireForward(name: string, ...args: unknown[]): number | { result: number; velocity?: Vec3; sound?: string; menuText?: string }` |

### `reze.fx`

| Kind | Member | Description |
|---|---|---|
| method | `beamCylinder(origin: Vec3, radius: number, spriteIndex: number, opts?: { startFrame?: number; frameRate?: number; lifeTenths?: number; width?: number; noise?: number; color?: ColorRgb; brightness?: number; speed?: number; }): void` |  |
| method | `beamFollow(ent: number, spriteIndex: number, lifeTenths: number, width: number, color: ColorRgb, brightness?: number): void` |  |
| method | `beamPoints(start: Vec3, end: Vec3, spriteIndex: number, lifeTenths: number, width: number, color: ColorRgb, brightness?: number, noise?: number, speed?: number): void` |  |
| method | `beamPointsTo(target: number, start: Vec3, end: Vec3, spriteIndex: number, lifeTenths: number, width: number, color: ColorRgb, brightness?: number, noise?: number, speed?: number): void` | Per-player private TE_BEAMPOINTS (target=playerId, bots/HLTV skipped; 0=broadcast). |
| method | `beamEnts(startEnt: number, endEnt: number, spriteIndex: number, lifeTenths: number, width: number, color: ColorRgb, brightness?: number, noise?: number, speed?: number): void` | TE_BEAM between two entity indices (startEnt -> endEnt) with full color/brightness/noise/speed control. |
| method | `killBeam(ent: number): void` | Kills a beam temp-entity previously created via `beamEnts` (TE_KILLBEAM). |
| method | `dlight(origin: Vec3, radius: number, color: ColorRgb, lifeTenths: number, decayRate?: number): void` |  |
| method | `tempSprite(origin: Vec3, spriteIndex: number, scaleTenths?: number, brightness?: number): void` |  |
| method | `sparks(origin: Vec3): void` |  |

### `reze.hide`

| Kind | Member | Description |
|---|---|---|
| method | `setMode(playerId: number, mode: HideMode, radius?: number): void` |  |
| method | `getMode(playerId: number): { mode: HideMode; radius: number }` |  |
| method | `setPlayerMode(playerId: number, mode: HideMode, radius?: number): void` | Alias of `setMode`. |
| method | `getPlayerMode(playerId: number): { mode: HideMode; radius: number }` | Alias of `getMode`. |
| method | `setMask(hostId: number, mask: number): void` | Per-host visibility mask: 32-slot bitmask where bit `i - 1` (i.e. `1 << (id - 1)`) corresponds to player slot `id`, 1..32. A set bit means that player entity is hidden from the host (entity_state_s packing skipped in `MM_AddToFullPack`). |
| method | `getMask(hostId: number): number` |  |
| method | `refresh(): void` |  |

### `reze.hud`

| Kind | Member |
|---|---|
| method | `chat(target: number, text: string): void` |
| method | `centerText(target: number, text: string): void` |
| method | `hud(target: number, opts: HudOptions, text: string): void` |
| method | `dhud(target: number, opts: DhudOptions, text: string): void` |
| method | `barTime2(target: number, durationSec: number, startPercent?: number): void` |
| method | `scenarioIcon(target: number, active: boolean, sprite: string, alpha?: number, flashRate?: number, flashDelay?: number): void` |
| method | `statusIcon(target: number, status: number, sprite: string, r?: number, g?: number, b?: number): void` |
| method | `money(target: number, amount: number, flash?: boolean): void` |
| method | `screenFade(target: number, opts: ScreenFadeOptions): void` |
| method | `screenShake(target: number, opts: ScreenShakeOptions): void` |
| method | `statusText(target: number, line: number, text: string): void` |
| method | `deathMessage(killer: number, victim: number, headshot: boolean, weaponName: string): void` |

### `reze.lasers`

| Kind | Member | Description |
|---|---|---|
| method | `spawn(spec: LaserBeamSpec): number` | Spawns a swept laser beam; returns the positive laser id (0 = full). |
| method | `remove(id: number): boolean` |  |
| method | `clear(): void` |  |
| method | `count(): number` |  |
| method | `list(): LaserBeamInfo[]` |  |

### `reze.lighting`

| Kind | Member | Description |
|---|---|---|
| method | `setGlobal(pattern: string, style?: number): void` | Sets a global light style (pattern is sanitized to lowercase a..z). |
| method | `setPlayer(playerId: number, pattern: string, style?: number): void` | Sets a per-player light style via SVC_LIGHTSTYLE; playerId 0 = global. |
| method | `reset(): void` | Resets light style 0 to "m" (normal lighting). |

### `reze.perf`

| Kind | Member | Description |
|---|---|---|
| method | `nowMs(): number` |  |
| method | `begin(label: string): number` |  |
| method | `end(token: number): number` |  |
| method | `snapshot(): Record<string, { calls: number; avgMs: number; totalMs: number; p95Ms: number; p99Ms: number; maxMs: number }>` |  |
| method | `reset(): void` | Clears all native profiler state (frame window, per-event stats, `begin/end` probe samples). |
| method | `report(): Record<string, unknown>` | Full native perf report (`tag`/`windowSec`/`frames`/`memory`/`vm`/`events`/`probes`) parsed from JSON. |
| method | `vmStats(): VmStats` | Same VM diagnostics snapshot as `server.vmStats()`. |

### `reze.physics`

| Kind | Member | Description |
|---|---|---|
| method | `setFastBhop(enabled: boolean, maxSpeed?: number): void` |  |
| method | `isFastBhop(): boolean` |  |
| method | `getBhopMaxSpeed(): number` |  |
| method | `setNoJumpSlowdown(enabled: boolean): void` |  |
| method | `isNoJumpSlowdown(): boolean` |  |
| method | `setDoubleJump(enabled: boolean, boostZ?: number, allowedPlayerMask?: number, maxAirJumps?: number): void` | `allowedPlayerMask` is a 32-slot bitmask: bit `i - 1` (i.e. `1 << (id - 1)`) = player slot `id`, 1..32 (0xFFFFFFFF = everyone). |

### `reze.players`

| Kind | Member |
|---|---|
| method | `all(): Player[]` |
| method | `alive(): Player[]` |
| method | `byId(id: number): Player | null` |
| method | `count(): number` |

### `reze.radar`

CS 1.6 radar protocol bindings. All messages are sent unreliable (MSG_BROADCAST / MSG_ONE_UNRELIABLE); bots and HLTV are skipped automatically. `target` is a 1-based player slot, `0` = broadcast. Stock CS 1.6 team semantics: - CT clients render `HostagePos` / `HostageK` hostage markers. - Terrorist clients render `BombDrop` / `BombPickup` bomb markers. A message sent to the "wrong" team is simply ignored by that client.

| Kind | Member | Description |
|---|---|---|
| method | `hostagePos(target: number, slotId: number, origin: Vec3, flag?: number): void` | CT radar hostage marker: `flag = 1` adds/updates the marker at `origin`, `flag = 0` removes it. `slotId` is clamped to 1..20 by the native layer. |
| method | `hostageKill(target: number, slotId: number): void` | CT radar: remove the hostage marker for `slotId` (hostage killed or rescued). |
| method | `hostageAlert(target: number, slotId: number, origin: Vec3): void` | CT radar convenience: flash a hostage marker at `origin`, then immediately clear it. |
| method | `bombDrop(target: number, origin: Vec3, planted?: boolean): void` | T radar bomb marker at `origin`; `planted = true` renders the planted-bomb icon, `false` the dropped-bomb icon. |
| method | `bombPickup(target: number): void` | T radar: remove the bomb marker (bomb picked up, defused or exploded). Empty payload. |

### `reze.semiclip`

| Kind | Member | Description |
|---|---|---|
| method | `setMode(mode: SemiclipMode): void` |  |
| method | `getMode(): SemiclipMode` |  |
| method | `setPlayerTeam(playerId: number, logicalTeam: number): void` | logicalTeam: 0=none, 1=human, 2=zombie |

### `reze.server`

| Kind | Member | Description |
|---|---|---|
| property | `readonly version: string` |  |
| property | `readonly mapName: string` |  |
| property | `readonly cstrikeDir: string` |  |
| property | `readonly scriptsDir: string` |  |
| property | `readonly gameTime: number` |  |
| property | `readonly realTime: number` |  |
| property | `readonly maxPlayers: number` |  |
| property | `readonly gameStarted: boolean` |  |
| property | `readonly freezePeriod: boolean` |  |
| property | `readonly roundElapsed: number` |  |
| property | `readonly apiVersions: { rehldsMajor: number; rehldsMinor: number; regameMajor: number; regameMinor: number; }` |  |
| method | `print(msg: string): void` |  |
| method | `command(cmd: string): void` |  |
| method | `changeMap(map: string, landmark?: string): void` | Direct engine level change (pfnChangeLevel); pfnServerCommand rejects map/changelevel from plugins. |
| method | `log(msg: string): void` |  |
| method | `error(msg: string): void` |  |
| method | `getCvarFloat(name: string): number` |  |
| method | `getCvarString(name: string): string` |  |
| method | `setCvarFloat(name: string, value: number): void` |  |
| method | `setCvarString(name: string, value: string): void` |  |
| method | `endRound(status: WinStatus, scenarioEvent: number, delay: number, message?: string, sound?: string): boolean` |  |
| method | `precacheModel(path: string): number` |  |
| method | `precacheSound(path: string): number` |  |
| method | `precacheGeneric(path: string): number` |  |
| method | `isPrecacheOpen(): boolean` |  |
| method | `precacheStats(): PrecacheStats` |  |
| method | `reloadPrecacheRules(): boolean` |  |
| method | `stripperStats(): StripperStats` |  |
| method | `reloadStripperRules(): boolean` |  |
| method | `radiusDamage(origin: Vec3, inflictor: number, attacker: number, damage: number, radius: number, damageBits: number): void` |  |
| method | `readFile(relPath: string): string | null` |  |
| method | `writeFile(relPath: string, content: string): boolean` | Writes are restricted to `addons/reze/data/` under the cstrike dir; paths escaping it are rejected, and symlinked targets are refused. The content is written to a `<file>.tmp` sibling (mode 0600, `O_NOFOLLOW`) and atomically renamed over the target; no `fsync` is performed (non-durable fast path). |
| method | `writeFileAtomic(relPath: string, content: string, keepBackup?: boolean): boolean` | Atomic write restricted to `addons/reze/data/`; symlinked targets are refused. Writes to a `<file>.tmp` sibling (mode 0600, `O_NOFOLLOW`), then renames over the target. With `keepBackup = true` (default) the write is durable: the tmp file is `fsync()`ed, an existing non-empty target is first copied to `<file>.bak`, and the parent directory is `fsync()`ed after the rename. With `keepBackup = false` it is an ephemeral non-fsynced fast path intended for transient IPC files. |
| method | `listDir(relPath: string): string[]` | Lists entries of a directory inside `addons/reze/{data,scripts,configs}/` or `addons/amxmodx/configs/reze/` (or those root dirs themselves), sorted ascending; missing or disallowed dirs yield `[]`. |
| method | `deleteFile(relPath: string): boolean` | Deletes a file inside `addons/reze/data/`; returns false for missing paths and directories. |
| method | `sha256(text: string): string` | Lowercase hex SHA-256 of `text`. |
| method | `hashPassword(password: string, salt: string, iterations?: number): string` | Salted iterated SHA-256 password hash (iterations clamped to [1, 20000], default 2000), lowercase hex. |
| method | `hashPasswordPbkdf2(password: string, salt: string, iterations?: number): string` | PBKDF2-HMAC-SHA-256 password hash (iterations clamped to [1, 1000000], default 200000), lowercase hex. |
| method | `hashPasswordPbkdf2Async(password: string, salt: string, iterations?: number): Promise<string>` | Async PBKDF2-HMAC-SHA-256 password hash on a dedicated worker thread (iterations clamped to [1, 1000000], default 200000), lowercase hex. Rejects with `"pbkdf2_queue_full"` if the 32-job pending queue is saturated. |
| method | `randomHex(bytes?: number): string` | OS CSPRNG bytes (getrandom(2) with /dev/urandom fallback) as lowercase hex; `bytes` clamped to [1, 64], default 16. |
| method | `fileExists(relPath: string): boolean` |  |
| method | `vmStats(): VmStats` |  |
| method | `registerNextClientAsset(origPath: string, nclPath: string, replace?: boolean): boolean` |  |
| method | `nextClientStats(): NextClientStats` |  |

### `reze.sound`

| Kind | Member | Description |
|---|---|---|
| method | `emit(ent: number, recipient: number, channel: number, sample: string, vol?: number, attn?: number, flags?: number, pitch?: number): boolean` |  |
| method | `emitAt(origin: Vec3, sample: string, vol?: number, attn?: number, flags?: number, pitch?: number): boolean` | World-anchored sound emitted at an origin (no entity), heard by clients in range. |
| method | `sendAudio(recipient: number, sample: string, pitch?: number): void` |  |

### `reze.state`

In-memory JSON state store preserved across `reze_scripts_reload`.

| Kind | Member |
|---|---|
| method | `get<T = unknown>(key: string): T | undefined` |
| method | `set<T = unknown>(key: string, value: T): void` |
| method | `del(key: string): boolean` |
| method | `has(key: string): boolean` |
| method | `clear(): void` |

### `reze.storage`

Disk-backed JSON key-value store (under `hlds/cstrike/addons/reze/data/`).

| Kind | Member | Description |
|---|---|---|
| method | `load<T = unknown>(namespace: string, key: string): T | null` |  |
| method | `save<T = unknown>(namespace: string, key: string, value: T): boolean` |  |
| method | `remove(namespace: string, key: string): boolean` |  |
| method | `get<T = unknown>(namespace: string, key: string): T | null` | Alias of `load`. |
| method | `set<T = unknown>(namespace: string, key: string, value: T): boolean` | Alias of `save`. |
| method | `del(namespace: string, key: string): boolean` | Alias of `remove`. |

### `reze.vec`

| Kind | Member |
|---|---|
| method | `add(a: Vec3, b: Vec3): Vec3` |
| method | `sub(a: Vec3, b: Vec3): Vec3` |
| method | `scale(a: Vec3, s: number): Vec3` |
| method | `dot(a: Vec3, b: Vec3): number` |
| method | `length(a: Vec3): number` |
| method | `length2D(a: Vec3): number` |
| method | `distance(a: Vec3, b: Vec3): number` |
| method | `normalize(a: Vec3): Vec3` |

### `reze.worldUi`

Native 3D world-space Boss HP bar & globally-aggregated damage numbers.

| Kind | Member |
|---|---|
| method | `precache(): boolean` |
| method | `setBossBar(bossEntId: number, origin: Vec3, ratio: number, zOffset?: number, scale?: number): boolean` |
| method | `removeBossBar(bossEntId: number): void` |
| method | `recordBossDamage(bossEntId: number, origin: Vec3, damage: number, critical?: boolean): void` |
| method | `setPlayerEnabled(playerId: number, enabled: boolean): void` |
| method | `isPlayerEnabled(playerId: number): boolean` |
| method | `clear(): void` |
| method | `stats(): WorldUiStats` |

## Enumerations

- **`ArmorType`**: `None` = 0, `Kevlar` = 1, `VestHelm` = 2
- **`CsTeam`**: `Unassigned` = 0, `Terrorist` = 1, `CT` = 2, `Spectator` = 3
- **`GiveType`**: `Append` = 0, `Replace` = 1, `DropAndReplace` = 2
- **`GrenadeSlot`**: `HE` = 0, `Flash` = 1, `Smoke` = 2
- **`WinStatus`**: `None` = 0, `CTs` = 1, `Terrorists` = 2, `Draw` = 3

## Player and entity handles

These are native opaque handles, not serializable records. Identity and engine-owned fields marked read-only cannot be assigned through the API.

### `Player`

| Kind | Member | Description |
|---|---|---|
| property | `readonly id: number` |  |
| property | `readonly connected: boolean` |  |
| property | `readonly alive: boolean` |  |
| property | `readonly bot: boolean` |  |
| property | `readonly isBot: boolean` |  |
| property | `readonly hltv: boolean` |  |
| property | `readonly name: string` |  |
| property | `readonly authId: string` |  |
| property | `readonly ip: string` |  |
| property | `readonly userId: number` |  |
| property | `team: CsTeam` |  |
| property | `readonly joined: boolean` |  |
| property | `health: number` |  |
| property | `maxHealth: number` |  |
| property | `armor: number` |  |
| property | `readonly armorType: ArmorType` |  |
| property | `frags: number` |  |
| property | `deaths: number` |  |
| property | `account: number` |  |
| property | `origin: Vec3` |  |
| property | `velocity: Vec3` |  |
| property | `viewAngles: Vec3` |  |
| property | `readonly viewOfs: Vec3` |  |
| property | `flags: number` |  |
| property | `readonly buttons: number` |  |
| property | `readonly oldButtons: number` |  |
| property | `maxSpeed: number` |  |
| property | `gravity: number` |  |
| property | `nextAttack: number` |  |
| method | `setFixangle(fixangle: number): void` |  |
| property | `fov: number` |  |
| property | `readonly activeWeaponId: number` |  |
| property | `readonly activeWeaponEnt: number` |  |
| property | `readonly model: string` |  |
| method | `setTeam(team: CsTeam, sendTeamInfo?: boolean, checkWinConditions?: boolean): boolean` |  |
| method | `setArmor(armor: number, type: ArmorType): void` |  |
| method | `respawn(): boolean` |  |
| method | `forceJoinTeam(team: CsTeam, respawnIfAllowed?: boolean): boolean` |  |
| method | `kill(silent?: boolean): boolean` |  |
| method | `resetMaxSpeed(): void` |  |
| method | `setModel(modelName: string, updateIndex?: boolean): boolean` |  |
| method | `resetModel(updateIndex?: boolean): boolean` |  |
| method | `setViewModel(vmodel: string): void` |  |
| method | `setWeaponModel(pmodel: string): void` |  |
| method | `sendWeaponAnim(anim: number, body?: number): void` |  |
| method | `setRendering(fx: number, color: ColorRgb, mode: number, amount: number): void` |  |
| method | `setNightVision(hasNvg: boolean, enabled: boolean): void` |  |
| method | `giveItem(classname: string, type?: GiveType): number` |  |
| method | `removeAllItems(removeSuit?: boolean): boolean` |  |
| method | `removeItem(classname: string): boolean` |  |
| method | `removeSlot(slot: number, removeAmmo?: boolean): boolean` |  |
| method | `dropItem(classname: string): number` |  |
| method | `hasItem(classname: string): boolean` |  |
| method | `getBpAmmo(weaponId: number): number` |  |
| method | `setBpAmmo(weaponId: number, amount: number): void` |  |
| method | `applyKnockback(deltaVel: Vec3, attackerId?: number, maxSpeed?: number, maxZ?: number): void` |  |
| method | `unstuck(): boolean` |  |
| method | `getInfoKey(key: string): string` |  |
| method | `clientCommand(cmd: string): void` |  |
| method | `chat(text: string): void` |  |
| method | `centerText(text: string): void` |  |
| method | `consolePrint(text: string): void` |  |
| method | `hud(opts: HudOptions, text: string): void` |  |
| method | `dhud(opts: DhudOptions, text: string): void` |  |
| method | `barTime2(durationSec: number, startPercent?: number): void` |  |
| method | `scenarioIcon(active: boolean, sprite: string, alpha?: number, flashRate?: number, flashDelay?: number): void` |  |
| method | `statusIcon(status: number, sprite: string, r?: number, g?: number, b?: number): void` |  |
| method | `money(amount: number, flash?: boolean): void` |  |
| method | `screenFade(opts: ScreenFadeOptions): void` |  |
| method | `screenShake(opts?: ScreenShakeOptions): void` |  |
| method | `statusText(line: number, text: string): void` |  |
| method | `showMenu(spec: MenuSpec, onSelect?: (itemIndex: number, itemId: string) => void): number` |  |
| method | `showMotd(title: string, content: string): boolean` | Shows the CS 1.6 MOTD window (VGUI MOTD) to this player: optional ServerName `title` + HTML `content` chunked natively (1536 bytes max). Returns false for bots, HLTV and disconnected players. |
| method | `closeMenu(): void` |  |
| property | `readonly nextClient: NextClientInfo` |  |
| method | `setSandboxCvars(cvars: Record<string, string>): boolean` |  |
| method | `sendHudSprite(spec: NextClientHudSprite): boolean` |  |
| method | `clearHudSprite(channel: number): boolean` |  |

### `Entity`

| Kind | Member |
|---|---|
| property | `readonly id: number` |
| property | `readonly valid: boolean` |
| property | `readonly classname: string` |
| property | `readonly targetname: string` |
| property | `readonly target: string` |
| property | `readonly model: string` |
| property | `readonly message: string` |
| property | `origin: Vec3` |
| property | `velocity: Vec3` |
| property | `angles: Vec3` |
| property | `readonly mins: Vec3` |
| property | `readonly maxs: Vec3` |
| property | `health: number` |
| property | `maxHealth: number` |
| property | `owner: number` |
| property | `solid: number` |
| property | `moveType: number` |
| method | `setBounds(mins: Vec3, maxs: Vec3): void` |
| method | `getIntUser(slot: 1 | 2 | 3 | 4): number` |
| method | `setIntUser(slot: 1 | 2 | 3 | 4, value: number): void` |
| method | `setNextThink(gameTime: number): void` |
| method | `setRendering(fx: number, color: ColorRgb, mode: number, amount: number): void` |
| method | `setAnim(sequence: number, framerate?: number, forceRestart?: boolean): void` |
| property | `dmgtime: number` |
| property | `body: number` |
| property | `skin: number` |
| method | `remove(): void` |

## Events

| Event | Cancellable | Native mutable fields | Handler |
|---|---:|---|---|
| `after_reload` | no | — | `(reloadCount: number) => void` |
| `before_reload` | no | — | `() => void` |
| `boss_damage` | yes | `damage` | `(ev: BossDamageEvent) => void` |
| `can_have_player_item` | yes | `canHave` | `(ev: CanHavePlayerItemEvent) => void` |
| `check_win_conditions` | yes | — | `(ev: CancellableEvent) => void` |
| `choose_team` | yes | `slot` | `(ev: ChooseTeamEvent) => void` |
| `client_command` | yes | — | `(ev: ClientCommandEvent) => void` |
| `entity_breakable_damage` | yes | `damage` | `(ev: BreakableDamageEvent) => void` |
| `entity_breakable_killed` | no | — | `(ev: BreakableKilledEvent) => void` |
| `entity_touch` | yes | — | `(ev: EntityTouchEvent) => void` |
| `entity_use` | yes | — | `(ev: EntityUseEvent) => void` |
| `game_text` | no | — | `(ev: GameTextEvent) => void` |
| `grenade_explode` | yes | — | `(ev: GrenadeExplodeEvent) => void` |
| `grenade_throw` | yes | `fuseTime` | `(ev: GrenadeThrowEvent) => void` |
| `has_restrict_item` | yes | `restricted` | `(ev: HasRestrictItemEvent) => void` |
| `laser_hit` | no | — | `(ev: LaserHitEvent) => void` |
| `map_end` | no | — | `() => void` |
| `map_start` | no | — | `(mapName: string) => void` |
| `menu_response` | no | — | `(ev: MenuResponseEvent) => void` |
| `nextclient_hwid` | no | — | `(ev: NextClientHwidEvent) => void` |
| `nextclient_ready` | no | — | `(ev: NextClientReadyEvent) => void` |
| `player_blind` | yes | — | `(ev: PlayerBlindEvent) => void` |
| `player_can_respawn` | yes | `canRespawn` | `(ev: PlayerCanRespawnEvent) => void` |
| `player_connect` | yes | — | `(ev: PlayerConnectEvent) => void` |
| `player_disconnect` | no | — | `(ev: PlayerDisconnectEvent) => void` |
| `player_jump_post` | no | — | `(ev: PlayerJumpPostEvent) => void` |
| `player_jump_pre` | yes | `velocity` | `(ev: PlayerJumpPreEvent) => void` |
| `player_killed` | no | — | `(ev: PlayerKilledEvent) => void` |
| `player_putinserver` | no | — | `(player: Player) => void` |
| `player_reset_maxspeed` | yes | `maxSpeed` | `(ev: PlayerResetMaxSpeedEvent) => void` |
| `player_spawn` | no | — | `(player: Player) => void` |
| `player_take_damage` | yes | `damage` | `(ev: PlayerTakeDamageEvent) => void` |
| `player_take_damage_impulse` | yes | `knockbackForce`, `velModifier` | `(ev: PlayerTakeDamageImpulseEvent) => void` |
| `player_trace_attack` | yes | `damage`, `dir` | `(ev: PlayerTraceAttackEvent) => void` |
| `prepare_reload` | no | — | `() => void` |
| `round_end` | yes | `delay` | `(ev: RoundEndEvent) => void` |
| `round_start` | no | — | `(ev: RoundStartEvent) => void` |
| `round_start_pre` | no | — | `(ev: RoundStartEvent) => void` |
| `show_vgui_menu` | yes | — | `(ev: ShowVguiMenuEvent) => void` |
| `tick_10hz` | no | — | `(gameTime: number) => void` |
| `tick_1hz` | no | — | `(gameTime: number) => void` |
| `weapon_alt_fire` | yes | — | `(ev: WeaponAltFireEvent) => void` |
| `weapon_deploy` | yes | `skin`, `viewBody`, `viewModel`, `weaponModel` | `(ev: WeaponDeployEvent) => void` |
| `weapon_reload` | no | — | `(ev: WeaponReloadEvent) => void` |

### Event payload definitions

#### `boss_damage` → `BossDamageEvent`

Cancellable: **yes**. Native mutable fields: `damage`.

| Kind | Member |
|---|---|
| property | `entity: Entity` |
| property | `inflictor: number` |
| property | `attacker: Player | null` |
| property | `damage: number` |
| property | `damageBits: number` |

#### `can_have_player_item` → `CanHavePlayerItemEvent`

Cancellable: **yes**. Native mutable fields: `canHave`.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `itemId: number` |
| property | `canHave: boolean` |

#### `check_win_conditions` → `CancellableEvent`

Cancellable: **yes**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `readonly cancelled: boolean` |
| method | `cancel(): void` |

#### `choose_team` → `ChooseTeamEvent`

Cancellable: **yes**. Native mutable fields: `slot`.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `slot: number` |

#### `client_command` → `ClientCommandEvent`

Cancellable: **yes**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `command: string` |
| property | `args: string` |

#### `entity_breakable_damage` → `BreakableDamageEvent`

Cancellable: **yes**. Native mutable fields: `damage`.

| Kind | Member |
|---|---|
| property | `entity: Entity` |
| property | `inflictor: number` |
| property | `attacker: Player | null` |
| property | `damage: number` |
| property | `damageBits: number` |

#### `entity_breakable_killed` → `BreakableKilledEvent`

Cancellable: **no**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `entity: Entity` |
| property | `attacker: Player | null` |

#### `entity_touch` → `EntityTouchEvent`

Cancellable: **yes**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `entity: Entity` |
| property | `other: number` |

#### `entity_use` → `EntityUseEvent`

Cancellable: **yes**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `entity: Entity` |
| property | `caller: number` |
| property | `activator: number` |
| property | `useType: number` |
| property | `value: number` |

#### `game_text` → `GameTextEvent`

Cancellable: **no**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `entity: Entity` |
| property | `activator: number` |
| property | `targetname: string` |
| property | `message: string` |
| property | `holdTime: number` |

#### `grenade_explode` → `GrenadeExplodeEvent`

Cancellable: **yes**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `owner: Player | null` |
| property | `grenadeEnt: number` |
| property | `slot: GrenadeSlot` |
| property | `origin: Vec3` |

#### `grenade_throw` → `GrenadeThrowEvent`

Cancellable: **yes**. Native mutable fields: `fuseTime`.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `grenadeEnt: number` |
| property | `slot: GrenadeSlot` |
| property | `fuseTime: number` |

#### `has_restrict_item` → `HasRestrictItemEvent`

Cancellable: **yes**. Native mutable fields: `restricted`.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `itemId: number` |
| property | `restType: number` |
| property | `restricted: boolean` |

#### `laser_hit` → `LaserHitEvent`

Cancellable: **no**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `laserId: number` |
| property | `tag: string` |
| property | `player: Player` |
| property | `hitPos: Vec3` |
| property | `velocity: Vec3` |
| property | `ducking: boolean` |

#### `menu_response` → `MenuResponseEvent`

Cancellable: **no**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `menuId: number` |
| property | `itemIndex: number` |
| property | `itemId: string` |

#### `nextclient_hwid` → `NextClientHwidEvent`

Cancellable: **no**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `hwid: string` |

#### `nextclient_ready` → `NextClientReadyEvent`

Cancellable: **no**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `version: string` |
| property | `verified: boolean` |
| property | `platform: string` |
| property | `hwid: string` |

#### `player_blind` → `PlayerBlindEvent`

Cancellable: **yes**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `untilTime: number` |
| property | `holdTime: number` |
| property | `fadeTime: number` |
| property | `alpha: number` |

#### `player_can_respawn` → `PlayerCanRespawnEvent`

Cancellable: **yes**. Native mutable fields: `canRespawn`.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `canRespawn: boolean` |

#### `player_connect` → `PlayerConnectEvent`

Cancellable: **yes**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `playerId: number` |
| property | `name: string` |
| property | `ip: string` |

#### `player_disconnect` → `PlayerDisconnectEvent`

Cancellable: **no**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `playerId: number` |
| property | `reason: string` |

#### `player_jump_post` → `PlayerJumpPostEvent`

Cancellable: **no**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `velocity: Vec3` |
| property | `flags: number` |

#### `player_jump_pre` → `PlayerJumpPreEvent`

Cancellable: **yes**. Native mutable fields: `velocity`.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `velocity: Vec3` |
| property | `flags: number` |
| property | `oldButtons: number` |

#### `player_killed` → `PlayerKilledEvent`

Cancellable: **no**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `victim: Player` |
| property | `attacker: Player | null` |
| property | `inflictor: number` |
| property | `gibMode: number` |
| property | `headshot: boolean` |

#### `player_reset_maxspeed` → `PlayerResetMaxSpeedEvent`

Cancellable: **yes**. Native mutable fields: `maxSpeed`.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `maxSpeed: number` |

#### `player_take_damage` → `PlayerTakeDamageEvent`

Cancellable: **yes**. Native mutable fields: `damage`.

| Kind | Member |
|---|---|
| property | `victim: Player` |
| property | `inflictor: number` |
| property | `attacker: Player | null` |
| property | `damage: number` |
| property | `damageBits: number` |
| property | `hitgroup: number` |

#### `player_take_damage_impulse` → `PlayerTakeDamageImpulseEvent`

Cancellable: **yes**. Native mutable fields: `knockbackForce`, `velModifier`.

| Kind | Member |
|---|---|
| property | `victim: Player` |
| property | `attacker: Player | null` |
| property | `knockbackForce: number` |
| property | `velModifier: number` |

#### `player_trace_attack` → `PlayerTraceAttackEvent`

Cancellable: **yes**. Native mutable fields: `damage`, `dir`.

| Kind | Member |
|---|---|
| property | `victim: Player` |
| property | `attacker: Player | null` |
| property | `damage: number` |
| property | `dir: Vec3` |
| property | `hitgroup: number` |
| property | `damageBits: number` |

#### `round_end` → `RoundEndEvent`

Cancellable: **yes**. Native mutable fields: `delay`.

| Kind | Member |
|---|---|
| property | `status: WinStatus` |
| property | `scenarioEvent: number` |
| property | `delay: number` |

#### `round_start` → `RoundStartEvent`

Cancellable: **no**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `completeReset: boolean` |

#### `round_start_pre` → `RoundStartEvent`

Cancellable: **no**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `completeReset: boolean` |

#### `show_vgui_menu` → `ShowVguiMenuEvent`

Cancellable: **yes**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `menuId: number` |

#### `weapon_alt_fire` → `WeaponAltFireEvent`

Cancellable: **yes**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `weaponEnt: number` |
| property | `weaponId: number` |

#### `weapon_deploy` → `WeaponDeployEvent`

Cancellable: **yes**. Native mutable fields: `skin`, `viewBody`, `viewModel`, `weaponModel`.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `weaponEnt: number` |
| property | `weaponId: number` |
| property | `viewModel: string` |
| property | `weaponModel: string` |
| property | `viewBody: number` |
| property | `skin: number` |

#### `weapon_reload` → `WeaponReloadEvent`

Cancellable: **no**. Native mutable fields: none.

| Kind | Member |
|---|---|
| property | `player: Player` |
| property | `weaponEnt: number` |
| property | `weaponId: number` |

## Type catalog

- **type `BossMoveMode`** = `"idle" | "move" | "hold" | "dash"`
- **type `BotChatMode`** = `"auto" | "manual" | "off" | "invalid"`
- **type `BspActivationMethod`** = `"use" | "shoot" | "touch" | "trigger"`
- **type `BspBreakableKind`** = `"obstacle" | "denial_bridge" | "boss"`
- **type `HideMode`** = `"off" | "teammates" | "distance"`
- **type `SemiclipMode`** = `"off" | "humans" | "all"`

### `BossArenaWall`

| Kind | Member |
|---|---|
| property | `ax: number` |
| property | `ay: number` |
| property | `bx: number` |
| property | `by: number` |
| property | `minZ?: number` |
| property | `maxZ?: number` |
| property | `halfThickness?: number` |

### `BossEntitySpec`

| Kind | Member |
|---|---|
| property | `origin: Vec3` |
| property | `model: string` |
| property | `mins?: Vec3` |
| property | `maxs?: Vec3` |
| property | `sequence?: number` |
| property | `framerate?: number` |
| property | `scale?: number` |
| property | `color?: ColorRgb` |
| property | `renderFx?: number` |
| property | `renderAmt?: number` |

### `BossMotorCommand`

| Kind | Member |
|---|---|
| property | `mode?: BossMoveMode` |
| property | `goal?: Vec3` |
| property | `facePos?: Vec3` |
| property | `hasFacePos?: boolean` |
| property | `dashDir?: Vec3` |
| property | `desiredSpeed?: number` |
| property | `maxTurnRateDeg?: number` |
| property | `leashCenter?: Vec3` |
| property | `leashRadius?: number` |
| property | `animLocked?: boolean` |
| property | `allowDrop?: boolean` |
| property | `preferRun?: boolean` |

### `BossMotorConfig`

| Kind | Member |
|---|---|
| property | `bodyRadius?: number` |
| property | `minsZ?: number` |
| property | `maxsZ?: number` |
| property | `hoverZ?: number` |
| property | `hoverBobAmp?: number` |
| property | `hoverBobFreq?: number` |
| property | `initialFloorZ?: number` |
| property | `stepHeight?: number` |
| property | `maxSafeDrop?: number` |
| property | `accel?: number` |
| property | `decel?: number` |
| property | `turnRateDeg?: number` |
| property | `nominalWalkSpeed?: number` |
| property | `nominalRunSpeed?: number` |
| property | `seqIdle?: number` |
| property | `seqWalk?: number` |
| property | `seqRun?: number` |
| property | `separationEnabled?: boolean` |
| property | `walls?: BossArenaWall[]` |

### `BossMotorState`

| Kind | Member |
|---|---|
| property | `active: boolean` |
| property | `origin: Vec3` |
| property | `velocity: Vec3` |
| property | `speed2D: number` |
| property | `yaw: number` |
| property | `floorZ: number` |
| property | `onGround: boolean` |
| property | `wallBlocked: boolean` |
| property | `wallHit: boolean` |
| property | `wallNormal: Vec3` |
| property | `stuckTime: number` |

### `BotBrainProfile`

| Kind | Member | Description |
|---|---|---|
| property | `retreatBias?: number` | Retreat utility. Range [0.1, 4], default 1. |
| property | `defendBias?: number` | Choke defense utility. Range [0.1, 4], default 1. |
| property | `triggerBias?: number` | Trigger utility. Range [0.1, 4], default 1. |
| property | `barrierBias?: number` | Barrier utility. Range [0.1, 4], default 1. |
| property | `vehicleBias?: number` | Vehicle utility. Range [0.1, 4], default 1. |
| property | `commitBonus?: number` | Current action multiplier. Range [0.1, 4], default 1.15. |
| property | `congestionWeight?: number` | Chase congestion weight. Range [0.1, 4], default 1. |
| property | `bailoutMarginSec?: number` | Retreat safety margin in seconds. Range [0, 4], default 0.6. |
| property | `cooldownExponent?: number` | Action cooldown recovery exponent. Range [1, 12], default 5. |
| property | `triggerRadius?: number` | Interaction radius in map units. Range [400, 4000], default 2000. |
| property | `steerDangerHorizon?: number` | Agent collision lookahead in seconds. Range [0.4, 3.5], default 1.5. |
| property | `laserHorizonSec?: number` | Laser lookahead in seconds. Range [0.5, 3.5], default 1.5. |
| property | `stuckDecayPerSec?: number` | Stuck penalty removed per second. Range [5, 200], default 40. |
| property | `combatSprintSuppress?: number` | Retreat aim suppression strength (0 disables). Range [0, 1], default 0. |

### `BotBrainStatus`

| Kind | Member | Description |
|---|---|---|
| property | `ghostLoaded: boolean` |  |
| property | `ghostNodes: number` |  |
| property | `ghostLinks: number` |  |
| property | `recording: boolean` |  |
| property | `recordedSamples: number` |  |
| property | `enabled: boolean` |  |
| property | `active: boolean` |  |
| property | `navLoaded: boolean` |  |
| property | `polyCount: number` |  |
| property | `offMeshCount: number` |  |
| property | `objectCount: number` |  |
| property | `zoneCount: number` |  |
| property | `vehicleCount: number` |  |
| property | `controlledBots: number` |  |
| property | `controlledMask?: number` | Bit (id - 1) is set while the native brain controls this bot. |
| property | `lastTickUs: number` |  |

### `BotKickOptions`

| Kind | Member |
|---|---|
| property | `silent?: boolean` |
| property | `reduceQuota?: boolean` |

### `BotState`

| Kind | Member |
|---|---|
| property | `available: boolean` |
| property | `alive: boolean` |
| property | `origin: Vec3` |
| property | `node: number` |
| property | `goal: number` |
| property | `task: number` |
| property | `taskData: number` |
| property | `difficulty: number` |
| property | `personality: number` |
| property | `enemy: number` |
| property | `weapon: number` |
| property | `clip: number` |
| property | `pathLength: number` |
| property | `stuck: boolean` |
| property | `camping: boolean` |
| property | `moving: boolean` |
| property | `enemyReachable: boolean` |
| property | `stuckTime: number` |

### `BotTraceStatus`

| Kind | Member |
|---|---|
| property | `active: boolean` |
| property | `written: number` |
| property | `dropped: number` |
| property | `path: string` |

### `BspActivatorLink`

| Kind | Member |
|---|---|
| property | `activatorBspIndex: number` |
| property | `activatorClassname: string` |
| property | `activatorTargetname: string` |
| property | `activatorPos: Vec3` |
| property | `method: BspActivationMethod` |
| property | `totalDelaySec: number` |
| property | `waitSec: number` |
| property | `depth: number` |

### `BspBreakableInfo`

| Kind | Member |
|---|---|
| property | `bspIndex: number` |
| property | `targetname: string` |
| property | `model: string` |
| property | `centroid: Vec3` |
| property | `mins: Vec3` |
| property | `maxs: Vec3` |
| property | `health: number` |
| property | `triggerOnly: boolean` |
| property | `kind: BspBreakableKind` |
| property | `activators: BspActivatorLink[]` |

### `BspButtonInfo`

| Kind | Member |
|---|---|
| property | `bspIndex: number` |
| property | `classname: string` |
| property | `targetname: string` |
| property | `target: string` |
| property | `model: string` |
| property | `position: Vec3` |
| property | `mins: Vec3` |
| property | `maxs: Vec3` |
| property | `method: BspActivationMethod` |
| property | `waitSec: number` |
| property | `delaySec: number` |
| property | `targetBspIndices: number[]` |

### `BspCausalGraph`

| Kind | Member |
|---|---|
| property | `doors: BspDoorInfo[]` |
| property | `breakables: BspBreakableInfo[]` |
| property | `vehicles: BspVehicleInfo[]` |
| property | `teleports: BspTeleportInfo[]` |
| property | `buttons: BspButtonInfo[]` |

### `BspDoorInfo`

| Kind | Member |
|---|---|
| property | `bspIndex: number` |
| property | `classname: string` |
| property | `targetname: string` |
| property | `model: string` |
| property | `centroid: Vec3` |
| property | `mins: Vec3` |
| property | `maxs: Vec3` |
| property | `startOpen: boolean` |
| property | `toggleable: boolean` |
| property | `useOnly: boolean` |
| property | `passable: boolean` |
| property | `waitSec: number` |
| property | `activators: BspActivatorLink[]` |

### `BspEntityInfo`

| Kind | Member |
|---|---|
| property | `bspIndex: number` |
| property | `classname: string` |
| property | `targetname: string` |
| property | `target: string` |
| property | `message: string` |
| property | `model: string` |
| property | `spawnflags: number` |
| property | `wait: number` |
| property | `delay: number` |
| property | `health: number` |
| property | `origin: Vec3` |
| property | `mins: Vec3` |
| property | `maxs: Vec3` |
| property | `centroid: Vec3` |
| property | `hasBrushBounds: boolean` |
| property | `outputs: BspTargetLink[]` |
| property | `reverseActivators: number[]` |
| property | `props: Record<string, string>` |

### `BspMapData`

| Kind | Member |
|---|---|
| property | `mapName: string` |
| property | `bspPath: string` |
| property | `valid: boolean` |
| property | `bspVersion: number` |
| property | `parseTimeMs: number` |
| property | `entities: BspEntityInfo[]` |
| property | `objectives: BspObjectiveInfo[]` |
| property | `causal: BspCausalGraph` |

### `BspModelBounds`

| Kind | Member |
|---|---|
| property | `mins: Vec3` |
| property | `maxs: Vec3` |
| property | `origin?: Vec3` |

### `BspObjectiveInfo`

| Kind | Member |
|---|---|
| property | `bspIndex: number` |
| property | `classname: string` |
| property | `targetname: string` |
| property | `label: string` |
| property | `position: Vec3` |
| property | `defendSeconds: number` |
| property | `isEscape: boolean` |
| property | `order: number` |

### `BspTargetLink`

| Kind | Member |
|---|---|
| property | `target: string` |
| property | `delaySec: number` |

### `BspTeleportInfo`

| Kind | Member |
|---|---|
| property | `triggerBspIndex: number` |
| property | `targetname: string` |
| property | `destName: string` |
| property | `model: string` |
| property | `triggerOrigin: Vec3` |
| property | `triggerMins: Vec3` |
| property | `triggerMaxs: Vec3` |
| property | `destOrigin: Vec3` |
| property | `destAngles: Vec3` |
| property | `hasDestination: boolean` |
| property | `startsDisabled: boolean` |
| property | `activators: BspActivatorLink[]` |

### `BspVehicleInfo`

| Kind | Member |
|---|---|
| property | `bspIndex: number` |
| property | `classname: string` |
| property | `targetname: string` |
| property | `model: string` |
| property | `boardingOrigin: Vec3` |
| property | `finalDestination: Vec3` |
| property | `mins: Vec3` |
| property | `maxs: Vec3` |
| property | `safeDeckMins: Vec3` |
| property | `safeDeckMaxs: Vec3` |
| property | `speed: number` |
| property | `totalTravelDist: number` |
| property | `isEscapeVehicle: boolean` |
| property | `waypoints: BspVehicleWaypoint[]` |
| property | `activators: BspActivatorLink[]` |

### `BspVehicleWaypoint`

| Kind | Member |
|---|---|
| property | `bspIndex: number` |
| property | `targetname: string` |
| property | `origin: Vec3` |
| property | `speed: number` |
| property | `fireTarget: string` |
| property | `isStop: boolean` |

### `ColorRgb`

| Kind | Member |
|---|---|
| property | `r: number` |
| property | `g: number` |
| property | `b: number` |

### `DhudOptions`

| Kind | Member |
|---|---|
| property | `r?: number` |
| property | `g?: number` |
| property | `b?: number` |
| property | `x?: number` |
| property | `y?: number` |
| property | `effects?: number` |
| property | `fxTime?: number` |
| property | `holdTime?: number` |
| property | `fadeIn?: number` |
| property | `fadeOut?: number` |

### `EzAmbienceTrack`

| Kind | Member |
|---|---|
| property | `id: number` |
| property | `modeName: string` |
| property | `soundPath: string` |
| property | `lengthSec: number` |

### `EzGamemodesSnapshot`

| Kind | Member |
|---|---|
| property | `list: string[]` |
| property | `defaultId: number` |
| property | `currentId: number` |
| property | `nextId: number` |

### `EzHumanClassRecord`

| Kind | Member |
|---|---|
| property | `id: number` |
| property | `name: string` |
| property | `desc: string` |
| property | `model: string` |
| property | `health: number` |
| property | `armor: number` |
| property | `speedFactor: boolean` |
| property | `speed: number` |
| property | `gravity: number` |
| property | `level: number` |

### `EzItemRecord`

| Kind | Member |
|---|---|
| property | `id: number` |
| property | `name: string` |
| property | `cost: number` |
| property | `limit: number` |
| property | `level: number` |
| property | `globalLimit: number` |
| property | `vipFlags: number` |

### `EzXVarsPatch`

| Kind | Member |
|---|---|
| property | `roundNum?: number` |
| property | `roundTime?: number` |
| property | `fixSpawn?: number` |
| property | `gameStarted?: number` |
| property | `gameChosen?: number` |
| property | `respawnAsZombie?: number` |
| property | `updateAvailable?: number` |
| property | `blockInfectEff?: number` |
| property | `sky3dEnt?: number` |
| property | `freezeZombie?: number` |
| property | `weaponsDisabled?: number` |
| property | `itemsDisabled?: number` |

### `EzZombieClassRecord`

| Kind | Member |
|---|---|
| property | `id: number` |
| property | `name: string` |
| property | `desc: string` |
| property | `model: string` |
| property | `melee: string` |
| property | `health: number` |
| property | `speed: number` |
| property | `gravity: number` |
| property | `knockback: number` |
| property | `level: number` |

### `HudOptions`

| Kind | Member | Description |
|---|---|---|
| property | `r?: number` |  |
| property | `g?: number` |  |
| property | `b?: number` |  |
| property | `x?: number` |  |
| property | `y?: number` |  |
| property | `effects?: number` |  |
| property | `fxTime?: number` |  |
| property | `holdTime?: number` |  |
| property | `fadeIn?: number` |  |
| property | `fadeOut?: number` |  |
| property | `channel?: number` | -1 = auto, 1..4 = fixed GoldSrc HUD channel |

### `LaserBeamInfo`

| Kind | Member |
|---|---|
| property | `id: number` |
| property | `tag: string` |
| property | `startA: Vec3` |
| property | `startB: Vec3` |
| property | `curA: Vec3` |
| property | `curB: Vec3` |
| property | `velocity: Vec3` |
| property | `elapsedSec: number` |
| property | `telegraphSec: number` |
| property | `durationSec: number` |
| property | `active: boolean` |
| property | `color: ColorRgb` |

### `LaserBeamSpec`

| Kind | Member | Description |
|---|---|---|
| property | `startA: Vec3` |  |
| property | `startB: Vec3` |  |
| property | `velocity: Vec3` |  |
| property | `durationSec?: number` |  |
| property | `telegraphSec?: number` |  |
| property | `radius?: number` |  |
| property | `spriteIndex?: number` |  |
| property | `width?: number` |  |
| property | `noise?: number` |  |
| property | `color?: ColorRgb` |  |
| property | `brightness?: number` |  |
| property | `endcapModel?: string` | Model path of the endcap glow sprite (e.g. "sprites/glow01.spr"); resolved by the native layer, falls back to the main sprite when unprecached/missing. |
| property | `endcapScale?: number` | Scale of the endcap glow sprite (0.45 normal, 0.55 cataclysm). |
| property | `coreSpriteIndex?: number` | Sprite index of the bright inner core beam rendered inside the outer halo. |
| property | `coreWidth?: number` | Width of the inner core beam (6 for HIGH double-rail, 7 otherwise). |
| property | `crackleSpriteIndex?: number` | Sprite index of the lightning crackle overlay (0 = disabled). |
| property | `crackleWidth?: number` | Width of the crackle overlay beam. |
| property | `crackleNoise?: number` | Noise amplitude of the crackle overlay beam. |
| property | `shockwaveSpriteIndex?: number` | Sprite index of the shockwave ring spawned at the beam origin. |
| property | `enableDlight?: boolean` | Spawn a dynamic light at the beam origin while the beam is active. |
| property | `dlightRadius?: number` | Radius of the beam dynamic light (20 LOW, 22 otherwise). |
| property | `enableSparks?: boolean` | Emit spark temp-entities along the beam while it sweeps. |
| property | `doubleRailOffsetZ?: number` | Vertical offset between the two rails of a HIGH double-rail beam (0 = single rail). |
| property | `teamMask?: number` | bit 0 = CT/Human, bit 1 = Terrorist/Zombie (default 3 = both) |
| property | `hitCooldownSec?: number` | <= 0 => hit each player at most once per laser |
| property | `tag?: string` |  |

### `MenuItemSpec`

| Kind | Member |
|---|---|
| property | `id: string` |
| property | `label: string` |
| property | `enabled?: boolean` |

### `MenuSpec`

| Kind | Member |
|---|---|
| property | `title: string` |
| property | `items: MenuItemSpec[]` |
| property | `timeoutSec?: number` |
| property | `exitOption?: boolean` |

### `NextClientHudSprite`

| Kind | Member |
|---|---|
| property | `channel: number` |
| property | `sprite: string` |
| property | `r?: number` |
| property | `g?: number` |
| property | `b?: number` |
| property | `alpha?: number` |
| property | `frame?: number` |
| property | `frameRate?: number` |
| property | `inTime?: number` |
| property | `holdTime?: number` |
| property | `outTime?: number` |
| property | `x?: number` |
| property | `y?: number` |
| property | `rectLeft?: number` |
| property | `rectTop?: number` |
| property | `rectRight?: number` |
| property | `rectBottom?: number` |
| property | `scaleX?: number` |
| property | `scaleY?: number` |
| property | `renderMode?: number` |

### `NextClientInfo`

| Kind | Member |
|---|---|
| property | `readonly active: boolean` |
| property | `readonly verified: boolean` |
| property | `readonly version: string` |
| property | `readonly major: number` |
| property | `readonly minor: number` |
| property | `readonly patch: number` |
| property | `readonly platform: string` |
| property | `readonly hwid: string` |

### `NextClientStats`

| Kind | Member |
|---|---|
| property | `activeClients: number` |
| property | `sandboxCvarMsgId: number` |
| property | `hudSpriteMsgId: number` |
| property | `privateAssets: number` |

### `PrecacheStats`

| Kind | Member |
|---|---|
| property | `open: boolean` |
| property | `models: number` |
| property | `sounds: number` |
| property | `generic: number` |
| property | `maxModels: number` |
| property | `maxSounds: number` |
| property | `maxGeneric: number` |
| property | `lateBlocked: number` |
| property | `engineModels: number` |
| property | `engineSounds: number` |
| property | `engineGeneric: number` |
| property | `unprecacherEnabled: boolean` |
| property | `unprecacherRules: number` |
| property | `blockedModels: number` |
| property | `blockedSounds: number` |
| property | `blockedGeneric: number` |
| property | `replacedModels: number` |
| property | `replacedSounds: number` |
| property | `replacedGeneric: number` |

### `ScreenFadeOptions`

| Kind | Member |
|---|---|
| property | `duration?: number` |
| property | `hold?: number` |
| property | `flags?: number` |
| property | `r?: number` |
| property | `g?: number` |
| property | `b?: number` |
| property | `alpha?: number` |

### `ScreenShakeOptions`

| Kind | Member |
|---|---|
| property | `amplitude?: number` |
| property | `duration?: number` |
| property | `frequency?: number` |

### `StripperStats`

| Kind | Member |
|---|---|
| property | `enabled: boolean` |
| property | `patched: boolean` |
| property | `mapName: string` |
| property | `filterRules: number` |
| property | `modifyRules: number` |
| property | `addRules: number` |
| property | `filteredCount: number` |
| property | `modifiedCount: number` |
| property | `addedCount: number` |

### `TraceLineResult`

| Kind | Member |
|---|---|
| property | `endPos: Vec3` |
| property | `planeNormal: Vec3` |
| property | `fraction: number` |
| property | `hitEnt: number` |
| property | `allSolid: boolean` |
| property | `startSolid: boolean` |

### `Vec3`

| Kind | Member |
|---|---|
| property | `x: number` |
| property | `y: number` |
| property | `z: number` |

### `VmStats`

| Kind | Member | Description |
|---|---|---|
| property | `initialized: boolean` |  |
| property | `reloadCount: number` |  |
| property | `eventsDispatched: number` |  |
| property | `exceptionsCaught: number` |  |
| property | `watchdogTrips: number` |  |
| property | `watchdogScale: number` | Wall-time multiplier for development runtimes; production is always 1. |
| property | `lastReloadMs: number` |  |
| property | `peakEventMs: number` |  |
| property | `activeTimers: number` |  |
| property | `edictCount: number` | Active edict count (live from engine when available, seeded at ServerActivate). |
| property | `maxEdicts: number` | Maximum edict slots (`gpGlobals->maxEntities`), 0 when no map is active. |
| property | `scriptsDir: string` |  |
| property | `lastError: string` |  |
| property | `memoryUsedBytes: number` |  |
| property | `mallocSize: number` |  |
| property | `qjsVersion: string` |  |

### `WorldUiStats`

| Kind | Member |
|---|---|
| property | `activeBars: number` |
| property | `activePopups: number` |
| property | `hpSpriteReady: boolean` |
| property | `dmgSpriteReady: boolean` |
| property | `spritesReady: boolean` |

## JS facade modules loaded by the entrypoint

Gameplay facades loaded by `main.js` (relative ES modules, distinct from built-in `"reze"`):

- `native/scripts/addons/bosses.js` — `import * as bosses from "./addons/bosses.js";` (exports: `PRESETS`, `PRESET_KEYS`, `TRIGGER_MODES`, `checkProximityBoxTriggers`, `cleanupBosses`, `createBossZoneFromTwoPoints`, `damageBoss`, `despawnAllBosses`, `exportBossZonesJson`, `getAbilityKeys`, `getActiveBossLockCount`, `getActiveBossStructureCount`, `getActiveBosses`, `getBoss`, `getBossAbilityState`, `getBossAiState`, `getBossZones`, `getFineTuneItems`, `getHeldTriggerCount`, `getSettingsItems`, `getZoneById`, `initBosses`, `isAnyBossActive`, `isEnabled`, `isEscapeLockedByBoss`, `killBoss`, `normalizeBossZone`, `nudgeBossZone`, `onTestZone`, `registerBossAbility`, `registerBossPreset`, `reloadBossZones`, `renderBossZoneWireframe`, `spawnBoss`, `spawnBossAtPlayer`, `triggerBossAbility`)
- `native/scripts/addons/bots.js` — `import * as bots from "./addons/bots.js";` (exports: `cleanupBots`, `getStatus`, `initBots`, `restoreBots`, `snapshotBots`)
- `native/scripts/addons/custom_weapons.js` — `import * as customWeapons from "./addons/custom_weapons.js";` (exports: `canUseSkin`, `cleanupCustomWeapons`, `clearPlayerWeapons`, `equipSkin`, `findCustomWeapon`, `findSkin`, `getAltFireCooldownLeft`, `getAltFireKeys`, `getCustomWeapons`, `getEquippedSkin`, `getPlayerCustomWeapon`, `getPlayerCustomWeapons`, `getSkins`, `giveCustomWeapon`, `initCustomWeapons`, `openSkinsMenu`, `registerAltFire`, `registerSkin`, `registerWeapon`, `restoreCustomWeaponsLifecycle`, `snapshotCustomWeaponsLifecycle`, `syncCustomWeaponsShop`, `unequipSkin`)
- `native/scripts/addons/discord_bridge.js` — `import * as discordBridge from "./addons/discord_bridge.js";` (exports: `checkRuntimeAlerts`, `cleanupDiscordBridge`, `confirmDiscordLink`, `createDiscordLinkCode`, `getDiscordBridgeStatus`, `getDiscordLinkByDiscordId`, `getDiscordLinkInfo`, `getRecentGriefHistory`, `hasPendingDiscordLinks`, `initDiscordBridge`, `pollDiscordLinkInbox`, `sendDiscordEvent`, `submitPlayerReport`, `unlinkDiscordAccount`)
- `native/scripts/addons/escalation.js` — `import * as escalation from "./addons/escalation.js";` (exports: `Stage`, `advanceStage`, `applyStageLighting`, `getEscalationState`, `getStageMeta`, `initEscalation`, `isEnabled`, `isFinalHoldDefend`, `recordRoundResult`, `setEscalationStage`)
- `native/scripts/addons/ez_compat.js` — `import * as ezCompat from "./addons/ez_compat.js";` (exports: `cleanupEzCompat`, `initEzCompat`, `isActive`, `restoreEzCompat`, `snapshotEzCompat`, `syncAllFromHost`)
- `native/scripts/addons/grenades.js` — `import * as grenades from "./addons/grenades.js";` (exports: `burnPlayer`, `extinguishPlayer`, `freezePlayer`, `initGrenades`, `isBurning`, `isFrozen`, `unfreezePlayer`)
- `native/scripts/addons/items.js` — `import * as items from "./addons/items.js";` (exports: `cleanupItems`, `initItems`, `isMadnessActive`, `pickDropSkill`)
- `native/scripts/addons/lasers.js` — `import * as lasers from "./addons/lasers.js";` (exports: `calibrateArena`, `checkProximityBoxTriggers`, `cleanupLasers`, `createLaserZoneFromTwoPoints`, `exportMapZonesJson`, `getGauntletState`, `getMapZones`, `getTopDodgers`, `getZoneById`, `initLasers`, `isEnabled`, `isGauntletActive`, `normalizeLaserZone`, `nudgeLaserZone`, `reloadMapZones`, `renderLaserZoneWireframe`, `startGauntlet`, `startGauntletAtPlayer`, `stopGauntlet`, `testLaserZone`)
- `native/scripts/addons/leader.js` — `import * as leader from "./addons/leader.js";` (exports: `cleanupLeader`, `initLeader`, `openLeaderOrVoteMenu`)
- `native/scripts/addons/mapvote.js` — `import * as mapvote from "./addons/mapvote.js";` (exports: `castRtv`, `cleanupMapVote`, `getAvailableMaps`, `getNextMap`, `getRtvStatus`, `initMapVote`, `nominateMap`, `openMapVoteHub`, `openNominateMenu`, `startMapVote`)
- `native/scripts/addons/materia.js` — `import * as materia from "./addons/materia.js";` (exports: `MATERIA_PRESETS`, `MATERIA_TYPES`, `castPlayerMateria`, `clearRoundMateria`, `createMateriaZoneFromTwoPoints`, `dropPlayerMateria`, `formatEntWatchLines`, `getActiveEffectCounts`, `getActiveMateriaInstances`, `getActiveWallCount`, `getMateriaCustomMenuItems`, `getMateriaFineTuneItems`, `getMateriaPreset`, `getMateriaSettingsItems`, `getMateriaSpawns`, `getMateriaTypes`, `getMateriaZoneSummaryLines`, `getPlayerMateria`, `giveMateriaToPlayer`, `initMateria`, `isEntWatchEnabledFor`, `normalizeMateriaZone`, `nudgeMateriaZone`, `onMateriaCustomMenuAction`, `onMateriaTestZone`, `registerMateriaType`, `reloadMateriaSpawns`, `renderMateriaZoneWireframe`, `setEntWatchEnabledFor`, `spawnMateriaAt`, `spawnRoundMateria`)
- `native/scripts/addons/nextclient.js` — `import * as nextclient from "./addons/nextclient.js";` (exports: `banHwid`, `cleanupNextClient`, `clearHudSprite`, `getClientInfo`, `getNextClientStats`, `initNextClient`, `isHwidBanned`, `isNextClient`, `listHwidBans`, `sendHudSprite`, `setSandboxCvars`, `unbanHwid`)
- `native/scripts/addons/radar_pings.js` — `import * as radarPings from "./addons/radar_pings.js";` (exports: `PingKind`, `clearPings`, `createPing`, `findBloodScentTarget`, `getActivePings`, `getRadarState`, `initRadarPings`, `isEnabled`, `isPlayerRadarEnabled`, `togglePlayerRadar`)
- `native/scripts/addons/retention.js` — `import * as retention from "./addons/retention.js";` (exports: `cleanupRetention`, `evaluateHappyHourAt`, `getActiveQuests`, `getHappyHourState`, `getIsoWeekKey`, `getPlayerQuestProgress`, `getUtcDateKey`, `initRetention`, `openQuestsMenu`, `restoreRetention`, `setClockForTesting`, `snapshotRetention`)
- `native/scripts/addons/rounds.js` — `import * as rounds from "./addons/rounds.js";` (exports: `cleanupRounds`, `initRounds`)
- `native/scripts/addons/rpg.js` — `import * as rpg from "./addons/rpg.js";` (exports: `adminRespecPlayer`, `adminUnlockFeat`, `allocateNode`, `applyPlayerRpgStats`, `buildWebSnapshot`, `canAllocateNode`, `canRefundNode`, `canRespecNow`, `cleanupRpg`, `cleanupRpgWebSessions`, `computeTreeBonuses`, `createWebSession`, `evaluateFeats`, `getAvailableSp`, `getFeatDefs`, `getFeatProgress`, `getRpgConfig`, `getRpgSnapshot`, `getTotalAvailableSp`, `getTree`, `grantBonusSp`, `initRpg`, `isFeatSatisfied`, `isRpgEnabled`, `openRpgMenu`, `openRpgMotd`, `pollWebBridge`, `printPlayerBonusesChat`, `refundNode`, `resolveWebBaseUrl`, `respecTree`)
- `native/scripts/addons/stripper.js` — `import * as stripper from "./addons/stripper.js";` (exports: `buildFilterSnippet`, `buildModifySnippet`, `cleanupStripper`, `getStripperStats`, `initStripper`, `inspectEntities`)
- `native/scripts/addons/weapons.js` — `import * as weapons from "./addons/weapons.js";` (exports: `canChooseGuns`, `cleanupWeapons`, `equipBotLoadout`, `initWeapons`, `isAutoRebuyEnabled`, `openGunsMenu`, `setAutoRebuyEnabled`, `setBotLoadoutProvider`, `switchBotLoadout`, `toggleAutoRebuy`)
- `native/scripts/core/assets.js` — `import * as assets from "./core/assets.js";` (exports: `cleanupAssets`, `declareAssets`, `getPendingAssets`, `getPrecacheStats`, `initAssets`, `precacheGeneric`, `precacheModel`, `precacheSound`)
- `native/scripts/core/commands.js` — `import * as commands from "./core/commands.js";` (exports: `cleanupCommands`, `getHelpEntries`, `initCommands`, `listCommands`, `registerCommand`, `setAdminChecker`, `unregisterCommand`)
- `native/scripts/core/config.js` — `import * as cfg from "./core/config.js";` (exports: `CONFIG_DIRS`, `DOMAINS`, `SAFE_CUSTOM_CONFIG_RE`, `SAFE_LOCAL_CUSTOM_RE`, `get`, `getBool`, `getDiagnostics`, `getDomain`, `getFloat`, `getInt`, `getRevision`, `getString`, `has`, `loadConfig`, `onReload`, `registerSchema`, `reloadConfig`, `unregisterSchema`)
- `native/scripts/core/engine.js` — `import * as core from "./core/engine.js";` (exports: `HumanReason`, `InfectReason`, `Role`, `State`, `Team`, `WinReason`, `cleanupCore`, `emit`, `endRound`, `findMode`, `getCounts`, `getCurrentMode`, `getModeCount`, `getModeKey`, `getModeName`, `getModes`, `getNextMode`, `getRole`, `getRoundElapsed`, `getRoundNumber`, `getState`, `getStateTimeLeft`, `getTeam`, `humanize`, `infect`, `initCore`, `isBoss`, `isCountdownHold`, `isFirstZombie`, `isFirstZombieFrozen`, `isHero`, `isHuman`, `isModeShopAllowed`, `isPendingRespawn`, `isZombie`, `on`, `registerMode`, `respawn`, `restoreCoreLifecycle`, `setNextMode`, `setOpenMainMenuHandler`, `setRole`, `setSpectator`, `snapshotCoreLifecycle`)
- `native/scripts/core/i18n.js` — `import * as i18n from "./core/i18n.js";` (exports: `broadcastChat`, `cleanupI18n`, `getDefaultLang`, `getEnabledLangs`, `getLangDisplayName`, `getPlayerLang`, `initI18n`, `isPlayerOverrideAllowed`, `openLangMenu`, `registerProfileAdapter`, `reloadI18n`, `restoreI18n`, `setPlayerLang`, `snapshotI18n`, `t`)
- `native/scripts/core/plugins.js` — `import * as plugins from "./core/plugins.js";` (exports: `cleanupCustomPlugins`, `createPluginContext`, `definePlugin`, `discoverCustomPlugins`, `getPlugin`, `listPlugins`, `loadCustomPlugins`, `registerPluginsCommand`, `restoreCustomPlugins`, `snapshotCustomPlugins`)
- `native/scripts/modules/admin.js` — `import * as admin from "./modules/admin.js";` (exports: `SAFE_DYNAMIC_VIP_FLAGS`, `filterSafeDynamicFlags`, `getEffectiveUserFlags`, `hasAllFlags`, `initAdmin`, `isAdmin`, `isGodMode`, `openAdminMenu`, `registerAdminMenuItem`, `registerDynamicFlagProvider`, `unregisterDynamicFlagProvider`)
- `native/scripts/modules/classes.js` — `import * as classes from "./modules/classes.js";` (exports: `ModOp`, `Stat`, `addModifier`, `applyClass`, `canPlayerUseClass`, `cleanupClasses`, `clearModifiers`, `enqueueModelReset`, `enqueueModelSet`, `findClass`, `getAppliedModel`, `getClasses`, `getNextClass`, `getPlayerClass`, `getStat`, `hasModifier`, `initClasses`, `onCanHavePlayerItem`, `openClassMenu`, `recomputeStats`, `registerClass`, `removeModifier`, `restoreClasses`, `setClassFlagChecker`, `setNextClass`, `setPlayerClass`, `snapshotClasses`)
- `native/scripts/modules/combat.js` — `import * as combat from "./modules/combat.js";` (exports: `applyKnockback`, `cleanupCombat`, `findGrenade`, `getAssister`, `getDamageTo`, `getEntityGrenade`, `getPlayerGrenade`, `getRoundDamage`, `getTopDamager`, `getWeaponKb`, `giveGrenade`, `hasGrace`, `initCombat`, `isImpactGrenadeTracked`, `onPlayerBlind`, `registerGrenade`, `restoreCombatLifecycle`, `setGrace`, `setPlayerGrenade`, `setWeaponKb`, `snapshotCombatLifecycle`, `trackImpactGrenade`)
- `native/scripts/modules/director.js` — `import * as director from "./modules/director.js";` (exports: `announceTrigger`, `cleanupDirector`, `clearBoss`, `createEscapeZone`, `getAfkTime`, `getBossState`, `getDefendState`, `getLeader`, `getSemiclipMode`, `getStage`, `getStageFlow`, `getStageName`, `initDirector`, `registerBoss`, `restoreDirector`, `setBoss`, `setLeader`, `setSemiclipMode`, `setStage`, `snapshotDirector`, `startDefend`, `stopDefend`, `triggerEscapeWin`, `tryUnstuck`, `unstuckPlayer`)
- `native/scripts/modules/economy.js` — `import * as economy from "./modules/economy.js";` (exports: `addCredits`, `addXp`, `canAfford`, `cleanupEconomy`, `getCredits`, `getCurrencyName`, `getLevel`, `getNextLevelXp`, `getXp`, `initEconomy`, `isLoaded`, `reloadPlayerFromStorage`, `restoreEconomy`, `saveAllPlayers`, `savePlayer`, `setCredits`, `setLevel`, `setXp`, `takeCredits`)
- `native/scripts/modules/hud.js` — `import * as hud from "./modules/hud.js";` (exports: `BannerPriority`, `HudPreset`, `clearEntWatch`, `clearPersonalBarTime`, `clearPlayerClassOverride`, `getHudPreset`, `getPlayerHudPrefs`, `initHud`, `isEntWatchEnabledFor`, `isHudEnabled`, `openHudMenu`, `registerBossSummaryProvider`, `registerEscalationSummaryProvider`, `registerStatusEffectProvider`, `registerStatusSegmentProvider`, `registerZoneEditorCheck`, `renderEntWatch`, `setEntWatchEnabledFor`, `setHudPreset`, `setPersonalBarTime`, `setPlayerClassOverride`, `showBanner`, `showToast`, `toggleBanners`, `toggleBoss3d`, `toggleHud`, `toggleHudMode`, `toggleSpeedometer`)
- `native/scripts/modules/mapprofile.js` — `import * as mapprofile from "./modules/mapprofile.js";` (exports: `SCHEMA_VERSION`, `STORAGE_NAMESPACE`, `buildProfile`, `cleanupMapProfiler`, `ensureProfile`, `getBalance`, `getProfile`, `initMapProfiler`, `isEnabled`, `profileCurrentMap`, `toBossRules`, `toEscapeZones`, `toTriggerRules`)
- `native/scripts/modules/profiles.js` — `import * as profiles from "./modules/profiles.js";` (exports: `backupAllProfiles`, `bindProfileForTest`, `changePassword`, `changePasswordAsync`, `cleanupProfiles`, `createOrLoadProfileById`, `deleteProfileById`, `flushAllProfiles`, `getExtension`, `getLeaderboard`, `getLoadedProfile`, `getProfile`, `getProfileById`, `getProfileForPlayerId`, `initProfiles`, `isProfileLocked`, `loadProfileFile`, `loginAccount`, `loginAccountAsync`, `makeDefaultProfile`, `markDirty`, `mergeProfiles`, `rebuildIndex`, `registerAccount`, `registerAccountAsync`, `registerExtension`, `registerProfileAccount`, `registerProfileAccountAsync`, `resetPassword`, `resetPasswordAsync`, `resolvePlayerProfile`, `restoreProfiles`, `saveProfileNow`, `setExtension`, `snapshotProfiles`, `updateExtension`, `verifyAccountLogin`, `verifyAccountLoginAsync`)
- `native/scripts/modules/shop.js` — `import * as shop from "./modules/shop.js";` (exports: `buyItem`, `cleanupShop`, `findItem`, `getCooldownLeft`, `getItemCost`, `getItemCount`, `getItemKey`, `getItemName`, `getItems`, `getPlayerPurchases`, `getSkills`, `initShop`, `isItemEnabled`, `openMainMenu`, `openMenu`, `openShopMenu`, `openSkillsMenu`, `registerItem`, `registerMainMenuAction`, `registerMainMenuItem`, `registerMoreMenuItem`, `registerSkill`, `restoreShopLifecycle`, `setAdminChecker`, `setAdminFlagsChecker`, `setCanChooseGunsProvider`, `setItemCost`, `setItemEnabled`, `setRpgSpProvider`, `snapshotShopLifecycle`, `updateItemMeta`)
- `native/scripts/modules/stagehud.js` — `import * as stagehud from "./modules/stagehud.js";` (exports: `cleanupStageHud`, `formatNextStage`, `formatProgressBar`, `formatStageLine`, `getStageHudState`, `initStageHud`, `isEnabled`)
- `native/scripts/modules/zone_editor.js` — `import * as zoneEditor from "./modules/zone_editor.js";` (exports: `bindAimedBspSource`, `cleanupZoneEditor`, `clearZones`, `deleteZone`, `encodeBspSource`, `enterEditor`, `exitEditor`, `exportZonesJson`, `findAimedOrNearbyBspEntity`, `formatBspSource`, `getAimOrFeetPos`, `getEditorSession`, `getRegisteredZoneTypes`, `initZoneEditor`, `isEditing`, `loadZones`, `matchesBspSource`, `nudgeSelectedZone`, `registerZoneType`, `resolveBspSourceInfo`, `runCustomAction`, `saveZones`, `scheduleWireframeSlice`, `selectZone`, `setDraftEmitter`, `setDraftEndAndBuild`)

## Binding consistency and source gaps

Binding coverage compares the C++ export/member declarations with the TypeScript contract at generation time.

- Native-only exports: none
- Declaration-only exports: none

- No known source gaps were detected.
