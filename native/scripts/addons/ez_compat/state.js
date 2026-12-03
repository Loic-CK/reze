import * as cfg from "../../core/config.js";
import { MAX_SLOTS } from "../../core/constants.js";

// Escapers-Zone API constants (ze_core_const.inc / ze_class_const.inc / ze_gamemodes_const.inc)
export const ZE_CONTINUE = 0;
export const ZE_STOP = 1;
export const ZE_BREAK = 2;

export const ZE_TEAM_UNA = 0;
export const ZE_TEAM_ZOMBIE = 1;
export const ZE_TEAM_HUMAN = 2;
export const ZE_TEAM_SPECTATOR = 3;

export const ZE_ITEM_WRONG = -1;
export const ZE_ITEM_AVAILABLE = 0;
export const ZE_ITEM_UNAVAILABLE = 1;
export const ZE_ITEM_DONT_SHOW = 2;

export const ZE_CLASS_INVALID = -1;
export const ZE_CLASS_AVAILABLE = 0;
export const ZE_CLASS_UNAVAILABLE = 1;
export const ZE_CLASS_DONT_SHOW = 2;

export const ZE_GAME_INVALID = -1;

export const ZE_AUTH_CLIENT = 0;
export const ZE_AUTH_BOT = 1;
export const ZE_AUTH_PROXY = 2;

export const ZE_MENU_SELECT = 0;
export const ZE_MENU_DISPLAY = 1;

export const VIP_A = 1 << 0;
export const VIP_B = 1 << 1;
export const VIP_C = 1 << 2;
export const VIP_D = 1 << 3;
export const VIP_Z = 1 << 4;

export const MOD_EZ_SPEED = "ez_compat_speed";
export const MOD_EZ_KB = "ez_compat_kb";
export const MOD_EZ_GRAVITY = "ez_compat_gravity";
export const MOD_EZ_NEMESIS = "ez_compat_nemesis";
export const MOD_EZ_SURVIVOR = "ez_compat_survivor";

export const DEFAULT_EZ_GRAVITY = 800.0;
export const DEFAULT_EZ_KNOCKBACK = 200.0;

export const MENU_SOUND_SELECT = "buttons/lightswitch2.wav";
export const MENU_SOUND_DISPLAY = "buttons/blip1.wav";

export const DEFAULT_RANKS = Object.freeze([
  { minLevel: 1, name: "Survivor" },
  { minLevel: 5, name: "Runner" },
  { minLevel: 10, name: "Escaper" },
  { minLevel: 20, name: "Veteran" },
  { minLevel: 35, name: "Elite" },
  { minLevel: 50, name: "Legend" },
]);

export const ezState = {
  initialized: false,
  enabled: true,
  syncCoinsToCredits: true,
  syncLevelsToEconomy: true,
  exposeItemsInShop: true,
  ranks: DEFAULT_RANKS.slice(),

  // Mapping between EZ 0-based IDs and ReZE keys/IDs
  itemKeyByEzId: new Map(), // ezItemId -> shop item key
  hclassKeyByEzId: new Map(), // ezClassId -> ReZE class key
  hclassEzIdByRezeId: new Map(), // ReZE classId -> ezClassId
  zclassKeyByEzId: new Map(), // ezClassId -> ReZE class key
  zclassEzIdByRezeId: new Map(), // ReZE classId -> ezClassId
  modeKeyByEzId: new Map(), // ezGameId -> ReZE mode key
  ezModeIdByRezeKey: new Map(), // ReZE mode key -> ezGameId

  // Per-player EZ state (1..32)
  playerCoinsLocal: new Int32Array(MAX_SLOTS),
  playerXpLocal: new Int32Array(MAX_SLOTS),
  playerLevelLocal: new Int32Array(MAX_SLOTS).fill(1),
  playerMaxXpOverride: new Int32Array(MAX_SLOTS),
  playerKnockback: new Float32Array(MAX_SLOTS).fill(DEFAULT_EZ_KNOCKBACK),
  playerSpeedFactor: new Uint8Array(MAX_SLOTS),
  playerSpeedBonus: new Float32Array(MAX_SLOTS),
  playerHClassCur: new Int32Array(MAX_SLOTS).fill(ZE_CLASS_INVALID),
  playerHClassNext: new Int32Array(MAX_SLOTS).fill(ZE_CLASS_INVALID),
  playerZClassCur: new Int32Array(MAX_SLOTS).fill(ZE_CLASS_INVALID),
  playerZClassNext: new Int32Array(MAX_SLOTS).fill(ZE_CLASS_INVALID),
  playerIsNemesis: new Uint8Array(MAX_SLOTS),
  playerIsSurvivor: new Uint8Array(MAX_SLOTS),
  playerStopModRendering: new Uint8Array(MAX_SLOTS),
  playerStartingSounds: new Uint8Array(MAX_SLOTS).fill(1),
  playerAmbianceSounds: new Uint8Array(MAX_SLOTS).fill(1),
  playerVipFlags: new Int32Array(MAX_SLOTS).fill(-1),
  playerMultijump: new Uint8Array(MAX_SLOTS),
  playerParachute: new Uint8Array(MAX_SLOTS),
  playerLastName: new Array(MAX_SLOTS).fill(""),
  playerJoinTime: new Float64Array(MAX_SLOTS),

  // Tracking guards to prevent recursive forward storms
  suppressInfectForward: false,
  suppressHumanizeForward: false,
  lastHumanAnnounced: 0,
  lastZombieAnnounced: 0,
  ambienceTimerId: 0,
};

export function loadEzCompatConfig() {
  ezState.enabled = Boolean(cfg.get("ez_compat.enabled", true));
  ezState.syncCoinsToCredits = Boolean(cfg.get("ez_compat.sync_coins_to_credits", true));
  ezState.syncLevelsToEconomy = Boolean(cfg.get("ez_compat.sync_levels_to_economy", true));
  ezState.exposeItemsInShop = Boolean(cfg.get("ez_compat.expose_items_in_shop", true));

  const cfgRanks = cfg.get("ez_compat.ranks", null);
  if (Array.isArray(cfgRanks) && cfgRanks.length > 0) {
    const parsed = cfgRanks
      .filter((r) => r && typeof r === "object" && r.name)
      .map((r) => ({
        minLevel: Math.max(1, Math.floor(Number(r.min_level ?? r.minLevel ?? 1))),
        name: String(r.name),
      }))
      .sort((a, b) => a.minLevel - b.minLevel);
    if (parsed.length > 0) {
      ezState.ranks = parsed;
      return;
    }
  }
  ezState.ranks = DEFAULT_RANKS.slice();
}

export function resolveRankNameForLevel(level) {
  const lvl = Math.max(1, Math.floor(Number(level) || 1));
  let best = ezState.ranks[0] ? ezState.ranks[0].name : "Survivor";
  for (const r of ezState.ranks) {
    if (lvl >= r.minLevel) best = r.name;
  }
  return best;
}

export function resetPlayerSlot(id) {
  if (id < 1 || id >= MAX_SLOTS) return;
  ezState.playerCoinsLocal[id] = 0;
  ezState.playerXpLocal[id] = 0;
  ezState.playerLevelLocal[id] = 1;
  ezState.playerMaxXpOverride[id] = 0;
  ezState.playerKnockback[id] = DEFAULT_EZ_KNOCKBACK;
  ezState.playerSpeedFactor[id] = 0;
  ezState.playerSpeedBonus[id] = 0;
  ezState.playerHClassCur[id] = ZE_CLASS_INVALID;
  ezState.playerHClassNext[id] = ZE_CLASS_INVALID;
  ezState.playerZClassCur[id] = ZE_CLASS_INVALID;
  ezState.playerZClassNext[id] = ZE_CLASS_INVALID;
  ezState.playerIsNemesis[id] = 0;
  ezState.playerIsSurvivor[id] = 0;
  ezState.playerStopModRendering[id] = 0;
  ezState.playerStartingSounds[id] = 1;
  ezState.playerAmbianceSounds[id] = 1;
  ezState.playerVipFlags[id] = -1;
  ezState.playerMultijump[id] = 0;
  ezState.playerParachute[id] = 0;
  ezState.playerLastName[id] = "";
  ezState.playerJoinTime[id] = 0;
}
