/**
 * ReZE Native — Curated Modder SDK (`import { ... } from "reze/sdk"`)
 *
 * Provides a single stable, typed import surface for custom plugins so server
 * owners and AI assistants never have to depend on internal relative paths.
 */

import * as reze from "reze";
import * as cfgMod from "../core/config.js";
import * as i18nMod from "../core/i18n.js";
import { getSchemaRuleBuilders } from "../core/config_validation.js";
import {
  getHelpEntries,
  listCommands,
  registerCommand,
  unregisterCommand,
} from "../core/commands.js";
import {
  declareAssets,
  getPendingAssets,
  getPrecacheStats,
  precacheGeneric,
  precacheModel,
  precacheSound,
} from "../core/assets.js";
import { definePlugin, getPlugin, listPlugins } from "../core/plugins.js";
import * as coreMod from "../core/engine.js";
import * as utilsMod from "../core/utils.js";
import * as classesMod from "../modules/classes.js";
import * as combatMod from "../modules/combat.js";
import * as shopMod from "../modules/shop.js";
import * as economyMod from "../modules/economy.js";
import * as profilesMod from "../modules/profiles.js";
import * as hudMod from "../modules/hud.js";
import * as directorMod from "../modules/director.js";
import * as adminMod from "../modules/admin.js";
import * as bossesMod from "../addons/bosses.js";
import * as materiaMod from "../addons/materia.js";
import * as customWeaponsMod from "../addons/custom_weapons.js";
import * as stripperMod from "../addons/stripper.js";
import * as retentionMod from "../addons/retention.js";
import * as discordBridgeMod from "../addons/discord_bridge.js";
import * as nextclientMod from "../addons/nextclient.js";

export const SDK_VERSION = "1.0.0";

export { reze, definePlugin, listPlugins, getPlugin };

export const commands = Object.freeze({
  register: registerCommand,
  unregister: unregisterCommand,
  list: listCommands,
  getHelpEntries,
});

export const assets = Object.freeze({
  declare: declareAssets,
  precacheModel,
  precacheSound,
  precacheGeneric,
  stats: getPrecacheStats,
  getPendingAssets,
});

export const config = Object.freeze({
  get: cfgMod.get,
  getInt: cfgMod.getInt,
  getFloat: cfgMod.getFloat,
  getBool: cfgMod.getBool,
  getString: cfgMod.getString,
  has: cfgMod.has,
  getDomain: cfgMod.getDomain,
  getRevision: cfgMod.getRevision,
  onReload: cfgMod.onReload,
  registerSchema: cfgMod.registerSchema,
  unregisterSchema: cfgMod.unregisterSchema,
  rules: getSchemaRuleBuilders(),
});

export const i18n = Object.freeze({
  t: i18nMod.t,
  broadcastChat: i18nMod.broadcastChat,
  getPlayerLang: i18nMod.getPlayerLang,
  setPlayerLang: i18nMod.setPlayerLang,
  getDefaultLang: i18nMod.getDefaultLang,
  getEnabledLangs: i18nMod.getEnabledLangs,
  getLangDisplayName: i18nMod.getLangDisplayName,
  isPlayerOverrideAllowed: i18nMod.isPlayerOverrideAllowed,
  openLangMenu: i18nMod.openLangMenu,
  reload: i18nMod.reloadI18n,
});

export const core = Object.freeze({
  State: coreMod.State,
  Team: coreMod.Team,
  Role: coreMod.Role,
  InfectReason: coreMod.InfectReason,
  HumanReason: coreMod.HumanReason,
  WinReason: coreMod.WinReason,
  on: coreMod.on,
  emit: coreMod.emit,
  getState: coreMod.getState,
  getStateTimeLeft: coreMod.getStateTimeLeft,
  getRoundNumber: coreMod.getRoundNumber,
  getRoundElapsed: coreMod.getRoundElapsed,
  getTeam: coreMod.getTeam,
  getRole: coreMod.getRole,
  setRole: coreMod.setRole,
  isZombie: coreMod.isZombie,
  isHuman: coreMod.isHuman,
  isFirstZombie: coreMod.isFirstZombie,
  isBoss: coreMod.isBoss,
  isHero: coreMod.isHero,
  isCountdownHold: coreMod.isCountdownHold,
  isFirstZombieFrozen: coreMod.isFirstZombieFrozen,
  isPendingRespawn: coreMod.isPendingRespawn,
  getCounts: coreMod.getCounts,
  infect: coreMod.infect,
  humanize: coreMod.humanize,
  respawn: coreMod.respawn,
  setSpectator: coreMod.setSpectator,
  registerMode: coreMod.registerMode,
  getModes: coreMod.getModes,
  findMode: coreMod.findMode,
  getModeCount: coreMod.getModeCount,
  getModeKey: coreMod.getModeKey,
  getModeName: coreMod.getModeName,
  isModeShopAllowed: coreMod.isModeShopAllowed,
  getCurrentMode: coreMod.getCurrentMode,
  getNextMode: coreMod.getNextMode,
  setNextMode: coreMod.setNextMode,
  endRound: coreMod.endRound,
});

export const classes = Object.freeze({
  Stat: classesMod.Stat,
  ModOp: classesMod.ModOp,
  addModifier: classesMod.addModifier,
  removeModifier: classesMod.removeModifier,
  clearModifiers: classesMod.clearModifiers,
  hasModifier: classesMod.hasModifier,
  getStat: classesMod.getStat,
  recomputeStats: classesMod.recomputeStats,
  registerClass: classesMod.registerClass,
  findClass: classesMod.findClass,
  getClasses: classesMod.getClasses,
  getPlayerClass: classesMod.getPlayerClass,
  getNextClass: classesMod.getNextClass,
  setNextClass: classesMod.setNextClass,
  setPlayerClass: classesMod.setPlayerClass,
  applyClass: classesMod.applyClass,
  canPlayerUseClass: classesMod.canPlayerUseClass,
  openClassMenu: classesMod.openClassMenu,
});

export const combat = Object.freeze({
  applyKnockback: combatMod.applyKnockback,
  registerGrenade: combatMod.registerGrenade,
  findGrenade: combatMod.findGrenade,
  giveGrenade: combatMod.giveGrenade,
  getPlayerGrenade: combatMod.getPlayerGrenade,
  setPlayerGrenade: combatMod.setPlayerGrenade,
  getWeaponKb: combatMod.getWeaponKb,
  setWeaponKb: combatMod.setWeaponKb,
  hasGrace: combatMod.hasGrace,
  setGrace: combatMod.setGrace,
  getRoundDamage: combatMod.getRoundDamage,
  getDamageTo: combatMod.getDamageTo,
  getTopDamager: combatMod.getTopDamager,
  getAssister: combatMod.getAssister,
});

export const shop = Object.freeze({
  registerItem: shopMod.registerItem,
  registerSkill: shopMod.registerSkill,
  buyItem: shopMod.buyItem,
  findItem: shopMod.findItem,
  getItems: shopMod.getItems,
  getSkills: shopMod.getSkills,
  getItemCount: shopMod.getItemCount,
  getItemKey: shopMod.getItemKey,
  getItemName: shopMod.getItemName,
  getItemCost: shopMod.getItemCost,
  setItemCost: shopMod.setItemCost,
  setItemEnabled: shopMod.setItemEnabled,
  isItemEnabled: shopMod.isItemEnabled,
  updateItemMeta: shopMod.updateItemMeta,
  getCooldownLeft: shopMod.getCooldownLeft,
  getPlayerPurchases: shopMod.getPlayerPurchases,
  registerMainMenuItem: shopMod.registerMainMenuItem,
  registerMoreMenuItem: shopMod.registerMoreMenuItem,
  registerMainMenuAction: shopMod.registerMainMenuAction,
  openMenu: shopMod.openMenu,
  openMainMenu: shopMod.openMainMenu,
  openShopMenu: shopMod.openShopMenu,
  openSkillsMenu: shopMod.openSkillsMenu,
});

export const economy = Object.freeze({
  getCurrencyName: economyMod.getCurrencyName,
  getCredits: economyMod.getCredits,
  setCredits: economyMod.setCredits,
  addCredits: economyMod.addCredits,
  takeCredits: economyMod.takeCredits,
  canAfford: economyMod.canAfford,
  getXp: economyMod.getXp,
  setXp: economyMod.setXp,
  addXp: economyMod.addXp,
  getLevel: economyMod.getLevel,
  setLevel: economyMod.setLevel,
  getNextLevelXp: economyMod.getNextLevelXp,
  isLoaded: economyMod.isLoaded,
});

export const profiles = Object.freeze({
  registerExtension: profilesMod.registerExtension,
  getExtension: profilesMod.getExtension,
  setExtension: profilesMod.setExtension,
  updateExtension: profilesMod.updateExtension,
  getProfile: profilesMod.getProfile,
  getProfileForPlayerId: profilesMod.getProfileForPlayerId,
  getLoadedProfile: profilesMod.getLoadedProfile,
  getProfileById: profilesMod.getProfileById,
  getLeaderboard: profilesMod.getLeaderboard,
  markDirty: profilesMod.markDirty,
  saveProfileNow: profilesMod.saveProfileNow,
  isProfileLocked: profilesMod.isProfileLocked,
});

export const hud = Object.freeze({
  BannerPriority: hudMod.BannerPriority,
  HudPreset: hudMod.HudPreset,
  showBanner: hudMod.showBanner,
  showToast: hudMod.showToast,
  setPersonalBarTime: hudMod.setPersonalBarTime,
  clearPersonalBarTime: hudMod.clearPersonalBarTime,
  setPlayerClassOverride: hudMod.setPlayerClassOverride,
  clearPlayerClassOverride: hudMod.clearPlayerClassOverride,
  registerBossSummaryProvider: hudMod.registerBossSummaryProvider,
  registerEscalationSummaryProvider: hudMod.registerEscalationSummaryProvider,
  registerStatusEffectProvider: hudMod.registerStatusEffectProvider,
  registerStatusSegmentProvider: hudMod.registerStatusSegmentProvider,
  getHudPreset: hudMod.getHudPreset,
  setHudPreset: hudMod.setHudPreset,
  getPlayerHudPrefs: hudMod.getPlayerHudPrefs,
  isHudEnabled: hudMod.isHudEnabled,
  openHudMenu: hudMod.openHudMenu,
});

export const director = Object.freeze({
  getDefendState: directorMod.getDefendState,
  startDefend: directorMod.startDefend,
  stopDefend: directorMod.stopDefend,
  getStage: directorMod.getStage,
  getStageName: directorMod.getStageName,
  setStage: directorMod.setStage,
  getStageFlow: directorMod.getStageFlow,
  getLeader: directorMod.getLeader,
  setLeader: directorMod.setLeader,
  announceTrigger: directorMod.announceTrigger,
  getBossState: directorMod.getBossState,
  setBoss: directorMod.setBoss,
  registerBoss: directorMod.registerBoss,
  clearBoss: directorMod.clearBoss,
  createEscapeZone: directorMod.createEscapeZone,
  triggerEscapeWin: directorMod.triggerEscapeWin,
  getSemiclipMode: directorMod.getSemiclipMode,
  setSemiclipMode: directorMod.setSemiclipMode,
  tryUnstuck: directorMod.tryUnstuck,
  unstuckPlayer: directorMod.unstuckPlayer,
});

export const admin = Object.freeze({
  isAdmin: adminMod.isAdmin,
  hasAllFlags: adminMod.hasAllFlags,
  openAdminMenu: adminMod.openAdminMenu,
  registerAdminMenuItem: adminMod.registerAdminMenuItem,
});

export const bosses = Object.freeze({
  PRESETS: bossesMod.PRESETS,
  PRESET_KEYS: bossesMod.PRESET_KEYS,
  registerBossPreset: bossesMod.registerBossPreset,
  registerBossAbility: bossesMod.registerBossAbility,
  getAbilityKeys: bossesMod.getAbilityKeys,
  spawnBoss: bossesMod.spawnBoss,
  spawnBossAtPlayer: bossesMod.spawnBossAtPlayer,
  damageBoss: bossesMod.damageBoss,
  killBoss: bossesMod.killBoss,
  despawnAllBosses: bossesMod.despawnAllBosses,
  triggerBossAbility: bossesMod.triggerBossAbility,
  getBoss: bossesMod.getBoss,
  getActiveBosses: bossesMod.getActiveBosses,
  isAnyBossActive: bossesMod.isAnyBossActive,
  getBossAbilityState: bossesMod.getBossAbilityState,
  getBossAiState: bossesMod.getBossAiState,
});

export const materia = Object.freeze({
  MATERIA_TYPES: materiaMod.MATERIA_TYPES,
  MATERIA_PRESETS: materiaMod.MATERIA_PRESETS,
  registerMateriaType: materiaMod.registerMateriaType,
  getMateriaTypes: materiaMod.getMateriaTypes,
  getMateriaPreset: materiaMod.getMateriaPreset,
  getPlayerMateria: materiaMod.getPlayerMateria,
  giveMateriaToPlayer: materiaMod.giveMateriaToPlayer,
  castPlayerMateria: materiaMod.castPlayerMateria,
  dropPlayerMateria: materiaMod.dropPlayerMateria,
  spawnMateriaAt: materiaMod.spawnMateriaAt,
  getActiveMateriaInstances: materiaMod.getActiveMateriaInstances,
});

export const customWeapons = Object.freeze({
  registerWeapon: customWeaponsMod.registerWeapon,
  getWeapons: customWeaponsMod.getCustomWeapons,
  findWeapon: customWeaponsMod.findCustomWeapon,
  giveWeapon: customWeaponsMod.giveCustomWeapon,
  getPlayerWeapon: customWeaponsMod.getPlayerCustomWeapon,
  getPlayerWeapons: customWeaponsMod.getPlayerCustomWeapons,
  clearPlayerWeapons: customWeaponsMod.clearPlayerWeapons,
  registerAltFire: customWeaponsMod.registerAltFire,
  getAltFireKeys: customWeaponsMod.getAltFireKeys,
  getAltFireCooldownLeft: customWeaponsMod.getAltFireCooldownLeft,
  registerSkin: customWeaponsMod.registerSkin,
  getSkins: customWeaponsMod.getSkins,
  findSkin: customWeaponsMod.findSkin,
  canUseSkin: customWeaponsMod.canUseSkin,
  equipSkin: customWeaponsMod.equipSkin,
  unequipSkin: customWeaponsMod.unequipSkin,
  getEquippedSkin: customWeaponsMod.getEquippedSkin,
  openSkinsMenu: customWeaponsMod.openSkinsMenu,
});

export const stripper = Object.freeze({
  getStats: stripperMod.getStripperStats,
  inspectEntities: stripperMod.inspectEntities,
  buildFilterSnippet: stripperMod.buildFilterSnippet,
  buildModifySnippet: stripperMod.buildModifySnippet,
});

export const retention = Object.freeze({
  getActiveQuests: retentionMod.getActiveQuests,
  getPlayerQuestProgress: retentionMod.getPlayerQuestProgress,
  getHappyHourState: retentionMod.getHappyHourState,
  evaluateHappyHourAt: retentionMod.evaluateHappyHourAt,
});

export const discord = Object.freeze({
  sendEvent: discordBridgeMod.sendDiscordEvent,
  getBridgeStatus: discordBridgeMod.getDiscordBridgeStatus,
  getRecentGriefHistory: discordBridgeMod.getRecentGriefHistory,
  submitPlayerReport: discordBridgeMod.submitPlayerReport,
  createLinkCode: discordBridgeMod.createDiscordLinkCode,
  confirmLink: discordBridgeMod.confirmDiscordLink,
  unlinkAccount: discordBridgeMod.unlinkDiscordAccount,
  getLinkInfo: discordBridgeMod.getDiscordLinkInfo,
});

export const nextclient = Object.freeze({
  isNextClient: nextclientMod.isNextClient,
  getClientInfo: nextclientMod.getClientInfo,
  setSandboxCvars: nextclientMod.setSandboxCvars,
  sendHudSprite: nextclientMod.sendHudSprite,
  clearHudSprite: nextclientMod.clearHudSprite,
  getStats: nextclientMod.getNextClientStats,
  banHwid: nextclientMod.banHwid,
  unbanHwid: nextclientMod.unbanHwid,
  isHwidBanned: nextclientMod.isHwidBanned,
  listHwidBans: nextclientMod.listHwidBans,
});

export const utils = Object.freeze({
  clamp: utilsMod.clamp,
  numOrUndef: utilsMod.numOrUndef,
  toVec3: utilsMod.toVec3,
  stripQuotes: utilsMod.stripQuotes,
  tokenizeArgs: utilsMod.tokenizeArgs,
  isValidPlayerId: utilsMod.isValidPlayerId,
  isValidAuthId: utilsMod.isValidAuthId,
  flagsBitsToString: utilsMod.flagsBitsToString,
  makeCancellable: utilsMod.makeCancellable,
  centroidOf: utilsMod.centroidOf,
  fmtVec3: utilsMod.fmtVec3,
  getEyePos: utilsMod.getEyePos,
  getAimPoint: utilsMod.getAimPoint,
  probeFloor: utilsMod.probeFloor,
  outPrint: utilsMod.outPrint,
});
