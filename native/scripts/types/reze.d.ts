/**
 * ReZE Native — TypeScript SDK Definitions (`import * as reze from "reze"`)
 *
 * Matches the frozen C++20 contract in `native/src/engine_api.h`.
 * Provides full VS Code IntelliSense & `tsc --noEmit` static verification
 * for all QuickJS-ng ES2023 game scripts under `native/scripts/`.
 */

declare module "reze" {
  // ==========================================================================
  // Core Math, Colors & Enums
  // ==========================================================================

  export interface Vec3 {
    x: number;
    y: number;
    z: number;
  }

  export interface ColorRgb {
    r: number;
    g: number;
    b: number;
  }

  export const enum CsTeam {
    Unassigned = 0,
    Terrorist = 1,
    CT = 2,
    Spectator = 3,
  }

  export const enum ArmorType {
    None = 0,
    Kevlar = 1,
    VestHelm = 2,
  }

  export const enum GiveType {
    Append = 0,
    Replace = 1,
    DropAndReplace = 2,
  }

  export const enum WinStatus {
    None = 0,
    CTs = 1,
    Terrorists = 2,
    Draw = 3,
  }

  export const enum GrenadeSlot {
    HE = 0,
    Flash = 1,
    Smoke = 2,
  }

  export type SemiclipMode = "off" | "humans" | "all";
  export type HideMode = "off" | "teammates" | "distance";

  export interface HudOptions {
    r?: number;
    g?: number;
    b?: number;
    x?: number;
    y?: number;
    effects?: number;
    fxTime?: number;
    holdTime?: number;
    fadeIn?: number;
    fadeOut?: number;
    /** -1 = auto, 1..4 = fixed GoldSrc HUD channel */
    channel?: number;
  }

  export interface DhudOptions {
    r?: number;
    g?: number;
    b?: number;
    x?: number;
    y?: number;
    effects?: number;
    fxTime?: number;
    holdTime?: number;
    fadeIn?: number;
    fadeOut?: number;
  }

  export interface ScreenFadeOptions {
    duration?: number;
    hold?: number;
    flags?: number;
    r?: number;
    g?: number;
    b?: number;
    alpha?: number;
  }

  export interface ScreenShakeOptions {
    amplitude?: number;
    duration?: number;
    frequency?: number;
  }

  export interface LaserBeamSpec {
    startA: Vec3;
    startB: Vec3;
    velocity: Vec3;
    durationSec?: number;
    telegraphSec?: number;
    radius?: number;
    spriteIndex?: number;
    width?: number;
    noise?: number;
    color?: ColorRgb;
    brightness?: number;
    /** Model path of the endcap glow sprite (e.g. "sprites/glow01.spr"); resolved by the native layer, falls back to the main sprite when unprecached/missing. */
    endcapModel?: string;
    /** Scale of the endcap glow sprite (0.45 normal, 0.55 cataclysm). */
    endcapScale?: number;
    /** Sprite index of the bright inner core beam rendered inside the outer halo. */
    coreSpriteIndex?: number;
    /** Width of the inner core beam (6 for HIGH double-rail, 7 otherwise). */
    coreWidth?: number;
    /** Sprite index of the lightning crackle overlay (0 = disabled). */
    crackleSpriteIndex?: number;
    /** Width of the crackle overlay beam. */
    crackleWidth?: number;
    /** Noise amplitude of the crackle overlay beam. */
    crackleNoise?: number;
    /** Sprite index of the shockwave ring spawned at the beam origin. */
    shockwaveSpriteIndex?: number;
    /** Spawn a dynamic light at the beam origin while the beam is active. */
    enableDlight?: boolean;
    /** Radius of the beam dynamic light (20 LOW, 22 otherwise). */
    dlightRadius?: number;
    /** Emit spark temp-entities along the beam while it sweeps. */
    enableSparks?: boolean;
    /** Vertical offset between the two rails of a HIGH double-rail beam (0 = single rail). */
    doubleRailOffsetZ?: number;
    /** bit 0 = CT/Human, bit 1 = Terrorist/Zombie (default 3 = both) */
    teamMask?: number;
    /** <= 0 => hit each player at most once per laser */
    hitCooldownSec?: number;
    tag?: string;
  }

  export interface LaserBeamInfo {
    id: number;
    tag: string;
    startA: Vec3;
    startB: Vec3;
    curA: Vec3;
    curB: Vec3;
    velocity: Vec3;
    elapsedSec: number;
    telegraphSec: number;
    durationSec: number;
    active: boolean;
    color: ColorRgb;
  }

  export interface MenuItemSpec {
    id: string;
    label: string;
    enabled?: boolean;
  }

  export interface MenuSpec {
    title: string;
    items: MenuItemSpec[];
    timeoutSec?: number;
    exitOption?: boolean;
  }

  // ==========================================================================
  // Event Payloads & Cancellable Hook Interface
  // ==========================================================================

  export interface CancellableEvent {
    readonly cancelled: boolean;
    cancel(): void;
  }

  export interface RoundStartEvent {
    completeReset: boolean;
  }

  export interface RoundEndEvent extends CancellableEvent {
    status: WinStatus;
    scenarioEvent: number;
    delay: number;
  }

  export interface PlayerConnectEvent extends CancellableEvent {
    playerId: number;
    name: string;
    ip: string;
  }

  export interface PlayerDisconnectEvent {
    playerId: number;
    reason: string;
  }

  export interface PlayerKilledEvent {
    victim: Player;
    attacker: Player | null;
    inflictor: number;
    gibMode: number;
    headshot: boolean;
  }

  export interface PlayerCanRespawnEvent extends CancellableEvent {
    player: Player;
    canRespawn: boolean;
  }

  export interface PlayerResetMaxSpeedEvent extends CancellableEvent {
    player: Player;
    maxSpeed: number;
  }

  export interface PlayerTraceAttackEvent extends CancellableEvent {
    victim: Player;
    attacker: Player | null;
    damage: number;
    dir: Vec3;
    hitgroup: number;
    damageBits: number;
  }

  export interface PlayerTakeDamageEvent extends CancellableEvent {
    victim: Player;
    inflictor: number;
    attacker: Player | null;
    damage: number;
    damageBits: number;
    hitgroup: number;
  }

  export interface PlayerTakeDamageImpulseEvent extends CancellableEvent {
    victim: Player;
    attacker: Player | null;
    knockbackForce: number;
    velModifier: number;
  }

  export interface PlayerJumpPreEvent extends CancellableEvent {
    player: Player;
    velocity: Vec3;
    flags: number;
    oldButtons: number;
  }

  export interface PlayerJumpPostEvent {
    player: Player;
    velocity: Vec3;
    flags: number;
  }

  export interface WeaponDeployEvent extends CancellableEvent {
    player: Player;
    weaponEnt: number;
    weaponId: number;
    viewModel: string;
    weaponModel: string;
    viewBody: number;
    skin: number;
  }

  export interface WeaponReloadEvent {
    player: Player;
    weaponEnt: number;
    weaponId: number;
  }

  export interface WeaponAltFireEvent extends CancellableEvent {
    player: Player;
    weaponEnt: number;
    weaponId: number;
  }

  export interface GrenadeThrowEvent extends CancellableEvent {
    player: Player;
    grenadeEnt: number;
    slot: GrenadeSlot;
    fuseTime: number;
  }

  export interface GrenadeExplodeEvent extends CancellableEvent {
    owner: Player | null;
    grenadeEnt: number;
    slot: GrenadeSlot;
    origin: Vec3;
  }

  export interface ClientCommandEvent extends CancellableEvent {
    player: Player;
    command: string;
    args: string;
  }

  export interface ShowVguiMenuEvent extends CancellableEvent {
    player: Player;
    menuId: number;
  }

  export interface ChooseTeamEvent extends CancellableEvent {
    player: Player;
    slot: number;
  }

  export interface HasRestrictItemEvent extends CancellableEvent {
    player: Player;
    itemId: number;
    restType: number;
    restricted: boolean;
  }

  export interface CanHavePlayerItemEvent extends CancellableEvent {
    player: Player;
    itemId: number;
    canHave: boolean;
  }

  export interface PlayerBlindEvent extends CancellableEvent {
    player: Player;
    untilTime: number;
    holdTime: number;
    fadeTime: number;
    alpha: number;
  }

  export interface EntityUseEvent extends CancellableEvent {
    entity: Entity;
    caller: number;
    activator: number;
    useType: number;
    value: number;
  }

  export interface EntityTouchEvent extends CancellableEvent {
    entity: Entity;
    other: number;
  }

  export interface BreakableDamageEvent extends CancellableEvent {
    entity: Entity;
    inflictor: number;
    attacker: Player | null;
    damage: number;
    damageBits: number;
  }

  export interface BreakableKilledEvent {
    entity: Entity;
    attacker: Player | null;
  }

  export interface BossDamageEvent extends CancellableEvent {
    entity: Entity;
    inflictor: number;
    attacker: Player | null;
    damage: number;
    damageBits: number;
  }

  export interface GameTextEvent {
    entity: Entity;
    activator: number;
    targetname: string;
    message: string;
    holdTime: number;
  }

  export interface MenuResponseEvent {
    player: Player;
    menuId: number;
    itemIndex: number;
    itemId: string;
  }

  export interface LaserHitEvent {
    laserId: number;
    tag: string;
    player: Player;
    hitPos: Vec3;
    velocity: Vec3;
    ducking: boolean;
  }

  export interface NextClientInfo {
    readonly active: boolean;
    readonly verified: boolean;
    readonly version: string;
    readonly major: number;
    readonly minor: number;
    readonly patch: number;
    readonly platform: string;
    readonly hwid: string;
  }

  export interface NextClientHudSprite {
    channel: number;
    sprite: string;
    r?: number;
    g?: number;
    b?: number;
    alpha?: number;
    frame?: number;
    frameRate?: number;
    inTime?: number;
    holdTime?: number;
    outTime?: number;
    x?: number;
    y?: number;
    rectLeft?: number;
    rectTop?: number;
    rectRight?: number;
    rectBottom?: number;
    scaleX?: number;
    scaleY?: number;
    renderMode?: number;
  }

  export interface NextClientStats {
    activeClients: number;
    sandboxCvarMsgId: number;
    hudSpriteMsgId: number;
    privateAssets: number;
  }

  export interface NextClientReadyEvent {
    player: Player;
    version: string;
    verified: boolean;
    platform: string;
    hwid: string;
  }

  export interface NextClientHwidEvent {
    player: Player;
    hwid: string;
  }

  export interface EventMap {
    map_start: (mapName: string) => void;
    map_end: () => void;
    tick_10hz: (gameTime: number) => void;
    tick_1hz: (gameTime: number) => void;
    /** Runs before a candidate reload context is created so persistent state can be captured. */
    prepare_reload: () => void;
    before_reload: () => void;
    after_reload: (reloadCount: number) => void;
    round_start_pre: (ev: RoundStartEvent) => void;
    round_start: (ev: RoundStartEvent) => void;
    round_end: (ev: RoundEndEvent) => void;
    check_win_conditions: (ev: CancellableEvent) => void;
    player_connect: (ev: PlayerConnectEvent) => void;
    player_putinserver: (player: Player) => void;
    player_disconnect: (ev: PlayerDisconnectEvent) => void;
    player_spawn: (player: Player) => void;
    player_killed: (ev: PlayerKilledEvent) => void;
    player_can_respawn: (ev: PlayerCanRespawnEvent) => void;
    player_reset_maxspeed: (ev: PlayerResetMaxSpeedEvent) => void;
    player_trace_attack: (ev: PlayerTraceAttackEvent) => void;
    player_take_damage: (ev: PlayerTakeDamageEvent) => void;
    player_take_damage_impulse: (ev: PlayerTakeDamageImpulseEvent) => void;
    player_jump_pre: (ev: PlayerJumpPreEvent) => void;
    player_jump_post: (ev: PlayerJumpPostEvent) => void;
    weapon_deploy: (ev: WeaponDeployEvent) => void;
    weapon_reload: (ev: WeaponReloadEvent) => void;
    weapon_alt_fire: (ev: WeaponAltFireEvent) => void;
    grenade_throw: (ev: GrenadeThrowEvent) => void;
    grenade_explode: (ev: GrenadeExplodeEvent) => void;
    client_command: (ev: ClientCommandEvent) => void;
    show_vgui_menu: (ev: ShowVguiMenuEvent) => void;
    choose_team: (ev: ChooseTeamEvent) => void;
    has_restrict_item: (ev: HasRestrictItemEvent) => void;
    can_have_player_item: (ev: CanHavePlayerItemEvent) => void;
    player_blind: (ev: PlayerBlindEvent) => void;
    entity_use: (ev: EntityUseEvent) => void;
    entity_touch: (ev: EntityTouchEvent) => void;
    entity_breakable_damage: (ev: BreakableDamageEvent) => void;
    entity_breakable_killed: (ev: BreakableKilledEvent) => void;
    boss_damage: (ev: BossDamageEvent) => void;
    game_text: (ev: GameTextEvent) => void;
    menu_response: (ev: MenuResponseEvent) => void;
    laser_hit: (ev: LaserHitEvent) => void;
    nextclient_ready: (ev: NextClientReadyEvent) => void;
    nextclient_hwid: (ev: NextClientHwidEvent) => void;
  }

  /** Subscribe to an engine event; returns an unsubscribe function. */
  export function on<K extends keyof EventMap>(event: K, handler: EventMap[K]): () => void;

  /** Unsubscribe a handler previously registered with `on` (matched by function identity); returns true if a listener was removed. */
  export function off<K extends keyof EventMap>(event: K, handler: EventMap[K]): boolean;

  /** Register a server/RCON console command handled in JS. */
  export function registerCommand(name: string, handler: (args: string[]) => void): void;

  /** Register a server/RCON console command handled in JS (alias of `registerCommand`). */
  export function registerServerCommand(name: string, handler: (args: string[]) => void): void;

  /** Cvar convenience alias for `server.getCvarFloat/getCvarString/setCvarFloat/setCvarString`. */
  export const cvar: {
    getFloat(name: string): number;
    getString(name: string): string;
    setFloat(name: string, value: number): void;
    setString(name: string, value: string): void;
  };

  // ==========================================================================
  // Player & Entity Handles
  // ==========================================================================

  export interface Player {
    readonly id: number;
    readonly connected: boolean;
    readonly alive: boolean;
    readonly bot: boolean;
    readonly isBot: boolean;
    readonly hltv: boolean;
    readonly name: string;
    readonly authId: string;
    readonly ip: string;
    readonly userId: number;

    team: CsTeam;
    readonly joined: boolean;
    health: number;
    maxHealth: number;
    armor: number;
    readonly armorType: ArmorType;
    frags: number;
    deaths: number;
    account: number;
    origin: Vec3;
    velocity: Vec3;
    viewAngles: Vec3;
    readonly viewOfs: Vec3;
    flags: number;
    readonly buttons: number;
    readonly oldButtons: number;
    maxSpeed: number;
    gravity: number;
    nextAttack: number;
    setFixangle(fixangle: number): void;
    fov: number;
    readonly activeWeaponId: number;
    readonly activeWeaponEnt: number;
    readonly model: string;

    setTeam(team: CsTeam, sendTeamInfo?: boolean, checkWinConditions?: boolean): boolean;
    setArmor(armor: number, type: ArmorType): void;
    respawn(): boolean;
    forceJoinTeam(team: CsTeam, respawnIfAllowed?: boolean): boolean;
    kill(silent?: boolean): boolean;
    resetMaxSpeed(): void;
    setModel(modelName: string, updateIndex?: boolean): boolean;
    resetModel(updateIndex?: boolean): boolean;
    setViewModel(vmodel: string): void;
    setWeaponModel(pmodel: string): void;
    sendWeaponAnim(anim: number, body?: number): void;
    setRendering(fx: number, color: ColorRgb, mode: number, amount: number): void;
    setNightVision(hasNvg: boolean, enabled: boolean): void;

    giveItem(classname: string, type?: GiveType): number;
    removeAllItems(removeSuit?: boolean): boolean;
    removeItem(classname: string): boolean;
    removeSlot(slot: number, removeAmmo?: boolean): boolean;
    dropItem(classname: string): number;
    hasItem(classname: string): boolean;
    getBpAmmo(weaponId: number): number;
    setBpAmmo(weaponId: number, amount: number): void;

    applyKnockback(deltaVel: Vec3, attackerId?: number, maxSpeed?: number, maxZ?: number): void;
    unstuck(): boolean;
    getInfoKey(key: string): string;
    clientCommand(cmd: string): void;

    chat(text: string): void;
    centerText(text: string): void;
    consolePrint(text: string): void;
    hud(opts: HudOptions, text: string): void;
    dhud(opts: DhudOptions, text: string): void;
    barTime2(durationSec: number, startPercent?: number): void;
    scenarioIcon(active: boolean, sprite: string, alpha?: number, flashRate?: number, flashDelay?: number): void;
    statusIcon(status: number, sprite: string, r?: number, g?: number, b?: number): void;
    money(amount: number, flash?: boolean): void;
    screenFade(opts: ScreenFadeOptions): void;
    screenShake(opts?: ScreenShakeOptions): void;
    statusText(line: number, text: string): void;
    showMenu(spec: MenuSpec, onSelect?: (itemIndex: number, itemId: string) => void): number;
    /**
     * Shows the CS 1.6 MOTD window (VGUI MOTD) to this player: optional
     * ServerName `title` + HTML `content` chunked natively (1536 bytes max).
     * Returns false for bots, HLTV and disconnected players.
     */
    showMotd(title: string, content: string): boolean;
    closeMenu(): void;
    readonly nextClient: NextClientInfo;
    setSandboxCvars(cvars: Record<string, string>): boolean;
    sendHudSprite(spec: NextClientHudSprite): boolean;
    clearHudSprite(channel: number): boolean;
  }

  export interface Entity {
    readonly id: number;
    readonly valid: boolean;
    readonly classname: string;
    readonly targetname: string;
    readonly target: string;
    readonly model: string;
    readonly message: string;

    origin: Vec3;
    velocity: Vec3;
    angles: Vec3;
    readonly mins: Vec3;
    readonly maxs: Vec3;
    health: number;
    maxHealth: number;
    owner: number;
    solid: number;
    moveType: number;

    setBounds(mins: Vec3, maxs: Vec3): void;
    getIntUser(slot: 1 | 2 | 3 | 4): number;
    setIntUser(slot: 1 | 2 | 3 | 4, value: number): void;
    setNextThink(gameTime: number): void;
    setRendering(fx: number, color: ColorRgb, mode: number, amount: number): void;
    setAnim(sequence: number, framerate?: number, forceRestart?: boolean): void;
    dmgtime: number;
    body: number;
    skin: number;
    remove(): void;
  }

  export interface BossEntitySpec {
    origin: Vec3;
    model: string;
    mins?: Vec3;
    maxs?: Vec3;
    sequence?: number;
    framerate?: number;
    scale?: number;
    color?: ColorRgb;
    renderFx?: number;
    renderAmt?: number;
  }

  // ==========================================================================
  // 60 Hz Native Boss Motor (reze.bossMotor)
  // ==========================================================================

  export type BossMoveMode = "idle" | "move" | "hold" | "dash";

  export interface BossArenaWall {
    ax: number;
    ay: number;
    bx: number;
    by: number;
    minZ?: number;
    maxZ?: number;
    halfThickness?: number;
  }

  export interface BossMotorConfig {
    bodyRadius?: number;
    minsZ?: number;
    maxsZ?: number;
    hoverZ?: number;
    hoverBobAmp?: number;
    hoverBobFreq?: number;
    initialFloorZ?: number;
    stepHeight?: number;
    maxSafeDrop?: number;
    accel?: number;
    decel?: number;
    turnRateDeg?: number;
    nominalWalkSpeed?: number;
    nominalRunSpeed?: number;
    seqIdle?: number;
    seqWalk?: number;
    seqRun?: number;
    separationEnabled?: boolean;
    walls?: BossArenaWall[];
  }

  export interface BossMotorCommand {
    mode?: BossMoveMode;
    goal?: Vec3;
    facePos?: Vec3;
    hasFacePos?: boolean;
    dashDir?: Vec3;
    desiredSpeed?: number;
    maxTurnRateDeg?: number;
    leashCenter?: Vec3;
    leashRadius?: number;
    animLocked?: boolean;
    allowDrop?: boolean;
    preferRun?: boolean;
  }

  export interface BossMotorState {
    active: boolean;
    origin: Vec3;
    velocity: Vec3;
    speed2D: number;
    yaw: number;
    floorZ: number;
    onGround: boolean;
    wallBlocked: boolean;
    wallHit: boolean;
    wallNormal: Vec3;
    stuckTime: number;
  }

  export const players: {
    all(): Player[];
    alive(): Player[];
    byId(id: number): Player | null;
    count(): number;
  };

  export interface TraceLineResult {
    endPos: Vec3;
    planeNormal: Vec3;
    fraction: number;
    hitEnt: number;
    allSolid: boolean;
    startSolid: boolean;
  }

  export const entities: {
    byId(ent: number): Entity | null;
    create(classname: string): Entity | null;
    createTriggerBox(mins: Vec3, maxs: Vec3, targetname?: string): Entity | null;
    createSolidBox(mins: Vec3, maxs: Vec3, modelPath?: string, targetname?: string): Entity | null;
    useEntity(entId: number, activatorId?: number): boolean;
    fireTargets(targetname: string, activatorId?: number): number;
    createBoss(spec: BossEntitySpec): Entity | null;
    destroyBoss(entId: number): void;
    findByClass(classname: string): Entity[];
    findInSphere(origin: Vec3, radius: number): Entity[];
    isHullVacant(origin: Vec3, ducked?: boolean, ignoreEnt?: number): boolean;
    traceLine(start: Vec3, end: Vec3, ignoreEnt?: number, ignoreMonsters?: boolean): TraceLineResult | null;
    traceHull(start: Vec3, end: Vec3, hullType?: number, ignoreEnt?: number, ignoreMonsters?: boolean): TraceLineResult | null;
    getWeaponClip(weaponEnt: number): number;
    setWeaponClip(weaponEnt: number, clip: number): void;
    getWeaponMaxBpAmmo(weaponId: number): number;
    getWeaponMaxClip(weaponId: number): number;
    getWeaponIdByName(classname: string): number;
  };

  // ==========================================================================
  // Server, World, Messaging & Temp-Entity FX
  // ==========================================================================

  /** QuickJS VM diagnostics snapshot returned by `server.vmStats()` / `perf.vmStats()`. */
  export interface VmStats {
    initialized: boolean;
    reloadCount: number;
    eventsDispatched: number;
    exceptionsCaught: number;
    watchdogTrips: number;
    /** Wall-time multiplier for development runtimes; production is always 1. */
    watchdogScale: number;
    lastReloadMs: number;
    peakEventMs: number;
    activeTimers: number;
    /** Active edict count (live from engine when available, seeded at ServerActivate). */
    edictCount: number;
    /** Maximum edict slots (`gpGlobals->maxEntities`), 0 when no map is active. */
    maxEdicts: number;
    scriptsDir: string;
    lastError: string;
    memoryUsedBytes: number;
    mallocSize: number;
    qjsVersion: string;
  }

  /** GoldSrc precache budget and window status returned by `server.precacheStats()`. */
  export interface PrecacheStats {
    open: boolean;
    models: number;
    sounds: number;
    generic: number;
    maxModels: number;
    maxSounds: number;
    maxGeneric: number;
    lateBlocked: number;
    engineModels: number;
    engineSounds: number;
    engineGeneric: number;
    unprecacherEnabled: boolean;
    unprecacherRules: number;
    blockedModels: number;
    blockedSounds: number;
    blockedGeneric: number;
    replacedModels: number;
    replacedSounds: number;
    replacedGeneric: number;
  }

  /** Native GoldSrc BSP entity Stripper status returned by `server.stripperStats()`. */
  export interface StripperStats {
    enabled: boolean;
    patched: boolean;
    mapName: string;
    filterRules: number;
    modifyRules: number;
    addRules: number;
    filteredCount: number;
    modifiedCount: number;
    addedCount: number;
  }

  export const server: {
    readonly version: string;
    readonly mapName: string;
    readonly cstrikeDir: string;
    readonly scriptsDir: string;
    readonly gameTime: number;
    readonly realTime: number;
    readonly maxPlayers: number;
    readonly gameStarted: boolean;
    readonly freezePeriod: boolean;
    readonly roundElapsed: number;
    readonly apiVersions: {
      rehldsMajor: number;
      rehldsMinor: number;
      regameMajor: number;
      regameMinor: number;
    };
    print(msg: string): void;
    command(cmd: string): void;
    /** Direct engine level change (pfnChangeLevel); pfnServerCommand rejects map/changelevel from plugins. */
    changeMap(map: string, landmark?: string): void;
    log(msg: string): void;
    error(msg: string): void;
    getCvarFloat(name: string): number;
    getCvarString(name: string): string;
    setCvarFloat(name: string, value: number): void;
    setCvarString(name: string, value: string): void;
    endRound(status: WinStatus, scenarioEvent: number, delay: number, message?: string, sound?: string): boolean;
    precacheModel(path: string): number;
    precacheSound(path: string): number;
    precacheGeneric(path: string): number;
    isPrecacheOpen(): boolean;
    precacheStats(): PrecacheStats;
    reloadPrecacheRules(): boolean;
    stripperStats(): StripperStats;
    reloadStripperRules(): boolean;
    radiusDamage(origin: Vec3, inflictor: number, attacker: number, damage: number, radius: number, damageBits: number): void;
    readFile(relPath: string): string | null;
    /**
     * Writes are restricted to `addons/reze/data/` under the cstrike dir; paths escaping it are
     * rejected, and symlinked targets are refused. The content is written to a `<file>.tmp` sibling
     * (mode 0600, `O_NOFOLLOW`) and atomically renamed over the target; no `fsync` is performed
     * (non-durable fast path).
     */
    writeFile(relPath: string, content: string): boolean;
    /**
     * Atomic write restricted to `addons/reze/data/`; symlinked targets are refused. Writes to a
     * `<file>.tmp` sibling (mode 0600, `O_NOFOLLOW`), then renames over the target. With
     * `keepBackup = true` (default) the write is durable: the tmp file is `fsync()`ed, an existing
     * non-empty target is first copied to `<file>.bak`, and the parent directory is `fsync()`ed
     * after the rename. With `keepBackup = false` it is an ephemeral non-fsynced fast path intended
     * for transient IPC files.
     */
    writeFileAtomic(relPath: string, content: string, keepBackup?: boolean): boolean;
    /** Lists entries of a directory inside `addons/reze/{data,scripts,configs}/` or `addons/amxmodx/configs/reze/` (or those root dirs themselves), sorted ascending; missing or disallowed dirs yield `[]`. */
    listDir(relPath: string): string[];
    /** Deletes a file inside `addons/reze/data/`; returns false for missing paths and directories. */
    deleteFile(relPath: string): boolean;
    /** Lowercase hex SHA-256 of `text`. */
    sha256(text: string): string;
    /** Salted iterated SHA-256 password hash (iterations clamped to [1, 20000], default 2000), lowercase hex. */
    hashPassword(password: string, salt: string, iterations?: number): string;
    /** PBKDF2-HMAC-SHA-256 password hash (iterations clamped to [1, 1000000], default 200000), lowercase hex. */
    hashPasswordPbkdf2(password: string, salt: string, iterations?: number): string;
    /** Async PBKDF2-HMAC-SHA-256 password hash on a dedicated worker thread (iterations clamped to [1, 1000000], default 200000), lowercase hex. Rejects with `"pbkdf2_queue_full"` if the 32-job pending queue is saturated. */
    hashPasswordPbkdf2Async(password: string, salt: string, iterations?: number): Promise<string>;
    /** OS CSPRNG bytes (getrandom(2) with /dev/urandom fallback) as lowercase hex; `bytes` clamped to [1, 64], default 16. */
    randomHex(bytes?: number): string;
    fileExists(relPath: string): boolean;
    vmStats(): VmStats;
    registerNextClientAsset(origPath: string, nclPath: string, replace?: boolean): boolean;
    nextClientStats(): NextClientStats;
  };

  export const hud: {
    chat(target: number, text: string): void;
    centerText(target: number, text: string): void;
    hud(target: number, opts: HudOptions, text: string): void;
    dhud(target: number, opts: DhudOptions, text: string): void;
    barTime2(target: number, durationSec: number, startPercent?: number): void;
    scenarioIcon(target: number, active: boolean, sprite: string, alpha?: number, flashRate?: number, flashDelay?: number): void;
    statusIcon(target: number, status: number, sprite: string, r?: number, g?: number, b?: number): void;
    money(target: number, amount: number, flash?: boolean): void;
    screenFade(target: number, opts: ScreenFadeOptions): void;
    screenShake(target: number, opts: ScreenShakeOptions): void;
    statusText(target: number, line: number, text: string): void;
    deathMessage(killer: number, victim: number, headshot: boolean, weaponName: string): void;
  };

  /**
   * CS 1.6 radar protocol bindings. All messages are sent unreliable
   * (MSG_BROADCAST / MSG_ONE_UNRELIABLE); bots and HLTV are skipped
   * automatically. `target` is a 1-based player slot, `0` = broadcast.
   *
   * Stock CS 1.6 team semantics:
   * - CT clients render `HostagePos` / `HostageK` hostage markers.
   * - Terrorist clients render `BombDrop` / `BombPickup` bomb markers.
   * A message sent to the "wrong" team is simply ignored by that client.
   */
  export const radar: {
    /**
     * CT radar hostage marker: `flag = 1` adds/updates the marker at `origin`,
     * `flag = 0` removes it. `slotId` is clamped to 1..20 by the native layer.
     */
    hostagePos(target: number, slotId: number, origin: Vec3, flag?: number): void;
    /** CT radar: remove the hostage marker for `slotId` (hostage killed or rescued). */
    hostageKill(target: number, slotId: number): void;
    /** CT radar convenience: flash a hostage marker at `origin`, then immediately clear it. */
    hostageAlert(target: number, slotId: number, origin: Vec3): void;
    /**
     * T radar bomb marker at `origin`; `planted = true` renders the planted-bomb
     * icon, `false` the dropped-bomb icon.
     */
    bombDrop(target: number, origin: Vec3, planted?: boolean): void;
    /** T radar: remove the bomb marker (bomb picked up, defused or exploded). Empty payload. */
    bombPickup(target: number): void;
  };

  export const sound: {
    emit(ent: number, recipient: number, channel: number, sample: string, vol?: number, attn?: number, flags?: number, pitch?: number): boolean;
    /** World-anchored sound emitted at an origin (no entity), heard by clients in range. */
    emitAt(origin: Vec3, sample: string, vol?: number, attn?: number, flags?: number, pitch?: number): boolean;
    sendAudio(recipient: number, sample: string, pitch?: number): void;
  };

  export const fx: {
    beamCylinder(origin: Vec3, radius: number, spriteIndex: number, opts?: {
      startFrame?: number;
      frameRate?: number;
      lifeTenths?: number;
      width?: number;
      noise?: number;
      color?: ColorRgb;
      brightness?: number;
      speed?: number;
    }): void;
    beamFollow(ent: number, spriteIndex: number, lifeTenths: number, width: number, color: ColorRgb, brightness?: number): void;
    beamPoints(start: Vec3, end: Vec3, spriteIndex: number, lifeTenths: number, width: number, color: ColorRgb, brightness?: number, noise?: number, speed?: number): void;
    /** Per-player private TE_BEAMPOINTS (target=playerId, bots/HLTV skipped; 0=broadcast). */
    beamPointsTo(target: number, start: Vec3, end: Vec3, spriteIndex: number, lifeTenths: number, width: number, color: ColorRgb, brightness?: number, noise?: number, speed?: number): void;
    /** TE_BEAM between two entity indices (startEnt -> endEnt) with full color/brightness/noise/speed control. */
    beamEnts(startEnt: number, endEnt: number, spriteIndex: number, lifeTenths: number, width: number, color: ColorRgb, brightness?: number, noise?: number, speed?: number): void;
    /** Kills a beam temp-entity previously created via `beamEnts` (TE_KILLBEAM). */
    killBeam(ent: number): void;
    dlight(origin: Vec3, radius: number, color: ColorRgb, lifeTenths: number, decayRate?: number): void;
    tempSprite(origin: Vec3, spriteIndex: number, scaleTenths?: number, brightness?: number): void;
    sparks(origin: Vec3): void;
  };

  export interface WorldUiStats {
    activeBars: number;
    activePopups: number;
    hpSpriteReady: boolean;
    dmgSpriteReady: boolean;
    spritesReady: boolean;
  }

  /** Native 3D world-space Boss HP bar & globally-aggregated damage numbers. */
  export const worldUi: {
    precache(): boolean;
    setBossBar(bossEntId: number, origin: Vec3, ratio: number, zOffset?: number, scale?: number): boolean;
    removeBossBar(bossEntId: number): void;
    recordBossDamage(bossEntId: number, origin: Vec3, damage: number, critical?: boolean): void;
    setPlayerEnabled(playerId: number, enabled: boolean): void;
    isPlayerEnabled(playerId: number): boolean;
    clear(): void;
    stats(): WorldUiStats;
  };

  // ==========================================================================
  // Native C++ Superpowers: BSP Graph, Network /hide, Semiclip, Physics
  // ==========================================================================

  export interface BspTargetLink {
    target: string;
    delaySec: number;
  }

  export interface BspEntityInfo {
    bspIndex: number;
    classname: string;
    targetname: string;
    target: string;
    message: string;
    model: string;
    spawnflags: number;
    wait: number;
    delay: number;
    health: number;
    origin: Vec3;
    mins: Vec3;
    maxs: Vec3;
    centroid: Vec3;
    hasBrushBounds: boolean;
    outputs: BspTargetLink[];
    reverseActivators: number[];
    props: Record<string, string>;
  }

  export type BspActivationMethod = "use" | "shoot" | "touch" | "trigger";
  export type BspBreakableKind = "obstacle" | "denial_bridge" | "boss";

  export interface BspModelBounds {
    mins: Vec3;
    maxs: Vec3;
    origin?: Vec3;
  }

  export interface BspActivatorLink {
    activatorBspIndex: number;
    activatorClassname: string;
    activatorTargetname: string;
    activatorPos: Vec3;
    method: BspActivationMethod;
    totalDelaySec: number;
    waitSec: number;
    depth: number;
  }

  export interface BspDoorInfo {
    bspIndex: number;
    classname: string;
    targetname: string;
    model: string;
    centroid: Vec3;
    mins: Vec3;
    maxs: Vec3;
    startOpen: boolean;
    toggleable: boolean;
    useOnly: boolean;
    passable: boolean;
    waitSec: number;
    activators: BspActivatorLink[];
  }

  export interface BspBreakableInfo {
    bspIndex: number;
    targetname: string;
    model: string;
    centroid: Vec3;
    mins: Vec3;
    maxs: Vec3;
    health: number;
    triggerOnly: boolean;
    kind: BspBreakableKind;
    activators: BspActivatorLink[];
  }

  export interface BspVehicleWaypoint {
    bspIndex: number;
    targetname: string;
    origin: Vec3;
    speed: number;
    fireTarget: string;
    isStop: boolean;
  }

  export interface BspVehicleInfo {
    bspIndex: number;
    classname: string;
    targetname: string;
    model: string;
    boardingOrigin: Vec3;
    finalDestination: Vec3;
    mins: Vec3;
    maxs: Vec3;
    safeDeckMins: Vec3;
    safeDeckMaxs: Vec3;
    speed: number;
    totalTravelDist: number;
    isEscapeVehicle: boolean;
    waypoints: BspVehicleWaypoint[];
    activators: BspActivatorLink[];
  }

  export interface BspTeleportInfo {
    triggerBspIndex: number;
    targetname: string;
    destName: string;
    model: string;
    triggerOrigin: Vec3;
    triggerMins: Vec3;
    triggerMaxs: Vec3;
    destOrigin: Vec3;
    destAngles: Vec3;
    hasDestination: boolean;
    startsDisabled: boolean;
    activators: BspActivatorLink[];
  }

  export interface BspButtonInfo {
    bspIndex: number;
    classname: string;
    targetname: string;
    target: string;
    model: string;
    position: Vec3;
    mins: Vec3;
    maxs: Vec3;
    method: BspActivationMethod;
    waitSec: number;
    delaySec: number;
    targetBspIndices: number[];
  }

  export interface BspCausalGraph {
    doors: BspDoorInfo[];
    breakables: BspBreakableInfo[];
    vehicles: BspVehicleInfo[];
    teleports: BspTeleportInfo[];
    buttons: BspButtonInfo[];
  }

  export interface BspObjectiveInfo {
    bspIndex: number;
    classname: string;
    targetname: string;
    label: string;
    position: Vec3;
    defendSeconds: number;
    isEscape: boolean;
    order: number;
  }

  export interface BspMapData {
    mapName: string;
    bspPath: string;
    valid: boolean;
    bspVersion: number;
    parseTimeMs: number;
    entities: BspEntityInfo[];
    objectives: BspObjectiveInfo[];
    causal: BspCausalGraph;
  }

  export const bsp: {
    getMapData(): BspMapData;
    getEntities(classname?: string): BspEntityInfo[];
    getObjectives(): BspObjectiveInfo[];
    getCausalGraph(): BspCausalGraph;
    parseSynthetic(entityText: string, modelBounds?: BspModelBounds[], mapName?: string): BspMapData;
  };

  export const hide: {
    setMode(playerId: number, mode: HideMode, radius?: number): void;
    getMode(playerId: number): { mode: HideMode; radius: number };
    /** Alias of `setMode`. */
    setPlayerMode(playerId: number, mode: HideMode, radius?: number): void;
    /** Alias of `getMode`. */
    getPlayerMode(playerId: number): { mode: HideMode; radius: number };
    /**
     * Per-host visibility mask: 32-slot bitmask where bit `i - 1` (i.e. `1 << (id - 1)`)
     * corresponds to player slot `id`, 1..32. A set bit means that player entity is
     * hidden from the host (entity_state_s packing skipped in `MM_AddToFullPack`).
     */
    setMask(hostId: number, mask: number): void;
    getMask(hostId: number): number;
    refresh(): void;
  };

  export const semiclip: {
    setMode(mode: SemiclipMode): void;
    getMode(): SemiclipMode;
    /** logicalTeam: 0=none, 1=human, 2=zombie */
    setPlayerTeam(playerId: number, logicalTeam: number): void;
  };

  export const physics: {
    setFastBhop(enabled: boolean, maxSpeed?: number): void;
    isFastBhop(): boolean;
    getBhopMaxSpeed(): number;
    setNoJumpSlowdown(enabled: boolean): void;
    isNoJumpSlowdown(): boolean;
    /**
     * `allowedPlayerMask` is a 32-slot bitmask: bit `i - 1` (i.e. `1 << (id - 1)`) =
     * player slot `id`, 1..32 (0xFFFFFFFF = everyone).
     */
    setDoubleJump(enabled: boolean, boostZ?: number, allowedPlayerMask?: number, maxAirJumps?: number): void;
  };

  export const lighting: {
    /** Sets a global light style (pattern is sanitized to lowercase a..z). */
    setGlobal(pattern: string, style?: number): void;
    /** Sets a per-player light style via SVC_LIGHTSTYLE; playerId 0 = global. */
    setPlayer(playerId: number, pattern: string, style?: number): void;
    /** Resets light style 0 to "m" (normal lighting). */
    reset(): void;
  };

  export const lasers: {
    /** Spawns a swept laser beam; returns the positive laser id (0 = full). */
    spawn(spec: LaserBeamSpec): number;
    remove(id: number): boolean;
    clear(): void;
    count(): number;
    list(): LaserBeamInfo[];
  };

  /** 60 Hz native boss movement motor (context steering + swept hull moves). */
  export const bossMotor: {
    register(entId: number, config: BossMotorConfig): boolean;
    unregister(entId: number): void;
    clear(): void;
    setCommand(entId: number, cmd: BossMotorCommand): boolean;
    getState(entId: number): BossMotorState | null;
    pushNearby(entId: number, radius?: number, speed?: number): void;
  };

  export type BotChatMode = "auto" | "manual" | "off" | "invalid";

  export interface BotKickOptions {
    silent?: boolean;
    reduceQuota?: boolean;
  }

  export interface BotState {
    available: boolean;
    alive: boolean;
    origin: Vec3;
    node: number;
    goal: number;
    task: number;
    taskData: number;
    difficulty: number;
    personality: number;
    enemy: number;
    weapon: number;
    clip: number;
    pathLength: number;
    stuck: boolean;
    camping: boolean;
    moving: boolean;
    enemyReachable: boolean;
    stuckTime: number;
  }

  export interface BotBrainProfile {
    /** Retreat utility. Range [0.1, 4], default 1. */
    retreatBias?: number;
    /** Choke defense utility. Range [0.1, 4], default 1. */
    defendBias?: number;
    /** Trigger utility. Range [0.1, 4], default 1. */
    triggerBias?: number;
    /** Barrier utility. Range [0.1, 4], default 1. */
    barrierBias?: number;
    /** Vehicle utility. Range [0.1, 4], default 1. */
    vehicleBias?: number;
    /** Current action multiplier. Range [0.1, 4], default 1.15. */
    commitBonus?: number;
    /** Chase congestion weight. Range [0.1, 4], default 1. */
    congestionWeight?: number;
    /** Retreat safety margin in seconds. Range [0, 4], default 0.6. */
    bailoutMarginSec?: number;
    /** Action cooldown recovery exponent. Range [1, 12], default 5. */
    cooldownExponent?: number;
    /** Interaction radius in map units. Range [400, 4000], default 2000. */
    triggerRadius?: number;
    /** Agent collision lookahead in seconds. Range [0.4, 3.5], default 1.5. */
    steerDangerHorizon?: number;
    /** Laser lookahead in seconds. Range [0.5, 3.5], default 1.5. */
    laserHorizonSec?: number;
    /** Stuck penalty removed per second. Range [5, 200], default 40. */
    stuckDecayPerSec?: number;
    /** Retreat aim suppression strength (0 disables). Range [0, 1], default 0. */
    combatSprintSuppress?: number;
  }

  export interface BotTraceStatus {
    active: boolean;
    written: number;
    dropped: number;
    path: string;
  }

  export interface BotBrainStatus {
    ghostLoaded: boolean;
    ghostNodes: number;
    ghostLinks: number;
    recording: boolean;
    recordedSamples: number;
    enabled: boolean;
    active: boolean;
    navLoaded: boolean;
    polyCount: number;
    offMeshCount: number;
    objectCount: number;
    zoneCount: number;
    vehicleCount: number;
    controlledBots: number;
    /** Bit (id - 1) is set while the native brain controls this bot. */
    controlledMask?: number;
    lastTickUs: number;
  }

  /** Bot brain with selectable GoldSrc fakeclient or YaPB backend. */
  export const bots: {
    backend(): "yapb" | "native" | "unavailable";
    setBackend(backend: "yapb" | "native"): boolean;
    setNativeConfig(difficulty: number, personality: number, thinkFps: number, namePrefix: string): void;
    available(): boolean;
    version(): string;
    list(): number[];
    count(): number;
    isBot(playerId: number): boolean;
    add(queue?: boolean): boolean;
    kick(playerId: number, reasonOrOptions?: string | BotKickOptions): boolean;
    quota(): number;
    setQuota(count: number): boolean | void;
    setGoal(playerId: number, origin: Vec3): boolean | void;
    setGoalNode(playerId: number, node: number): boolean;
    setMovement(playerId: number, enabled: boolean): boolean;
    setLookAt(playerId: number, origin: Vec3 | null): boolean;
    /** Native navigation and motor state for the current map. */
    brainStatus(): BotBrainStatus;
    /** Overrides native combat and door handling for this map. Pass null to reset both. */
    setTestOverrides(spec: { disableCombat?: boolean; bypassDoors?: boolean } | null): boolean;
    /** Starts a .rezetrace on the loaded map. The optional uint32 seed defaults to zero. */
    startTrace(seed?: number): boolean;
    /** Drains pending records and returns final record counts. */
    stopTrace(): { stopped: boolean; path: string; written: number; dropped: number };
    traceStatus(): BotTraceStatus;
    /** Zero or omitted selects the first living human on a map with loaded navigation. */
    startRecording(playerId?: number): boolean;
    /** Saves by default. A stopped recording can be unsaved if empty or if writing failed. */
    stopRecording(save?: boolean): { stopped: boolean; saved: boolean; path: string; samples: number };
    /** Each value must be finite and within its BotBrainProfile field range. Invalid profiles leave settings unchanged. Omitted fields reset to defaults. Persists across maps. */
    setBrainProfile(profile: BotBrainProfile): boolean;
    setBrainEnabled(enabled: boolean): boolean;
    setBrainHold(hold: boolean): boolean;
    setCombatOverride(playerId: number, spec: { aimPos: Vec3; moveGoal?: Vec3; fire?: boolean; ttlSec?: number } | null): boolean;
    getPathNode(playerId: number, offset: number): number;
    setDifficulty(playerId: number, difficulty: number): boolean;
    setPersonality(playerId: number, personality: number): boolean;
    getState(playerId: number): BotState | null;
    hasGraph(): boolean;
    nodeCount(): number;
    findNearestNode(origin: Vec3, maxDistance?: number): number;
    getNodeOrigin(node: number): Vec3 | null;
    getNodeFlags(node: number): number;
    isNodeReachable(srcNode: number, destNode: number): boolean;
    getNodeDistance(srcNode: number, destNode: number): number;
    setChatMode(playerId: number, mode: Exclude<BotChatMode, "invalid">): boolean;
    getChatMode(playerId: number): BotChatMode;
    sendChat(playerId: number, message: string, teamOnly?: boolean, force?: boolean): boolean;
  };

  // Timers, Persistent Hot-Reload State, KV Storage & Profiler
  // ==========================================================================

  export function setTimeout(fn: () => void, delayMs: number): number;
  export function setInterval(fn: () => void, intervalMs: number): number;
  export function clearTimer(timerId: number): void;

  /** In-memory JSON state store preserved across `reze_scripts_reload`. */
  export const state: {
    get<T = unknown>(key: string): T | undefined;
    set<T = unknown>(key: string, value: T): void;
    del(key: string): boolean;
    has(key: string): boolean;
    clear(): void;
  };

  /** Disk-backed JSON key-value store (under `hlds/cstrike/addons/reze/data/`). */
  export const storage: {
    load<T = unknown>(namespace: string, key: string): T | null;
    save<T = unknown>(namespace: string, key: string, value: T): boolean;
    remove(namespace: string, key: string): boolean;
    /** Alias of `load`. */
    get<T = unknown>(namespace: string, key: string): T | null;
    /** Alias of `save`. */
    set<T = unknown>(namespace: string, key: string, value: T): boolean;
    /** Alias of `remove`. */
    del(namespace: string, key: string): boolean;
  };

  export const perf: {
    nowMs(): number;
    begin(label: string): number;
    end(token: number): number;
    snapshot(): Record<string, { calls: number; avgMs: number; totalMs: number; p95Ms: number; p99Ms: number; maxMs: number }>;
    /** Clears all native profiler state (frame window, per-event stats, `begin/end` probe samples). */
    reset(): void;
    /** Full native perf report (`tag`/`windowSec`/`frames`/`memory`/`vm`/`events`/`probes`) parsed from JSON. */
    report(): Record<string, unknown>;
    /** Same VM diagnostics snapshot as `server.vmStats()`. */
    vmStats(): VmStats;
  };

  export const vec: {
    add(a: Vec3, b: Vec3): Vec3;
    sub(a: Vec3, b: Vec3): Vec3;
    scale(a: Vec3, s: number): Vec3;
    dot(a: Vec3, b: Vec3): number;
    length(a: Vec3): number;
    length2D(a: Vec3): number;
    distance(a: Vec3, b: Vec3): number;
    normalize(a: Vec3): Vec3;
  };

  export interface EzItemRecord {
    id: number;
    name: string;
    cost: number;
    limit: number;
    level: number;
    globalLimit: number;
    vipFlags: number;
  }

  export interface EzHumanClassRecord {
    id: number;
    name: string;
    desc: string;
    model: string;
    health: number;
    armor: number;
    speedFactor: boolean;
    speed: number;
    gravity: number;
    level: number;
  }

  export interface EzZombieClassRecord {
    id: number;
    name: string;
    desc: string;
    model: string;
    melee: string;
    health: number;
    speed: number;
    gravity: number;
    knockback: number;
    level: number;
  }

  export interface EzGamemodesSnapshot {
    list: string[];
    defaultId: number;
    currentId: number;
    nextId: number;
  }

  export interface EzAmbienceTrack {
    id: number;
    modeName: string;
    soundPath: string;
    lengthSec: number;
  }

  export interface EzXVarsPatch {
    roundNum?: number;
    roundTime?: number;
    fixSpawn?: number;
    gameStarted?: number;
    gameChosen?: number;
    respawnAsZombie?: number;
    updateAvailable?: number;
    blockInfectEff?: number;
    sky3dEnt?: number;
    freezeZombie?: number;
    weaponsDisabled?: number;
    itemsDisabled?: number;
  }

  /** Escapers-Zone Zombie Escape AMX Mod X compatibility bridge. */
  export const ezCompat: {
    isAttached(): boolean;
    setActionHandler(fn: ((kind: string, op: string, p1: number, p2: number, p3: number, f1: number, s1: string) => number | string) | null): void;
    setRegistryHandler(fn: ((kind: string, id: number) => void) | null): void;
    getItems(): EzItemRecord[];
    getHumanClasses(): EzHumanClassRecord[];
    getZombieClasses(): EzZombieClassRecord[];
    getGamemodes(): EzGamemodesSnapshot;
    setGamemodeState(currentId: number, nextId: number): void;
    getAmbience(): EzAmbienceTrack[];
    syncXVars(patch: EzXVarsPatch): void;
    setWeaponModel(playerId: number, weaponId: number, isWorldModel: boolean, model: string): boolean;
    removeWeaponModel(playerId: number, weaponId: number, isWorldModel: boolean): boolean;
    consumeMenuText(kind?: number): string;
    fireForward(name: string, ...args: unknown[]): number | { result: number; velocity?: Vec3; sound?: string; menuText?: string };
  };
}

/** Global `console` installed on globalThis by the native host (log/info/warn/error). */
interface Console {
  log(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  info(...args: unknown[]): void;
  debug(...args: unknown[]): void;
}
declare var console: Console;
