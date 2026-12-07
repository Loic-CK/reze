/**
 * ReZE Native — Curated Modder SDK TypeScript Definitions (`import { ... } from "reze/sdk"`)
 *
 * Covers the high-level gameplay APIs, plugin lifecycle context, command
 * registry, asset precaching, and extension seams.
 */

declare module "reze/sdk" {
  import * as reze from "reze";

  export const SDK_VERSION: string;
  export { reze };

  export type Unsubscribe = () => void;

  // ==========================================================================
  // Custom Plugin Lifecycle & Scoped Context
  // ==========================================================================

  export interface PluginConfigView {
    get<T = unknown>(path?: string, fallback?: T): T;
    getInt(path?: string, fallback?: number): number;
    getFloat(path?: string, fallback?: number): number;
    getBool(path?: string, fallback?: boolean): boolean;
    getString(path?: string, fallback?: string): string;
    all<T = Record<string, unknown>>(fallback?: T): T;
    onReload(fn: (revision: number, config: PluginConfigView) => void): Unsubscribe;
  }

  export interface PluginPlayerState<T> {
    get(playerId: number): T;
    set(playerId: number, value: T): T;
    patch(playerId: number, partial: Partial<T>): T;
    reset(playerId: number): boolean;
    clearAll(): void;
    entries(): Array<[number, T]>;
  }

  export interface PluginContext {
    readonly id: string;
    readonly reze: typeof reze;
    readonly log: {
      info(msg: string): void;
      warn(msg: string): void;
      error(msg: string): void;
    };
    on<K extends keyof reze.EventMap>(event: K, handler: reze.EventMap[K]): Unsubscribe;
    onCore<K extends keyof CoreEventMap>(event: K, handler: (payload: CoreEventMap[K]) => void): Unsubscribe;
    setTimeout(fn: () => void, delayMs: number): number;
    setInterval(fn: () => void, intervalMs: number): number;
    clearTimer(timerId: number): void;
    registerCommand(spec: CommandSpec): Unsubscribe;
    readonly config: PluginConfigView;
    readonly state: {
      get<T = unknown>(key: string): T | undefined;
      set<T = unknown>(key: string, value: T): void;
      del(key: string): boolean;
      has(key: string): boolean;
    };
    readonly storage: {
      load<T = unknown>(key: string): T | null;
      save<T = unknown>(key: string, value: T): boolean;
      remove(key: string): boolean;
    };
    playerState<T = Record<string, unknown>>(defaultFactory?: ((playerId: number) => T) | T): PluginPlayerState<T>;
    registerCleanup(fn: () => void): Unsubscribe;
  }

  export interface PluginDefinition {
    id: string;
    name?: string;
    version?: string;
    description?: string;
    dependencies?: string[];
    configSchema?: Record<string, unknown>;
    setup(ctx: PluginContext): void | Promise<void>;
    cleanup?(ctx: PluginContext): void;
    snapshot?(ctx: PluginContext): void;
    restore?(ctx: PluginContext): void;
  }

  export interface PluginSummary {
    id: string;
    name: string;
    version: string;
    description: string;
    specifier: string;
    dependencies: string[];
    status: "pending" | "active" | "disabled" | "skipped" | "error" | "unloaded";
    error: string;
  }

  export function definePlugin(def: PluginDefinition): PluginDefinition & { __rezePluginDef: true };
  export function listPlugins(): PluginSummary[];
  export function getPlugin(id: string): PluginSummary | null;

  // ==========================================================================
  // Unified Commands
  // ==========================================================================

  export type CommandSource = "chat" | "console" | "server";
  export type HelpCategory = "combat" | "rpg" | "team" | "prefs" | "custom";

  export interface CommandContext {
    player: reze.Player | null;
    playerId: number;
    args: string[];
    rawArgs: string;
    source: CommandSource;
    command: string;
    event: reze.ClientCommandEvent | null;
    reply(msg: string): void;
  }

  export interface CommandSpec {
    id?: string;
    chat?: string | string[];
    console?: string | string[];
    server?: boolean | string | string[];
    description?: string;
    usage?: string;
    helpCategory?: HelpCategory;
    adminOnly?: boolean;
    adminFlags?: string;
    team?: "human" | "zombie" | "any";
    aliveOnly?: boolean;
    cooldown?: number;
    hideChat?: boolean;
    pluginId?: string;
    handler(ctx: CommandContext): unknown;
  }

  export interface CommandSummary {
    id: string;
    chat: string[];
    console: string[];
    server: string[];
    description: string;
    usage: string;
    helpCategory: HelpCategory;
    adminOnly: boolean;
    adminFlags: string;
    team: "human" | "zombie" | "any";
    aliveOnly: boolean;
    cooldown: number;
    pluginId: string;
  }

  export const commands: {
    register(spec: CommandSpec): Unsubscribe;
    unregister(id: string): boolean;
    list(filter?: { pluginId?: string; helpCategory?: HelpCategory } | null): CommandSummary[];
    getHelpEntries(category?: HelpCategory | ""): CommandSummary[];
  };

  // ==========================================================================
  // GoldSrc-Safe Asset Precaching
  // ==========================================================================

  export type AssetInput = string | { path: string; fallback?: string };

  export interface AssetManifest {
    models?: AssetInput[];
    sounds?: AssetInput[];
    generic?: AssetInput[];
  }

  export interface PrecacheResult {
    index: number;
    path: string;
    deferred: boolean;
    usedFallback?: boolean;
  }

  export interface PendingAssetEntry {
    kind: "model" | "sound" | "generic";
    path: string;
    fallback: string;
  }

  export const assets: {
    declare(manifest?: AssetManifest): {
      models: PrecacheResult[];
      sounds: PrecacheResult[];
      generic: PrecacheResult[];
      deferred: Array<PrecacheResult & { kind: "model" | "sound" | "generic" }>;
    };
    precacheModel(path: string, fallback?: string): PrecacheResult;
    precacheSound(path: string, fallback?: string): PrecacheResult;
    precacheGeneric(path: string): PrecacheResult;
    stats(): reze.PrecacheStats;
    getPendingAssets(): PendingAssetEntry[];
  };

  // ==========================================================================
  // Cascading Config & Custom Schemas
  // ==========================================================================

  export const config: {
    get<T = unknown>(dotPath: string, fallback?: T): T;
    getInt(dotPath: string, fallback?: number): number;
    getFloat(dotPath: string, fallback?: number): number;
    getBool(dotPath: string, fallback?: boolean): boolean;
    getString(dotPath: string, fallback?: string): string;
    has(dotPath: string): boolean;
    getDomain(domain: string): Record<string, unknown>;
    getRevision(): number;
    onReload(fn: (revision: number) => void): Unsubscribe;
    registerSchema(namespace: string, rule: Record<string, unknown>): Unsubscribe;
    unregisterSchema(namespace: string): boolean;
    readonly rules: {
      number(options?: Record<string, unknown>): Record<string, unknown>;
      integer(options?: Record<string, unknown>): Record<string, unknown>;
      boolean(): Record<string, unknown>;
      string(options?: Record<string, unknown>): Record<string, unknown>;
      object(properties?: Record<string, unknown>): Record<string, unknown>;
      record(value: Record<string, unknown>): Record<string, unknown>;
      array(items?: Record<string, unknown> | null, options?: Record<string, unknown>): Record<string, unknown>;
      positiveNumber(): Record<string, unknown>;
      nonNegativeNumber(): Record<string, unknown>;
      nonNegativeInteger(): Record<string, unknown>;
      probability(): Record<string, unknown>;
    };
  };

  // ==========================================================================
  // Core Engine, Classes, Combat, Shop, Economy, Profiles, HUD, Director
  // ==========================================================================

  export interface CoreEventMap {
    state_changed: { oldState: number; newState: number };
    round_start: { roundNumber: number; modeId: number; modeKey: string };
    round_end: { reason: number; message?: string };
    infect_pre: reze.CancellableEvent & { victim: number; attacker: number; reason: number; isFirst: boolean };
    infect_post: { victim: number; attacker: number; reason: number; isFirst: boolean };
    humanize_pre: reze.CancellableEvent & { playerId: number; reason: number };
    humanize_post: { playerId: number; reason: number };
    profile_loaded: { playerId: number; profileId: string };
    trigger_activated: { targetname: string; label: string; playerId: number; stage?: number };
    boss_killed: { entId: number; killerId: number; presetKey: string };
    nextclient_connected: { playerId: number; version: string; verified: boolean; platform: string };
    [eventName: string]: unknown;
  }

  export interface RoundModeSpec {
    key: string;
    name: string;
    weight?: number;
    minPlayers?: number;
    allowRespawn?: boolean;
    allowShop?: boolean;
    onStart?(): void;
  }

  export const core: {
    readonly State: { WAITING: number; WARMUP: number; COUNTDOWN: number; ACTIVE: number; ROUND_END: number };
    readonly Team: { NONE: number; HUMAN: number; ZOMBIE: number };
    readonly Role: { NONE: number; HUMAN: number; ZOMBIE: number; FIRST_ZOMBIE: number; BOSS: number; HERO: number };
    readonly InfectReason: { CLAW: number; FIRST_ZOMBIE: number; GRENADE: number; LATE_JOIN: number; AFK: number; ADMIN: number; API: number };
    readonly HumanReason: { SPAWN: number; ANTIDOTE: number; ADMIN: number; API: number };
    readonly WinReason: { NONE: number; HUMANS_ESCAPED: number; HUMANS_SURVIVED: number; HUMANS_ELIMINATED_ZM: number; ZOMBIES_INFECTED_ALL: number; DRAW: number };
    on<K extends keyof CoreEventMap>(event: K, fn: (payload: CoreEventMap[K]) => void): Unsubscribe;
    emit<K extends keyof CoreEventMap>(event: K, payload?: CoreEventMap[K]): CoreEventMap[K];
    getState(): number;
    getStateTimeLeft(): number;
    getRoundNumber(): number;
    getRoundElapsed(): number;
    getTeam(id: number): number;
    getRole(id: number): number;
    setRole(id: number, role: number): void;
    isZombie(id: number): boolean;
    isHuman(id: number): boolean;
    isFirstZombie(id: number): boolean;
    isBoss(id: number): boolean;
    isHero(id: number): boolean;
    isCountdownHold(): boolean;
    isFirstZombieFrozen(id: number): boolean;
    isPendingRespawn(id: number): boolean;
    getCounts(): { humans: number; zombies: number; aliveHumans: number; aliveZombies: number; active: number; total: number };
    infect(victimId: number, attackerId?: number, reason?: number, isFirst?: boolean): boolean;
    humanize(playerId: number, reason?: number): boolean;
    respawn(playerId: number, asZombie?: boolean): boolean;
    setSpectator(playerId: number, spec?: boolean): void;
    registerMode(spec: RoundModeSpec): number;
    getModes(): Array<RoundModeSpec & { id: number }>;
    findMode(key: string): (RoundModeSpec & { id: number }) | null;
    getModeCount(): number;
    getModeKey(id: number): string;
    getModeName(id: number): string;
    isModeRespawnAllowed(id: number): boolean;
    isModeShopAllowed(id: number): boolean;
    getCurrentMode(): (RoundModeSpec & { id: number }) | null;
    getNextMode(): (RoundModeSpec & { id: number }) | null;
    setNextMode(idOrKey: number | string): boolean;
    endRound(reason: number, delay?: number, message?: string): boolean;
  };

  export const classes: {
    readonly Stat: Record<string, number>;
    readonly ModOp: Record<string, number>;
    addModifier(playerId: number, stat: number, key: string, op: number, value: number, durationSec?: number): boolean;
    removeModifier(playerId: number, stat: number, key: string): boolean;
    clearModifiers(playerId: number): void;
    hasModifier(playerId: number, stat: number, key: string): boolean;
    getStat(playerId: number, stat: number): number;
    recomputeStats(playerId: number): void;
    registerClass(spec: Record<string, unknown>): unknown;
    findClass(key: string): Record<string, unknown> | null;
    getClasses(team?: number): Array<Record<string, unknown>>;
    getPlayerClass(playerId: number): Record<string, unknown> | null;
    getNextClass(playerId: number): Record<string, unknown> | null;
    setNextClass(playerId: number, keyOrIdx: string | number): boolean;
    setPlayerClass(playerId: number, keyOrIdx: string | number): boolean;
    applyClass(playerId: number, force?: boolean): boolean;
    canPlayerUseClass(playerId: number, cls: Record<string, unknown>): boolean;
    openClassMenu(playerId: number, team?: number): boolean;
  };

  export const combat: {
    applyKnockback(victimId: number, attackerId: number, damage: number, dir?: reze.Vec3): void;
    registerGrenade(spec: Record<string, unknown>): unknown;
    findGrenade(key: string): Record<string, unknown> | null;
    giveGrenade(playerId: number, key: string): number;
    getPlayerGrenade(playerId: number, slot: number): string;
    setPlayerGrenade(playerId: number, slot: number, key: string): void;
    getWeaponKb(weaponName: string): number;
    setWeaponKb(weaponName: string, kb: number): void;
    hasGrace(playerId: number): boolean;
    setGrace(playerId: number, durationSec: number): void;
    getRoundDamage(playerId: number): number;
    getDamageTo(attackerId: number, victimId: number): number;
    getTopDamager(victimId: number): number;
    getAssister(victimId: number, killerId: number): number;
  };

  export interface ShopItemSpec {
    key: string;
    name: string;
    desc?: string;
    cost?: number;
    team?: "human" | "zombie" | "any";
    category?: "item" | "skill";
    cooldown?: number;
    limitPerRound?: number;
    limitPerMap?: number;
    limitGlobalRound?: number;
    minLevel?: number;
    adminOnly?: boolean;
    adminFlags?: string;
    aliases?: string[];
    menuState?(playerId: number): { status?: "available" | "unavailable" | "hidden"; extraText?: string } | null;
    canBuy?(playerId: number): boolean;
    onBuy(playerId: number): boolean | void;
  }

  export interface MenuItemSpec {
    id: string;
    label: string;
    order?: number;
    visible?: boolean | ((playerId: number) => boolean);
    enabled?: boolean | ((playerId: number) => boolean);
    onSelect(playerId: number): void;
  }

  export const shop: {
    registerItem(spec: ShopItemSpec): Record<string, unknown>;
    registerSkill(spec: ShopItemSpec): Record<string, unknown>;
    buyItem(playerId: number, keyOrItem: string | Record<string, unknown>, free?: boolean): boolean;
    findItem(query: string): Record<string, unknown> | null;
    getItems(): Array<Record<string, unknown>>;
    getSkills(): Array<Record<string, unknown>>;
    getItemCount(): number;
    getItemKey(index: number): string;
    getItemName(index: number): string;
    getItemCost(index: number): number;
    setItemCost(index: number, cost: number): boolean;
    setItemEnabled(index: number, enabled: boolean): boolean;
    isItemEnabled(index: number): boolean;
    updateItemMeta(key: string, patch: Record<string, unknown>): boolean;
    getCooldownLeft(playerId: number, key: string): number;
    getPlayerPurchases(playerId: number, keyOrItem: string | Record<string, unknown>, perMap?: boolean): number;
    registerMainMenuItem(spec: MenuItemSpec): Unsubscribe;
    registerMoreMenuItem(spec: MenuItemSpec): Unsubscribe;
    registerMainMenuAction(actionKey: string, handler: (playerId: number) => void): void;
    openMenu(id: number, category?: string): boolean;
    openMainMenu(id: number): boolean;
    openShopMenu(id: number, page?: number): boolean;
    openSkillsMenu(id: number, page?: number): boolean;
  };

  export const economy: {
    getCurrencyName(): string;
    getCredits(id: number): number;
    setCredits(id: number, amount: number, reason?: string): void;
    addCredits(id: number, delta: number, reason?: string, notify?: boolean): void;
    takeCredits(id: number, amount: number, reason?: string): boolean;
    canAfford(id: number, cost: number): boolean;
    getXp(id: number): number;
    setXp(id: number, xp: number): void;
    addXp(id: number, delta: number, reason?: string): void;
    getLevel(id: number): number;
    setLevel(id: number, level: number, reason?: string): void;
    getNextLevelXp(id: number): number;
    isLoaded(id: number): boolean;
  };

  export interface ProfileExtensionOptions<T = Record<string, unknown>> {
    merge?(targetValue: T | undefined, sourceValue: T): T;
  }

  export const profiles: {
    registerExtension<T extends Record<string, unknown>>(namespace: string, defaults?: T, options?: ProfileExtensionOptions<T>): Unsubscribe;
    getExtension<T = unknown>(playerIdOrProfile: number | Record<string, unknown>, namespace: string): T | null;
    setExtension<T = unknown>(playerIdOrProfile: number | Record<string, unknown>, namespace: string, value: T): boolean;
    updateExtension<T = Record<string, unknown>>(
      playerIdOrProfile: number | Record<string, unknown>,
      namespace: string,
      updaterOrPatch: Partial<T> | ((current: T) => T)
    ): T | null;
    getProfile(playerId: number): Record<string, unknown> | null;
    getProfileForPlayerId(playerId: number): Record<string, unknown> | null;
    getLoadedProfile(playerId: number): Record<string, unknown> | null;
    getProfileById(profileId: string): Record<string, unknown> | null;
    getLeaderboard(metric?: string, limit?: number): Array<Record<string, unknown>>;
    markDirty(profileId: string): void;
    saveProfileNow(profile: Record<string, unknown>): boolean;
    isProfileLocked(profile: Record<string, unknown>): boolean;
  };

  export const hud: {
    readonly BannerPriority: Record<string, number>;
    readonly HudPreset: Record<string, number>;
    showBanner(target: number, text: string, opts?: Record<string, unknown>): number;
    showToast(target: number, text: string, durationSec?: number): void;
    setPersonalBarTime(target: number, durationSec: number, label?: string): void;
    clearPersonalBarTime(target: number): void;
    setPlayerClassOverride(playerId: number, override: { name: string; rgb?: number[] } | null): void;
    clearPlayerClassOverride(playerId: number): void;
    registerBossSummaryProvider(fn: () => Record<string, unknown> | null): void;
    registerEscalationSummaryProvider(fn: () => Record<string, unknown> | null): void;
    registerStatusEffectProvider(fn: (playerId: number) => Record<string, unknown> | null): void;
    registerStatusSegmentProvider(fn: (playerId: number) => string | null): Unsubscribe;
    getHudPreset(playerId: number): number;
    setHudPreset(playerId: number, preset: number): void;
    getPlayerHudPrefs(playerId: number): Record<string, unknown>;
    isHudEnabled(): boolean;
    openHudMenu(playerId: number): boolean;
  };

  export const director: {
    getDefendState(): Record<string, unknown>;
    startDefend(seconds: number, label?: string): void;
    stopDefend(): void;
    getStage(): number;
    getStageName(): string;
    setStage(stage: number, name?: string): void;
    getStageFlow(): { total: number; stages: Array<Record<string, unknown>> };
    getLeader(): number;
    setLeader(playerId: number): boolean;
    announceTrigger(label: string, playerId?: number): void;
    getBossState(): Record<string, unknown>;
    setBoss(entId: number, name: string, maxHp: number): void;
    registerBoss(spec: Record<string, unknown>): void;
    clearBoss(): void;
    createEscapeZone(spec: Record<string, unknown>): void;
    triggerEscapeWin(playerId?: number): boolean;
    getSemiclipMode(): reze.SemiclipMode;
    setSemiclipMode(mode: reze.SemiclipMode): void;
    tryUnstuck(playerId: number): boolean;
    unstuckPlayer(playerId: number): boolean;
  };

  export interface AdminMenuItemSpec extends MenuItemSpec {
    category?: "players" | "economy" | "round" | "events" | "server" | "custom";
    adminFlags?: string;
  }

  export const admin: {
    isAdmin(id: number): boolean;
    hasAllFlags(id: number, flags: string): boolean;
    openAdminMenu(id: number): boolean;
    registerAdminMenuItem(spec: AdminMenuItemSpec): Unsubscribe;
  };

  export interface BossPresetSpec {
    name: string;
    model: string;
    mins?: reze.Vec3;
    maxs?: reze.Vec3;
    hoverZ?: number;
    seq?: Record<string, number>;
    baseHp?: number;
    hpPerHuman?: number;
    moveSpeed?: number;
    meleeRange?: number;
    meleeDamage?: number;
    meleeKnockback?: number;
    color?: reze.ColorRgb;
    sounds?: { spawn?: string; attack?: string; die?: string };
    abilities?: string[];
  }

  export interface BossAbilitySpec {
    presets?: string[];
    start(boss: Record<string, unknown>, target: reze.Player | null, now: number, runtime: Record<string, unknown>): void;
    tick?(boss: Record<string, unknown>, state: Record<string, unknown>, cast: Record<string, unknown>, now: number, dt: number, runtime: Record<string, unknown>): void;
    cleanup?(bossEntId: number, state: Record<string, unknown>, runtime: Record<string, unknown>): void;
    score?(ctx: Record<string, unknown>): number;
  }

  export const bosses: {
    readonly PRESETS: Record<string, Record<string, unknown>>;
    readonly PRESET_KEYS: string[];
    registerBossPreset(key: string, presetDef: BossPresetSpec): Unsubscribe;
    registerBossAbility(key: string, def: BossAbilitySpec): Unsubscribe;
    getAbilityKeys(): string[];
    spawnBoss(optsOrZone: Record<string, unknown>): Record<string, unknown> | null;
    spawnBossAtPlayer(playerId: number, opts?: Record<string, unknown>): Record<string, unknown> | null;
    damageBoss(entId: number, attackerId: number, rawDamage: number): number;
    killBoss(boss: Record<string, unknown>, killerId: number): void;
    despawnAllBosses(): void;
    triggerBossAbility(bossOrEntId: Record<string, unknown> | number, abilityKey: string, target?: reze.Player | null): boolean;
    getBoss(entId: number): Record<string, unknown> | null;
    getActiveBosses(): Array<Record<string, unknown>>;
    isAnyBossActive(): boolean;
    getBossAbilityState(entId: number): Record<string, unknown> | null;
    getBossAiState(entId: number): Record<string, unknown> | null;
  };

  export interface MateriaTypeSpec {
    name: string;
    code?: string;
    color?: reze.ColorRgb;
    team?: "human" | "zombie" | "any";
    cooldown?: number;
    radius?: number;
    duration?: number;
    maxUses?: number;
    onCast(ctx: Record<string, unknown>): { ok: boolean; summary: string; affectedCount: number } | void;
    onTick?(now: number, ctx: Record<string, unknown>): void;
    onClearPlayer?(playerId: number, ctx: Record<string, unknown>): void;
    onClearAll?(ctx: Record<string, unknown>): void;
  }

  export const materia: {
    readonly MATERIA_TYPES: string[];
    readonly MATERIA_PRESETS: Record<string, Record<string, unknown>>;
    registerMateriaType(key: string, def: MateriaTypeSpec): Unsubscribe;
    getMateriaTypes(): string[];
    getMateriaPreset(type: string): Record<string, unknown> | null;
    getPlayerMateria(playerId: number): Record<string, unknown> | null;
    giveMateriaToPlayer(playerId: number, type: string, opts?: Record<string, unknown>): Record<string, unknown> | null;
    castPlayerMateria(playerId: number): boolean;
    dropPlayerMateria(playerId: number): boolean;
    spawnMateriaAt(origin: reze.Vec3, type: string, opts?: Record<string, unknown>): Record<string, unknown> | null;
    getActiveMateriaInstances(): Array<Record<string, unknown>>;
  };

  export interface CustomWeaponSpec {
    key: string;
    name: string;
    base_weapon?: string;
    baseWeapon?: string;
    damage_mult?: number;
    damageMult?: number;
    knockback_mult?: number;
    knockbackMult?: number;
    bpammo?: number;
    cost?: number;
    alt_fire?: string;
    altFire?: string;
    alt_cooldown?: number;
    altCooldown?: number;
    enabled?: boolean;
    view_model?: string;
    viewModel?: string;
    world_model?: string;
    worldModel?: string;
    view_body?: number;
    viewBody?: number;
    skin?: number;
  }

  export interface WeaponSkinSpec {
    key: string;
    name: string;
    weapon: string;
    view_model?: string;
    viewModel?: string;
    world_model?: string;
    worldModel?: string;
    view_body?: number;
    viewBody?: number;
    skin?: number;
    vip_only?: boolean;
    vipOnly?: boolean;
    min_level?: number;
    minLevel?: number;
    enabled?: boolean;
  }

  export const customWeapons: {
    registerWeapon(spec: CustomWeaponSpec): Record<string, unknown>;
    getWeapons(): Array<Record<string, unknown>>;
    findWeapon(key: string): Record<string, unknown> | null;
    giveWeapon(playerId: number, key: string, opts?: Record<string, unknown>): boolean;
    getPlayerWeapon(playerId: number, weaponId?: number): Record<string, unknown> | null;
    getPlayerWeapons(playerId: number): Array<Record<string, unknown>>;
    clearPlayerWeapons(playerId: number): void;
    registerAltFire(name: string, fn: (ctx: Record<string, unknown>) => unknown): Unsubscribe;
    getAltFireKeys(): string[];
    getAltFireCooldownLeft(playerId: number, weaponKey: string): number;
    registerSkin(spec: WeaponSkinSpec): Record<string, unknown>;
    getSkins(weaponOrId?: string | number): Array<Record<string, unknown>>;
    findSkin(key: string): Record<string, unknown> | null;
    canUseSkin(playerId: number, skinOrKey: string | Record<string, unknown>): { ok: boolean; reason?: string; requiredLevel?: number; level?: number };
    equipSkin(playerId: number, key: string): { ok: boolean; reason?: string; skin?: Record<string, unknown> };
    unequipSkin(playerId: number, weaponOrId: string | number): boolean;
    getEquippedSkin(playerId: number, weaponOrId: string | number): Record<string, unknown> | null;
    openSkinsMenu(playerId: number): boolean;
  };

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

  export interface StripperModifyRule {
    match: Record<string, string>;
    replace: Record<string, string>;
    delete: string[];
    insert: Record<string, string>;
  }

  export interface StripperModifyOverrides {
    match?: Record<string, unknown>;
    replace?: Record<string, unknown>;
    delete?: string[];
    insert?: Record<string, unknown>;
    [key: string]: unknown;
  }

  export const stripper: {
    getStats(): StripperStats;
    inspectEntities(query?: string, limit?: number): reze.BspEntityInfo[];
    buildFilterSnippet(entity: Partial<reze.BspEntityInfo> | Record<string, unknown>): { filter: Array<Record<string, string>> };
    buildModifySnippet(entity: Partial<reze.BspEntityInfo> | Record<string, unknown>, overrides?: StripperModifyOverrides): { modify: StripperModifyRule[] };
  };

  export interface DiscordEventPayload {
    title?: string; description?: string; color?: number; timestamp?: string;
    fields?: Array<{ name: string; value: string; inline?: boolean }>; footer?: string | { text: string };
  }
  export interface DiscordBridgeStatus {
    enabled: boolean; serverName: string; events: Record<string, boolean>;
    cooldownSeconds: number; maxQueueFiles: number; queuedCount: number; sentCount: number; droppedCount: number;
  }
  export const retention: {
    getActiveQuests(nowMs?: number): Record<string, unknown>;
    getPlayerQuestProgress(playerId: number, nowMs?: number): Record<string, unknown> | null;
    getHappyHourState(nowMs?: number): Record<string, unknown>;
    evaluateHappyHourAt(nowMs?: number): Record<string, unknown>;
  };
  export const discord: {
    sendEvent(eventType: string, payload?: DiscordEventPayload, options?: { bypassCooldown?: boolean; bypassEventToggle?: boolean; nowSec?: number }): { ok: boolean; reason?: string; file?: string; path?: string; queuedCount?: number; eventType?: string; retryAfter?: number };
    getBridgeStatus(): DiscordBridgeStatus;
  };
  export interface NextClientInfo {
    playerId: number; name: string; active: boolean; version: string; verified: boolean; platform: string;
  }
  export interface NextClientHudSpriteSpec {
    channel: number; sprite: string; x?: number; y?: number; scaleX?: number; scaleY?: number;
    r?: number; g?: number; b?: number; color?: reze.ColorRgb; alpha?: number; renderMode?: number;
  }
  export interface NextClientStats {
    enabled: boolean; welcomeMessage: boolean; bonusXpMult: number; activeCount: number;
    players: Array<{ id: number; name: string; version: string; verified: boolean; platform: string }>;
    privateAssetsConfigured: number; privateAssetsRegistered: number; sandboxCvarCount: number;
    cvarSandbox: Record<string, string>; userMsgIds: Record<string, number>; native: Record<string, unknown> | null;
  }
  export const nextclient: {
    isNextClient(playerId: number): boolean;
    getClientInfo(playerId: number): NextClientInfo | null;
    setSandboxCvars(playerId: number, cvars: Record<string, string>): boolean;
    sendHudSprite(playerId: number, spec: NextClientHudSpriteSpec): boolean;
    clearHudSprite(playerId: number, channel: number): boolean;
    getStats(): NextClientStats;
  };

  export const utils: {
    clamp(v: number, lo: number, hi: number): number;
    numOrUndef(...vals: unknown[]): number | undefined;
    toVec3(v: unknown): reze.Vec3 | null;
    stripQuotes(s: string): string;
    tokenizeArgs(raw: string): string[];
    isValidPlayerId(id: number): boolean;
    isValidAuthId(authId: string): boolean;
    flagsBitsToString(bits: number): string;
    makeCancellable<T extends Record<string, unknown>>(extra?: T): T & reze.CancellableEvent;
    centroidOf(points: reze.Vec3[]): reze.Vec3 | null;
    fmtVec3(v: reze.Vec3 | null | undefined): string;
    getEyePos(p: reze.Player): reze.Vec3;
    getAimPoint(p: reze.Player, maxDist?: number, zOffset?: number): reze.Vec3 | null;
    probeFloor(origin: reze.Vec3, ignoreEntId?: number, upOffset?: number, downDist?: number, fallbackOffset?: number): number;
    outPrint(actorId: number, line: string): void;
  };
}
