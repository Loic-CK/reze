/**
 * RPG progression, bonuses, persistence mutations, feats, and snapshots.
 */
import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as i18n from "../../core/i18n.js";
import * as classes from "../../modules/classes.js";
import * as economy from "../../modules/economy.js";
import * as profiles from "../../modules/profiles.js";
import {
  allocKeyFor,
  getFeatDefs,
  getRpgConfig,
  getTree,
  isRpgEnabled,
  nodeCost,
  normalizeTreeKey,
  num,
} from "./config.js";

export function ensureProfileShape(profile) {
  if (!profile || typeof profile !== "object") return profile;
  if (!profile.rpg || typeof profile.rpg !== "object") {
    profile.rpg = { humanAllocated: [], zombieAllocated: [], bonusHumanSp: 0, bonusZombieSp: 0 };
  }
  if (!Array.isArray(profile.rpg.humanAllocated)) profile.rpg.humanAllocated = [];
  if (!Array.isArray(profile.rpg.zombieAllocated)) profile.rpg.zombieAllocated = [];
  const humanTree = getTree("human");
  const zombieTree = getTree("zombie");
  if (profile.rpg.humanAllocated.length === 0) profile.rpg.humanAllocated = [humanTree.hubId];
  if (profile.rpg.zombieAllocated.length === 0) profile.rpg.zombieAllocated = [zombieTree.hubId];
  profile.rpg.bonusHumanSp = num(profile.rpg.bonusHumanSp, 0);
  profile.rpg.bonusZombieSp = num(profile.rpg.bonusZombieSp, 0);
  if (!profile.economy || typeof profile.economy !== "object") {
    profile.economy = { credits: 0, xp: 0, level: 1 };
  }
  if (!profile.career || typeof profile.career !== "object") {
    profile.career = {};
  }
  if (!Array.isArray(profile.featsUnlocked)) profile.featsUnlocked = [];
  return profile;
}

export function getAvailableSp(profile, treeKey) {
  if (!profile) return 0;
  ensureProfileShape(profile);
  const key = normalizeTreeKey(treeKey);
  const tree = getTree(key);
  const allocated = profile.rpg[allocKeyFor(key)];
  let spent = 0;
  for (const nodeId of allocated) {
    const node = tree.byId.get(nodeId);
    if (!node || node.kind === "hub") continue; // starting hub costs 0!
    spent += nodeCost(node);
  }
  const level = num(profile.economy.level, 1);
  const bonusSp = key === "zombie" ? num(profile.rpg.bonusZombieSp, 0) : num(profile.rpg.bonusHumanSp, 0);
  return Math.max(0, (level - 1) * getRpgConfig().sp_per_level + bonusSp - spent);
}

function careerStatValue(profile, stat, feat = null) {
  const c = (profile && profile.career) || {};
  switch (stat) {
    case "escapes":
      return num(c.escapes, 0);
    case "map_escape": {
      const mapEscapes = c.mapEscapes || {};
      let total = 0;
      for (const k of Object.keys(mapEscapes)) {
        if (feat && feat.map && !String(k).toLowerCase().startsWith(String(feat.map).toLowerCase())) continue;
        total += num(mapEscapes[k], 0);
      }
      return total;
    }
    case "boss_kills":
      return num(c.bossKills, 0);
    case "boss_preset_kill": {
      const by = c.bossKillsByPreset || {};
      if (feat && feat.preset) return num(by[feat.preset], 0);
      let total = 0;
      for (const k of Object.keys(by)) total += num(by[k], 0);
      return total;
    }
    case "boss_damage":
      return num(c.bossDamage, 0);
    case "laser_survivals":
      return num(c.laserSurvivals, 0);
    case "materia_casts":
      return num(c.materiaCasts, 0);
    case "kills":
      return num(c.kills, 0);
    case "headshots":
      return num(c.headshots, 0);
    case "total_damage":
      return num(c.totalDamage, 0);
    case "infects":
      return num(c.infects, 0);
    case "best_round_infects":
      return num(c.bestRoundInfects, 0);
    default:
      return 0;
  }
}

export function getFeatProgress(profile, featId) {
  const feat = getFeatDefs().find((f) => f.id === featId) || null;
  if (!feat) return { unlocked: false, current: 0, target: 0, feat: null };
  const current = careerStatValue(profile, feat.stat, feat);
  const target = Math.max(1, num(feat.target, 1));
  const unlocked = (profile && Array.isArray(profile.featsUnlocked) && profile.featsUnlocked.includes(featId)) || current >= target;
  return { unlocked, current, target, feat };
}

export function isFeatSatisfied(profile, featId) {
  return getFeatProgress(profile, featId).unlocked;
}

export function canAllocateNode(profile, treeKey, nodeId) {
  if (!isRpgEnabled()) return { ok: false, reason: "disabled" };
  if (!profile) return { ok: false, reason: "no_profile" };
  ensureProfileShape(profile);
  const key = normalizeTreeKey(treeKey);
  const tree = getTree(key);
  const node = tree.byId.get(nodeId);
  if (!node) return { ok: false, reason: "unknown_node" };
  const allocated = profile.rpg[allocKeyFor(key)];
  if (allocated.includes(nodeId)) return { ok: false, reason: "already_allocated" };
  const cost = nodeCost(node);
  const sp = getAvailableSp(profile, key);
  if (sp < cost) return { ok: false, reason: "not_enough_sp" };
  const level = num(profile.economy.level, 1);
  if (level < num(node.reqLevel, 1)) return { ok: false, reason: "level_too_low" };
  if (node.reqFeat && !isFeatSatisfied(profile, node.reqFeat)) return { ok: false, reason: "feat_required" };
  // Adjacency must point at a KNOWN node that is actually allocated — a
  // stale/pruned edge ID in a saved profile must not satisfy the check.
  const hasAllocatedNeighbor = (node.edges || []).some((e) => tree.byId.has(e) && allocated.includes(e));
  if (!hasAllocatedNeighbor) return { ok: false, reason: "not_adjacent" };
  return { ok: true, reason: "" };
}

export function canRefundNode(profile, treeKey, nodeId) {
  if (!profile) return { ok: false, reason: "no_profile" };
  ensureProfileShape(profile);
  const key = normalizeTreeKey(treeKey);
  const tree = getTree(key);
  const node = tree.byId.get(nodeId);
  if (!node) return { ok: false, reason: "unknown_node" };
  const allocated = profile.rpg[allocKeyFor(key)];
  if (!allocated.includes(nodeId)) return { ok: false, reason: "not_allocated" };
  if (node.kind === "hub" || nodeId === tree.hubId) return { ok: false, reason: "hub_locked" };
  // BFS from the hub over the remaining allocated nodes: everything must stay
  // reachable. Stale/pruned node IDs from a saved profile are dropped so they
  // can never brick refunding valid nodes.
  const remaining = new Set(allocated.filter((id) => id !== nodeId && tree.byId.has(id)));
  const visited = new Set([tree.hubId]);
  const queue = [tree.hubId];
  while (queue.length > 0) {
    const cur = queue.shift();
    const curNode = tree.byId.get(cur);
    for (const e of (curNode && curNode.edges) || []) {
      if (!remaining.has(e) || visited.has(e)) continue;
      visited.add(e);
      queue.push(e);
    }
  }
  for (const id of remaining) {
    if (!visited.has(id)) return { ok: false, reason: "would_disconnect" };
  }
  return { ok: true, reason: "" };
}

export function canRespecNow(playerId) {
  const respec = getRpgConfig().respec;
  if (respec.allow_mid_round) return { ok: true, reason: "" };
  if (core.getState() !== core.State.ACTIVE) return { ok: true, reason: "" };
  const p = reze.players.byId(playerId);
  if (!p || !p.alive) return { ok: true, reason: "" };
  return { ok: false, reason: "mid_round" };
}

// Stat key aliases used by configs/reze/rpg.json mapped onto canonical keys
const STAT_ALIASES = {
  dmg_mult: "damage_dealt",
  damage_dealt: "damage_dealt",
  kb_dealt: "knockback_dealt",
  knockback_dealt: "knockback_dealt",
  max_hp: "max_health",
  max_health: "max_health",
  spawn_armor: "armor",
  armor: "armor",
  dmg_taken: "damage_taken",
  damage_taken: "damage_taken",
  kb_taken: "knockback_taken",
  knockback_taken: "knockback_taken",
};

export function computeTreeBonuses(profile, treeKey) {
  const key = normalizeTreeKey(treeKey);
  const tree = getTree(key);
  const stats = {};
  const perks = new Set();
  if (profile) {
    ensureProfileShape(profile);
    for (const nodeId of profile.rpg[allocKeyFor(key)]) {
      const node = tree.byId.get(nodeId);
      if (!node) continue;
      for (const k of Object.keys(node.stats || {})) {
        const canon = STAT_ALIASES[k] || k;
        stats[canon] = num(stats[canon], 0) + num(node.stats[k], 0);
      }
      if (node.perk) perks.add(node.perk);
    }
  }
  // Fold resist-style stats into their signed "taken" counterparts
  if ("damage_resist" in stats) {
    stats.damage_taken = num(stats.damage_taken, 0) - stats.damage_resist;
    delete stats.damage_resist;
  }
  if ("kb_resist" in stats) {
    stats.knockback_taken = num(stats.knockback_taken, 0) - stats.kb_resist;
    delete stats.kb_resist;
  }
  // Clamp positive/cap-bounded totals against the configured caps
  const caps = getRpgConfig().caps;
  if (key === "human") {
    if ("speed" in stats) stats.speed = Math.min(stats.speed, num(caps.human_speed_max, Infinity));
    if ("damage_dealt" in stats) stats.damage_dealt = Math.min(stats.damage_dealt, num(caps.human_dmg_max, Infinity));
    if ("knockback_dealt" in stats) stats.knockback_dealt = Math.min(stats.knockback_dealt, num(caps.human_kb_max, Infinity));
    if ("max_health" in stats) stats.max_health = Math.min(stats.max_health, num(caps.human_hp_max, Infinity));
    if ("armor" in stats) stats.armor = Math.min(stats.armor, num(caps.human_armor_max, Infinity));
    if ("damage_taken" in stats) stats.damage_taken = Math.max(stats.damage_taken, -0.5);
    if ("gravity" in stats) stats.gravity = Math.max(stats.gravity, -0.8);
    if ("ap_mult" in stats) stats.ap_mult = Math.min(stats.ap_mult, num(caps.ap_mult_max, 0.5));
    if ("xp_mult" in stats) stats.xp_mult = Math.min(stats.xp_mult, num(caps.xp_mult_max, 0.5));
    if ("boss_dmg" in stats) stats.boss_dmg = Math.min(stats.boss_dmg, num(caps.boss_dmg_max, 0.5));
    if ("materia_cd_red" in stats) stats.materia_cd_red = Math.min(stats.materia_cd_red, num(caps.materia_cd_red_max, 0.45));
  } else {
    if ("speed" in stats) stats.speed = Math.min(stats.speed, num(caps.zombie_speed_max, Infinity));
    if ("hp_mult" in stats) stats.hp_mult = Math.min(stats.hp_mult, num(caps.zombie_hp_max, Infinity));
    if ("knockback_taken" in stats) stats.knockback_taken = Math.max(stats.knockback_taken, -num(caps.zombie_kb_resist_max, 0.25));
    if ("damage_taken" in stats) stats.damage_taken = Math.max(stats.damage_taken, -num(caps.zombie_dmg_resist_max, 0.20));
    if ("gravity" in stats) {
      const gravFloor = num(caps.zombie_gravity_min, -0.15) < 0 ? num(caps.zombie_gravity_min, -0.15) : num(caps.zombie_gravity_min, 0.85) - 1.0;
      stats.gravity = Math.max(stats.gravity, gravFloor);
    }
    if ("ap_mult" in stats) stats.ap_mult = Math.min(stats.ap_mult, num(caps.ap_mult_max, 0.5));
    if ("xp_mult" in stats) stats.xp_mult = Math.min(stats.xp_mult, num(caps.xp_mult_max, 0.5));
    if ("regen_hps" in stats) stats.regen_hps = Math.min(stats.regen_hps, num(caps.zombie_regen_max, 500));
    if ("armor_shred" in stats) stats.armor_shred = Math.min(stats.armor_shred, num(caps.zombie_armor_shred_max, 1.0));
  }
  return { stats, perks };
}

export function combinedBonuses(profile) {
  const h = computeTreeBonuses(profile, "human");
  const z = computeTreeBonuses(profile, "zombie");
  const stats = {};
  for (const src of [h.stats, z.stats]) {
    for (const k of Object.keys(src)) stats[k] = num(stats[k], 0) + src[k];
  }
  // Defense-in-depth: even when both trees are summed here, AP/XP rewards may
  // never exceed the configured caps. Gameplay hooks should still scope
  // bonuses to the player's CURRENT team tree via computeTreeBonuses().
  const caps = getRpgConfig().caps;
  if ("ap_mult" in stats) stats.ap_mult = Math.min(stats.ap_mult, num(caps.ap_mult_max, 0.5));
  if ("xp_mult" in stats) stats.xp_mult = Math.min(stats.xp_mult, num(caps.xp_mult_max, 0.5));
  const perks = new Set([...h.perks, ...z.perks]);
  return { stats, perks };
}

export function respecApCost(profile, kind) {
  const respec = getRpgConfig().respec;
  const level = num(profile && profile.economy && profile.economy.level, 1);
  if (level < num(respec.free_until_level, 10)) return 0;
  return kind === "full" ? num(respec.full_reset_cost_ap, 250) : num(respec.node_cost_ap, 50);
}

// ============================================================================
// Allocation / refund / respec (persisted via profiles.saveProfileNow)
// ============================================================================

export function allocateNode(playerId, treeKey, nodeId, profileOverride = null) {
  const profile = profileOverride || profiles.getProfile(playerId);
  if (!profile) return { ok: false, reason: "no_profile" };
  ensureProfileShape(profile);
  const key = normalizeTreeKey(treeKey);
  const chk = canAllocateNode(profile, key, nodeId);
  if (!chk.ok) return chk;
  profile.rpg[allocKeyFor(key)].push(nodeId);
  profiles.saveProfileNow(profile);
  if (!profileOverride) applyPlayerRpgStats(playerId);
  core.emit("rpg_changed", { playerId, treeKey: key, nodeId, kind: "allocate" });
  return { ok: true, reason: "" };
}

export function refundNode(playerId, treeKey, nodeId, profileOverride = null) {
  const profile = profileOverride || profiles.getProfile(playerId);
  if (!profile) return { ok: false, reason: "no_profile" };
  ensureProfileShape(profile);
  const key = normalizeTreeKey(treeKey);
  // Validate BEFORE charging AP: a failed refund (hub, not allocated,
  // would_disconnect, disabled, or mid-round) must never deduct credits.
  if (!isRpgEnabled()) return { ok: false, reason: "disabled" };
  const chk = canRefundNode(profile, key, nodeId);
  if (!chk.ok) return chk;
  if (!profileOverride) {
    const rs = canRespecNow(playerId);
    if (!rs.ok) return rs;
    const cost = respecApCost(profile, "node");
    if (cost > 0 && !economy.takeCredits(playerId, cost, "rpg_respec")) {
      return { ok: false, reason: "not_enough_ap" };
    }
  }
  const arr = profile.rpg[allocKeyFor(key)];
  const idx = arr.indexOf(nodeId);
  if (idx >= 0) arr.splice(idx, 1);
  profiles.saveProfileNow(profile);
  if (!profileOverride) applyPlayerRpgStats(playerId);
  core.emit("rpg_changed", { playerId, treeKey: key, nodeId, kind: "refund" });
  return { ok: true, reason: "" };
}

export function respecTree(playerId, treeKey, profileOverride = null) {
  if (!isRpgEnabled()) return { ok: false, reason: "disabled" };
  const profile = profileOverride || profiles.getProfile(playerId);
  if (!profile) return { ok: false, reason: "no_profile" };
  ensureProfileShape(profile);
  const key = normalizeTreeKey(treeKey);
  const tree = getTree(key);
  // Validate BEFORE charging AP: a respec with nothing allocated beyond the
  // hub must never deduct credits (or silently "succeed" for nothing).
  const allocated = profile.rpg[allocKeyFor(key)];
  if (!allocated.some((id) => id !== tree.hubId)) {
    return { ok: false, reason: "nothing_to_respec" };
  }
  if (!profileOverride) {
    const rs = canRespecNow(playerId);
    if (!rs.ok) return rs;
    const cost = respecApCost(profile, "full");
    if (cost > 0 && !economy.takeCredits(playerId, cost, "rpg_respec")) {
      return { ok: false, reason: "not_enough_ap" };
    }
  }
  profile.rpg[allocKeyFor(key)] = [tree.hubId];
  profiles.saveProfileNow(profile);
  if (!profileOverride) applyPlayerRpgStats(playerId);
  core.emit("rpg_changed", { playerId, treeKey: key, kind: "respec" });
  return { ok: true, reason: "" };
}

// ============================================================================
// Backend/admin helpers: bonus SP, admin respec, admin feat unlocks, bonuses chat
// ============================================================================

/** Total spendable SP (human + zombie) for a connected player's profile. */
export function getTotalAvailableSp(playerId) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return 0;
  const profile = profiles.getProfile(playerId);
  if (!profile) return 0;
  ensureProfileShape(profile);
  return getAvailableSp(profile, "human") + getAvailableSp(profile, "zombie");
}

function normalizeBonusTreeKey(treeKey) {
  const k = String(treeKey || "").toLowerCase();
  if (k === "human" || k === "h") return "human";
  if (k === "zombie" || k === "z") return "zombie";
  if (k === "both" || k === "all") return "both";
  return null;
}

/**
 * Grant (or retract, negative amount) bonus SP to a player's human/zombie
 * tree(s). Bonus is clamped so it never drops below 0. Persists + emits
 * `rpg_changed`; returns the resulting available SP per tree.
 */
export function grantBonusSp(playerId, treeKey, amount) {
  const profile = profiles.getProfile(playerId);
  if (!profile) return { ok: false, reason: "no_profile" };
  ensureProfileShape(profile);
  const key = normalizeBonusTreeKey(treeKey);
  if (!key) return { ok: false, reason: "unknown_tree" };
  const delta = Math.floor(Number(amount) || 0);
  if (key === "human" || key === "both") {
    profile.rpg.bonusHumanSp = Math.max(0, num(profile.rpg.bonusHumanSp, 0) + delta);
  }
  if (key === "zombie" || key === "both") {
    profile.rpg.bonusZombieSp = Math.max(0, num(profile.rpg.bonusZombieSp, 0) + delta);
  }
  profiles.saveProfileNow(profile);
  core.emit("rpg_changed", { playerId, treeKey: key, kind: "bonus_sp", delta });
  return {
    ok: true,
    humanSp: getAvailableSp(profile, "human"),
    zombieSp: getAvailableSp(profile, "zombie"),
  };
}

/**
 * Admin respec: reset a tree (or both) back to its hub WITHOUT any AP charge
 * and regardless of mid-round restrictions, then re-apply live stats.
 */
export function adminRespecPlayer(playerId, treeKey = "all") {
  const profile = profiles.getProfile(playerId);
  if (!profile) return { ok: false, reason: "no_profile" };
  ensureProfileShape(profile);
  const key = normalizeBonusTreeKey(treeKey) || "both";
  if (key === "human" || key === "both") {
    profile.rpg.humanAllocated = [getTree("human").hubId];
  }
  if (key === "zombie" || key === "both") {
    profile.rpg.zombieAllocated = [getTree("zombie").hubId];
  }
  profiles.saveProfileNow(profile);
  applyPlayerRpgStats(playerId);
  core.emit("rpg_changed", { playerId, treeKey: key, kind: "admin_respec" });
  return { ok: true };
}

/**
 * Admin feat unlock: `"all"` unlocks every feat not yet unlocked, otherwise
 * the matching feat id. Awards the feat's bonusSp to the matching tree(s)
 * exactly like `evaluateFeats` does, then persists.
 */
export function adminUnlockFeat(playerId, featIdOrAll) {
  const profile = profiles.getProfile(playerId);
  if (!profile) return { ok: false, reason: "no_profile" };
  ensureProfileShape(profile);
  const feats = getFeatDefs();
  const awardFeat = (feat) => {
    if (profile.featsUnlocked.includes(feat.id)) return false;
    profile.featsUnlocked.push(feat.id);
    const bonus = num(feat.bonusSp, getRpgConfig().feat_bonus_sp);
    const tree = feat.tree || "both";
    if (tree === "human" || tree === "both") {
      profile.rpg.bonusHumanSp = num(profile.rpg.bonusHumanSp, 0) + bonus;
    }
    if (tree === "zombie" || tree === "both") {
      profile.rpg.bonusZombieSp = num(profile.rpg.bonusZombieSp, 0) + bonus;
    }
    return true;
  };
  let unlockedCount = 0;
  const q = String(featIdOrAll || "").toLowerCase();
  if (q === "all") {
    for (const feat of feats) {
      if (awardFeat(feat)) unlockedCount++;
    }
  } else {
    const feat = feats.find((f) => String(f.id).toLowerCase() === q);
    if (!feat) return { ok: false, reason: "unknown_feat" };
    if (awardFeat(feat)) unlockedCount++;
  }
  profiles.saveProfileNow(profile);
  return { ok: true, unlockedCount };
}

const BONUS_STAT_LABELS = {
  damage_dealt: "DMG",
  knockback_dealt: "KB",
  damage_taken: "DMG taken",
  knockback_taken: "KB taken",
  max_health: "HP",
  armor: "Armor",
  speed: "Speed",
  gravity: "Gravity",
  hp_mult: "HP",
  xp_mult: "XP",
  ap_mult: "AP",
  boss_dmg: "Boss DMG",
  armor_shred: "Armor shred",
  regen_hps: "Regen",
  materia_cd_red: "Materia CD",
};
const PERCENT_BONUS_STATS = new Set([
  "damage_dealt",
  "knockback_dealt",
  "damage_taken",
  "knockback_taken",
  "gravity",
  "hp_mult",
  "xp_mult",
  "ap_mult",
  "boss_dmg",
  "armor_shred",
  "materia_cd_red",
]);

function formatBonusStats(stats) {
  const parts = [];
  for (const k of Object.keys(stats || {})) {
    const v = num(stats[k], 0);
    if (v === 0) continue;
    const label = BONUS_STAT_LABELS[k] || k;
    if (PERCENT_BONUS_STATS.has(k)) {
      parts.push(`${label} ${v > 0 ? "+" : ""}${Math.round(v * 1000) / 10}%`);
    } else {
      parts.push(`${label} ${v > 0 ? "+" : ""}${Math.round(v * 100) / 100}`);
    }
  }
  return parts.length > 0 ? parts.join(", ") : "none";
}

function allocatedKeystoneNames(profile, treeKey) {
  const tree = getTree(treeKey);
  const allocated = profile.rpg[allocKeyFor(treeKey)] || [];
  return allocated
    .map((id) => tree.byId.get(id))
    .filter((n) => n && n.kind === "keystone")
    .map((n) => n.name);
}

/** Concise chat summary of a player's active tree bonuses + keystones. */
export function printPlayerBonusesChat(playerId) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return false;
  const profile = profiles.getProfile(playerId);
  if (!profile) {
    p.chat(i18n.t(playerId, "rpg.no_profile"));
    return false;
  }
  ensureProfileShape(profile);
  const h = computeTreeBonuses(profile, "human");
  const z = computeTreeBonuses(profile, "zombie");
  const hKeys = allocatedKeystoneNames(profile, "human");
  const zKeys = allocatedKeystoneNames(profile, "zombie");
  p.chat(i18n.t(playerId, "rpg.bonuses_header", { spH: getAvailableSp(profile, "human"), spZ: getAvailableSp(profile, "zombie"), bonusH: num(profile.rpg.bonusHumanSp, 0), bonusZ: num(profile.rpg.bonusZombieSp, 0) }));
  const hKs = hKeys.length > 0 ? i18n.t(playerId, "rpg.bonuses_keystones", { list: hKeys.join(", ") }) : "";
  const zKs = zKeys.length > 0 ? i18n.t(playerId, "rpg.bonuses_keystones", { list: zKeys.join(", ") }) : "";
  p.chat(i18n.t(playerId, "rpg.bonuses_human", { stats: formatBonusStats(h.stats), keystones: hKs }));
  p.chat(i18n.t(playerId, "rpg.bonuses_zombie", { stats: formatBonusStats(z.stats), keystones: zKs }));
  return true;
}

// ============================================================================
// Live stat modifiers (classes.js modifier bus, source "rpg_tree")
// ============================================================================

export function applyPlayerRpgStats(playerId) {
  // clearModifiers(id, sourceKey) is the classes.js API for removing all
  // modifiers of one source ("removeModifiersBySource" equivalent).
  classes.clearModifiers(playerId, "rpg_tree", false);
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return false;
  const profile = profiles.getProfile(playerId);
  if (!profile) return false;
  ensureProfileShape(profile);
  const treeKey = core.isZombie(playerId) ? "zombie" : "human";
  const bonuses = computeTreeBonuses(profile, treeKey);
  const s = bonuses.stats;
  if (treeKey === "human") {
    if (s.damage_dealt) classes.addModifier(playerId, classes.Stat.DAMAGE_DEALT, "rpg_tree", "MUL", 1 + s.damage_dealt, 0, 50);
    if (s.knockback_dealt) classes.addModifier(playerId, classes.Stat.KNOCKBACK_DEALT, "rpg_tree", "MUL", 1 + s.knockback_dealt, 0, 50);
    if (s.damage_taken) classes.addModifier(playerId, classes.Stat.DAMAGE_TAKEN, "rpg_tree", "MUL", Math.max(0.5, 1 + s.damage_taken), 0, 50);
    if (s.max_health) classes.addModifier(playerId, classes.Stat.MAX_HEALTH, "rpg_tree", "ADD", s.max_health, 0, 50);
    if (s.speed) classes.addModifier(playerId, classes.Stat.SPEED, "rpg_tree", "ADD", s.speed, 0, 50);
    if (s.gravity) classes.addModifier(playerId, classes.Stat.GRAVITY, "rpg_tree", "ADD", s.gravity, 0, 50);
  } else {
    if (s.hp_mult) classes.addModifier(playerId, classes.Stat.MAX_HEALTH, "rpg_tree", "MUL", 1 + s.hp_mult, 0, 50);
    if (s.max_health) classes.addModifier(playerId, classes.Stat.MAX_HEALTH, "rpg_tree", "ADD", s.max_health, 0, 50);
    classes.addModifier(playerId, classes.Stat.KNOCKBACK_TAKEN, "rpg_tree", "MUL", Math.max(0.4, 1 + num(s.knockback_taken, 0)), 0, 50);
    classes.addModifier(playerId, classes.Stat.DAMAGE_TAKEN, "rpg_tree", "MUL", Math.max(0.5, 1 + num(s.damage_taken, 0)), 0, 50);
    if (s.speed) classes.addModifier(playerId, classes.Stat.SPEED, "rpg_tree", "ADD", s.speed, 0, 50);
    if (s.gravity) classes.addModifier(playerId, classes.Stat.GRAVITY, "rpg_tree", "ADD", s.gravity, 0, 50);
  }
  return true;
}

export function grantSpawnArmor(playerId) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || !p.alive || !core.isHuman(playerId)) return;
  const profile = profiles.getProfile(playerId);
  if (!profile) return;
  const s = computeTreeBonuses(profile, "human").stats;
  const armorBonus = num(s.armor, 0);
  if (armorBonus <= 0) return;
  const cap = num(getRpgConfig().caps.human_armor_max, 100);
  // Grant the tree bonus ON TOP of the player's current armor, clamped by the
  // configured cap — never a flat 100 + bonus regardless of current armor.
  const cur = Math.max(0, Number(p.armor) || 0);
  const grant = Math.min(cur + armorBonus, cur + cap);
  if (grant > 0) p.setArmor(grant, reze.ArmorType.Kevlar);
}

// ============================================================================
// Permanent Day-1 career & feat tracker
// ============================================================================

export function evaluateFeats(playerId) {
  const profile = profiles.getProfile(playerId);
  if (!profile) return [];
  ensureProfileShape(profile);
  const unlockedNow = [];
  for (const feat of getFeatDefs()) {
    if (profile.featsUnlocked.includes(feat.id)) continue;
    const prog = getFeatProgress(profile, feat.id);
    if (!prog.unlocked) continue;
    profile.featsUnlocked.push(feat.id);
    const bonus = num(feat.bonusSp, getRpgConfig().feat_bonus_sp);
    const tree = feat.tree || "both";
    if (tree === "human" || tree === "both") profile.rpg.bonusHumanSp += bonus;
    if (tree === "zombie" || tree === "both") profile.rpg.bonusZombieSp += bonus;
    unlockedNow.push(feat);
    const p = reze.players.byId(playerId);
    if (p && p.connected && !p.bot) {
      p.chat(i18n.t(playerId, "rpg.feat_unlocked", { name: feat.name, bonus, tree }));
    }
    core.emit("rpg_feat_unlocked", { playerId, featId: feat.id, bonusSp: bonus, tree });
  }
  if (unlockedNow.length > 0) profiles.saveProfileNow(profile);
  return unlockedNow;
}

// ============================================================================
// In-game menu fallback + snapshot
// ============================================================================


export function treeSnapshot(profile, treeKey) {
  const key = normalizeTreeKey(treeKey);
  const tree = getTree(key);
  ensureProfileShape(profile);
  const allocated = profile.rpg[allocKeyFor(key)];
  const allocatedSet = new Set(allocated);
  const sp = getAvailableSp(profile, key);
  const level = num(profile.economy.level, 1);
  const enabled = isRpgEnabled();
  const featCache = new Map();
  const checkFeat = (featId) => {
    if (featCache.has(featId)) return featCache.get(featId);
    const sat = isFeatSatisfied(profile, featId);
    featCache.set(featId, sat);
    return sat;
  };
  const bonuses = computeTreeBonuses(profile, key);
  return {
    key,
    sp,
    hubId: tree.hubId,
    allocated: allocated.slice(),
    bonuses: { stats: bonuses.stats, perks: Array.from(bonuses.perks) },
    nodes: tree.nodes.map((n) => {
      const isAlloc = allocatedSet.has(n.id);
      const cost = nodeCost(n);
      const reqLevel = num(n.reqLevel, 1);
      let canAllocate;
      if (!enabled) canAllocate = { ok: false, reason: "disabled" };
      else if (isAlloc) canAllocate = { ok: false, reason: "already_allocated" };
      else if (sp < cost) canAllocate = { ok: false, reason: "not_enough_sp" };
      else if (level < reqLevel) canAllocate = { ok: false, reason: "level_too_low" };
      else if (n.reqFeat && !checkFeat(n.reqFeat)) canAllocate = { ok: false, reason: "feat_required" };
      else if (!(n.edges || []).some((e) => allocatedSet.has(e))) canAllocate = { ok: false, reason: "not_adjacent" };
      else canAllocate = { ok: true, reason: "" };

      let canRefund;
      if (!isAlloc) canRefund = { ok: false, reason: "not_allocated" };
      else if (n.kind === "hub" || n.id === tree.hubId) canRefund = { ok: false, reason: "hub_locked" };
      else canRefund = canRefundNode(profile, key, n.id);

      return {
        id: n.id,
        name: n.name,
        kind: n.kind,
        sector: n.sector,
        x: n.x,
        y: n.y,
        edges: Array.isArray(n.edges) ? n.edges.slice() : [],
        cost,
        reqLevel,
        reqFeat: n.reqFeat || null,
        stats: n.stats || {},
        perk: n.perk || null,
        desc: n.desc || "",
        allocated: isAlloc,
        canAllocate,
        canRefund,
      };
    }),
  };
}

export function getRpgSnapshot(playerId) {
  const profile = profiles.getProfile(playerId);
  if (!profile) return null;
  ensureProfileShape(profile);
  return {
    playerId,
    profile,
    human: treeSnapshot(profile, "human"),
    zombie: treeSnapshot(profile, "zombie"),
    feats: getFeatDefs().map((f) => ({ ...f, progress: getFeatProgress(profile, f.id) })),
  };
}
