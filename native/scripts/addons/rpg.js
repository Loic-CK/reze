/**
 * ReZE Native — Wave 2 PoE-style RPG Addon (`addons/rpg.js`)
 *
 * - Data-driven skill trees (human + zombie, 52 nodes each) loaded from
 *   `configs/reze/rpg.json` via `cfg.getDomain("rpg")` with full embedded
 *   fallback defaults when the domain is not populated yet.
 * - Pure, exported graph & SP helpers (also consumed by the standalone
 *   self-test and the Milestone 2 web UI via `getRpgSnapshot`):
 *   getTree / getFeatDefs / getAvailableSp / isFeatSatisfied / getFeatProgress /
 *   canAllocateNode / canRefundNode / canRespecNow / computeTreeBonuses /
 *   allocateNode / refundNode / respecTree / applyPlayerRpgStats / evaluateFeats
 * - Live stat modifiers through the classes.js modifier bus (source "rpg_tree")
 *   + unique keystone perks (adrenaline_surge, blood_rush, plague_lord) and
 *   reward hooks (credits/xp/materia cd)
 * - Permanent Day-1 career tracker + feat unlock awards (bonus SP)
 * - Interactive in-game menu fallback: /rpg /tree /rpgmenu /feats,
 *   console `reze_rpg` / `reze_tree`, shop main-menu entry (`open_rpg_menu`)
 */
import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as classes from "../modules/classes.js";
import * as economy from "../modules/economy.js";
import * as profiles from "../modules/profiles.js";
import * as shop from "../modules/shop.js";

// ============================================================================
// Config: rpg.json domain + embedded fallback defaults
// ============================================================================

const DEFAULT_CAPS = {
  human_speed_max: 120,
  human_dmg_max: 1.0,
  human_kb_max: 1.5,
  human_hp_max: 200,
  human_armor_max: 100,
  zombie_speed_max: 150,
  zombie_hp_max: 3.0,
  zombie_kb_resist_max: 0.6,
  zombie_dmg_resist_max: 0.5,
  zombie_gravity_min: 0.5,
};

const DEFAULT_RESPEC = {
  free_until_level: 10,
  node_cost_ap: 50,
  full_reset_cost_ap: 250,
  allow_mid_round: false,
};

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function sectorDisplayName(sector) {
  return String(sector || "core").charAt(0).toUpperCase() + String(sector || "core").slice(1);
}

const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];

// Deterministic PoE-like fallback tree: hub + 5 sectors x 10 nodes + 1 keystone = 52 nodes.
// Edges are always added symmetrically and every node is BFS-reachable from the hub.
function buildFallbackTree(treeKey) {
  const isHuman = treeKey === "human";
  const prefix = isHuman ? "h" : "z";
  const sectors = isHuman
    ? ["offense", "defense", "mobility", "utility", "tactics"]
    : ["ferocity", "tank", "agility", "utility", "plague"];

  const nodes = [];
  const byId = new Map();
  function addNode(n) {
    nodes.push(n);
    byId.set(n.id, n);
  }
  function link(a, b) {
    const na = byId.get(a);
    const nb = byId.get(b);
    if (!na || !nb) return;
    if (!na.edges.includes(b)) na.edges.push(b);
    if (!nb.edges.includes(a)) nb.edges.push(a);
  }

  addNode({
    id: `${prefix}_start`,
    name: isHuman ? "Human Origin" : "Zombie Origin",
    kind: "hub",
    sector: "core",
    x: 0,
    y: 0,
    edges: [],
    cost: 0,
    stats: isHuman ? { speed: 5 } : { hp_mult: 0.05 },
    desc: `Starting hub of the ${treeKey} skill tree. Always allocated, costs 0 SP.`,
  });

  function statsForSector(sector, i, kind) {
    const big = kind === "notable" || kind === "keystone";
    switch (sector) {
      case "offense":
        return big
          ? { damage_dealt: 0.05, knockback_dealt: 0.08 }
          : { damage_dealt: 0.02, knockback_dealt: 0.02 };
      case "ferocity":
        return big
          ? { damage_dealt: 0.06, knockback_dealt: 0.1, armor_shred: 0.05 }
          : { damage_dealt: 0.03, knockback_dealt: 0.03 };
      case "defense":
        return big
          ? { max_hp: 25, dmg_taken: -0.06, spawn_armor: 15 }
          : { max_hp: 6, dmg_taken: -0.015, spawn_armor: 4 };
      case "tank":
        return big
          ? { hp_mult: 0.18, dmg_taken: -0.05, kb_taken: -0.08, regen_hps: 2 }
          : { hp_mult: 0.05, dmg_taken: -0.015, kb_taken: -0.02 };
      case "mobility":
        return big
          ? { speed: 18, gravity: -0.03 }
          : { speed: 6, gravity: -0.01 };
      case "agility":
        return big
          ? { speed: 22, gravity: -0.05 }
          : { speed: 8, gravity: -0.02 };
      case "utility":
        return big
          ? { xp_mult: 0.08, ap_mult: 0.08, materia_cd_red: 0.05 }
          : { xp_mult: 0.03, ap_mult: 0.03, materia_cd_red: 0.02 };
      case "tactics":
        return big
          ? { boss_dmg: 0.12, armor_shred: 0.05, damage_dealt: 0.04 }
          : { boss_dmg: 0.04, damage_dealt: 0.02 };
      case "plague":
        return big
          ? { hp_mult: 0.1, damage_dealt: 0.05, infect_power: 0.1 }
          : { hp_mult: 0.03, damage_dealt: 0.02 };
      default:
        return {};
    }
  }

  sectors.forEach((sector, si) => {
    const baseX = (si - 2) * 240;
    let prevId = `${prefix}_start`;
    for (let i = 0; i < 10; i++) {
      const id = `${prefix}_${sector}_${i}`;
      const isSectorKeystone = i === 9 && (sector === "tactics" || sector === "tank" || sector === "ferocity" || sector === "plague");
      const kind = isSectorKeystone ? "keystone" : i % 3 === 2 ? "notable" : "core";
      const node = {
        id,
        name: `${sectorDisplayName(sector)} ${ROMAN[i] || i + 1}`,
        kind,
        sector,
        x: baseX + (i % 2) * 70,
        y: i * 90,
        edges: [],
        cost: kind === "keystone" ? 3 : i >= 7 ? 2 : 1,
        reqLevel: kind === "keystone" ? 20 : i >= 8 ? 15 : i >= 5 ? 8 : 1,
        stats: statsForSector(sector, i, kind),
        desc: `${sectorDisplayName(sector)} node ${i + 1} of the ${treeKey} tree.`,
      };
      if (kind === "keystone") {
        if (isHuman && sector === "tactics") {
          node.stats = { boss_dmg: 0.5, damage_dealt: 0.1 };
          node.reqFeat = "boss_hunter";
          node.reqLevel = 20;
          node.name = "Boss Slayer Keystone";
        } else if (!isHuman && sector === "plague") {
          node.perk = "plague_lord";
          node.stats = { hp_mult: 0.4 };
          node.reqFeat = "plague_master";
          node.reqLevel = 20;
          node.name = "Plague Lord Keystone";
        } else if (!isHuman && sector === "tank") {
          node.stats = { regen_hps: 8, hp_mult: 0.2 };
          node.reqLevel = 20;
          node.name = "Unholy Regen Keystone";
        } else if (!isHuman && sector === "ferocity") {
          node.stats = { armor_shred: 0.35, damage_dealt: 0.1 };
          node.reqLevel = 20;
          node.name = "Acid Claws Keystone";
        } else if (isHuman) {
          node.perk = "adrenaline_surge";
          node.stats = { speed: 15 };
          node.reqLevel = 20;
          node.name = "Adrenaline Surge Keystone";
        }
      }
      addNode(node);
      link(prevId, id);
      if (si > 0 && i === 4) link(`${prefix}_${sectors[si - 1]}_4`, id);
      if (si > 0 && i === 8) link(`${prefix}_${sectors[si - 1]}_8`, id);
      prevId = id;
    }
  });

  // Extra keystone per tree: 1 hub + 50 sector nodes + 1 keystone = 52 nodes
  const keystoneId = isHuman ? "h_keystone_adrenaline" : "z_keystone_blood_rush";
  addNode({
    id: keystoneId,
    name: isHuman ? "Adrenaline Surge" : "Blood Rush",
    kind: "keystone",
    sector: isHuman ? "tactics" : "plague",
    x: 480,
    y: 900,
    edges: [],
    cost: 3,
    reqLevel: 25,
    reqFeat: isHuman ? "escape_veteran" : "infect_spread",
    stats: isHuman ? { speed: 20 } : { speed: 20, hp_mult: 0.1 },
    perk: isHuman ? "adrenaline_surge" : "blood_rush",
    desc: isHuman
      ? "When your armor absorbs damage, gain +45 move speed for 2.5s (10s cooldown)."
      : "When you infect a human, gain +40 move speed and -20% knockback taken for 3.5s.",
  });
  link(`${prefix}_${sectors[4]}_9`, keystoneId);

  return nodes;
}

function buildFallbackFeats() {
  return [
    { id: "escape_novice", name: "Escape Novice", desc: "Escape 5 rounds.", stat: "escapes", target: 5, bonusSp: 1, tree: "both" },
    { id: "escape_veteran", name: "Escape Veteran", desc: "Escape 25 rounds.", stat: "escapes", target: 25, bonusSp: 2, tree: "both" },
    { id: "map_master", name: "Map Master", desc: "Escape 10 times on ze_ maps.", stat: "map_escape", target: 10, bonusSp: 2, tree: "both", map: "ze_" },
    { id: "boss_hunter", name: "Boss Hunter", desc: "Kill 5 bosses.", stat: "boss_kills", target: 5, bonusSp: 2, tree: "human" },
    { id: "boss_slayer_feat", name: "Boss Slayer", desc: "Kill 25 bosses.", stat: "boss_kills", target: 25, bonusSp: 3, tree: "human" },
    { id: "preset_killer", name: "Preset Killer", desc: "Kill a Gargantua boss.", stat: "boss_preset_kill", target: 1, bonusSp: 1, tree: "human", preset: "gargantua" },
    { id: "boss_damage_dealer", name: "Boss Damage Dealer", desc: "Deal 50k boss damage.", stat: "boss_damage", target: 50000, bonusSp: 2, tree: "human" },
    { id: "boss_damage_master", name: "Boss Damage Master", desc: "Deal 500k boss damage.", stat: "boss_damage", target: 500000, bonusSp: 3, tree: "human" },
    { id: "laser_dodger", name: "Laser Dodger", desc: "Survive 10 laser gauntlets.", stat: "laser_survivals", target: 10, bonusSp: 1, tree: "human" },
    { id: "laser_master", name: "Laser Master", desc: "Survive 50 laser gauntlets.", stat: "laser_survivals", target: 50, bonusSp: 2, tree: "human" },
    { id: "materia_adept", name: "Materia Adept", desc: "Cast materia 25 times.", stat: "materia_casts", target: 25, bonusSp: 1, tree: "both" },
    { id: "materia_master", name: "Materia Master", desc: "Cast materia 250 times.", stat: "materia_casts", target: 250, bonusSp: 2, tree: "both" },
    { id: "killer", name: "Killer", desc: "Kill 100 players.", stat: "kills", target: 100, bonusSp: 2, tree: "both" },
    { id: "slayer", name: "Slayer", desc: "Kill 1000 players.", stat: "kills", target: 1000, bonusSp: 3, tree: "both" },
    { id: "headhunter", name: "Headhunter", desc: "Land 50 headshots.", stat: "headshots", target: 50, bonusSp: 2, tree: "human" },
    { id: "damage_dealer", name: "Damage Dealer", desc: "Deal 100k total damage.", stat: "total_damage", target: 100000, bonusSp: 2, tree: "both" },
    { id: "infect_spread", name: "Infection Spread", desc: "Infect 25 humans.", stat: "infects", target: 25, bonusSp: 2, tree: "zombie" },
    { id: "plague_master", name: "Plague Master", desc: "Infect 4+ humans in a single round.", stat: "best_round_infects", target: 4, bonusSp: 2, tree: "zombie" },
  ];
}

let rpgConfig = null;
const treeCache = { human: null, zombie: null };

function makeTree(key, nodes) {
  const byId = new Map();
  for (const n of nodes) byId.set(n.id, n);
  let hubId = nodes.length > 0 ? nodes[0].id : `${key[0]}_start`;
  const hubNode = nodes.find((n) => n.kind === "hub") || byId.get(`${key[0]}_start`) || null;
  if (hubNode) hubId = hubNode.id;
  return { key, hubId, nodes, byId };
}

function reloadRpgConfig() {
  let dom = {};
  try {
    dom = cfg.getDomain("rpg") || {};
  } catch (_err) {
    dom = {};
  }
  const hasDomTrees =
    dom && typeof dom === "object" && dom.trees && Array.isArray(dom.trees.human) && dom.trees.human.length > 0 &&
    Array.isArray(dom.trees.zombie) && dom.trees.zombie.length > 0;

  rpgConfig = {
    enabled: dom.enabled !== undefined ? Boolean(dom.enabled) : true,
    sp_per_level: Math.max(1, num(dom.sp_per_level, 1)),
    feat_bonus_sp: Math.max(0, num(dom.feat_bonus_sp, 1)),
    respec: { ...DEFAULT_RESPEC, ...(dom.respec && typeof dom.respec === "object" ? dom.respec : {}) },
    caps: { ...DEFAULT_CAPS, ...(dom.caps && typeof dom.caps === "object" ? dom.caps : {}) },
    feats: Array.isArray(dom.feats) && dom.feats.length > 0 ? dom.feats : buildFallbackFeats(),
    trees: {
      human: hasDomTrees ? dom.trees.human : buildFallbackTree("human"),
      zombie: hasDomTrees ? dom.trees.zombie : buildFallbackTree("zombie"),
    },
  };
  treeCache.human = makeTree("human", rpgConfig.trees.human);
  treeCache.zombie = makeTree("zombie", rpgConfig.trees.zombie);
  return rpgConfig;
}

reloadRpgConfig();

export function getRpgConfig() {
  if (!rpgConfig) reloadRpgConfig();
  return rpgConfig;
}

export function isRpgEnabled() {
  return getRpgConfig().enabled !== false;
}

// ============================================================================
// Pure graph & SP helpers (exported for tests + Milestone 2 web UI)
// ============================================================================

function allocKeyFor(treeKey) {
  return treeKey === "zombie" ? "zombieAllocated" : "humanAllocated";
}

function normalizeTreeKey(treeKey) {
  const k = String(treeKey || "").toLowerCase();
  return k === "zombie" || k === "z" ? "zombie" : "human";
}

export function getTree(treeKey) {
  const key = normalizeTreeKey(treeKey);
  if (!treeCache[key]) treeCache[key] = makeTree(key, getRpgConfig().trees[key]);
  return treeCache[key];
}

export function getFeatDefs() {
  return getRpgConfig().feats;
}

function ensureProfileShape(profile) {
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

function nodeCost(node) {
  if (!node || node.kind === "hub") return 0;
  return num(node.cost, 1) || 1;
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
  return (level - 1) * getRpgConfig().sp_per_level + bonusSp - spent;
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
    if ("regen_hps" in stats) stats.regen_hps = Math.min(stats.regen_hps, num(caps.zombie_regen_max, 250));
    if ("armor_shred" in stats) stats.armor_shred = Math.min(stats.armor_shred, num(caps.zombie_armor_shred_max, 1.0));
  }
  return { stats, perks };
}

function combinedBonuses(profile) {
  const h = computeTreeBonuses(profile, "human");
  const z = computeTreeBonuses(profile, "zombie");
  const stats = {};
  for (const src of [h.stats, z.stats]) {
    for (const k of Object.keys(src)) stats[k] = num(stats[k], 0) + src[k];
  }
  const perks = new Set([...h.perks, ...z.perks]);
  return { stats, perks };
}

function respecApCost(profile, kind) {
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
  const profile = profileOverride || profiles.getProfile(playerId);
  if (!profile) return { ok: false, reason: "no_profile" };
  ensureProfileShape(profile);
  const key = normalizeTreeKey(treeKey);
  const tree = getTree(key);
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
  infect_power: "Infect",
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
  "infect_power",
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
    p.chat("^4[ReZE RPG]^1 No profile loaded yet — play a round first.");
    return false;
  }
  ensureProfileShape(profile);
  const h = computeTreeBonuses(profile, "human");
  const z = computeTreeBonuses(profile, "zombie");
  const hKeys = allocatedKeystoneNames(profile, "human");
  const zKeys = allocatedKeystoneNames(profile, "zombie");
  p.chat(
    `^4[ReZE RPG]^1 Bonuses — SP: ^3${getAvailableSp(profile, "human")}^1 human / ` +
      `^3${getAvailableSp(profile, "zombie")}^1 zombie (bonus ^4${num(profile.rpg.bonusHumanSp, 0)}^1/^4${num(profile.rpg.bonusZombieSp, 0)}^1)`
  );
  p.chat(
    `^3 Human:^1 ${formatBonusStats(h.stats)}${hKeys.length > 0 ? ` | Keystones: ^4${hKeys.join(", ")}^1` : ""}`
  );
  p.chat(
    `^3 Zombie:^1 ${formatBonusStats(z.stats)}${zKeys.length > 0 ? ` | Keystones: ^4${zKeys.join(", ")}^1` : ""}`
  );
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

function grantSpawnArmor(playerId) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || !p.alive || !core.isHuman(playerId)) return;
  const profile = profiles.getProfile(playerId);
  if (!profile) return;
  const s = computeTreeBonuses(profile, "human").stats;
  const armorBonus = num(s.armor, 0);
  if (armorBonus <= 0) return;
  const cap = num(getRpgConfig().caps.human_armor_max, 100);
  const grant = Math.min(100 + armorBonus, 100 + cap);
  if (grant > 0) p.setArmor(grant, reze.ArmorType.Kevlar);
}

// ============================================================================
// Permanent Day-1 career & feat tracker
// ============================================================================

const roundInfects = new Map(); // playerId -> infects this round
const lastDamageTakenAt = new Map(); // playerId -> gameTime of last damage taken
const perkCooldowns = new Map(); // playerId -> { adrenalineReadyAt }

function resolveId(primary, fallback = 0) {
  const pick = (v) => {
    if (typeof v === "number") return Number.isInteger(v) ? v : 0;
    if (v && typeof v === "object" && typeof v.id === "number") return v.id;
    return 0;
  };
  return pick(primary) || pick(fallback) || 0;
}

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
      p.chat(`^4[ReZE RPG]^1 Feat unlocked: ^3${feat.name}^1 — +^4${bonus}^1 SP (${tree} tree). Open /rpg to spend it!`);
    }
    core.emit("rpg_feat_unlocked", { playerId, featId: feat.id, bonusSp: bonus, tree });
  }
  if (unlockedNow.length > 0) profiles.saveProfileNow(profile);
  return unlockedNow;
}

// ============================================================================
// In-game menu fallback + snapshot
// ============================================================================

const menuState = new Map(); // playerId -> { view, page }
const PAGE_SIZE = 7;

function treeSnapshot(profile, treeKey) {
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

function menuTitleFor(playerId, profile, view) {
  const level = num(profile.economy.level, 1);
  const spH = getAvailableSp(profile, "human");
  const spZ = getAvailableSp(profile, "zombie");
  switch (view) {
    case "human":
      return `\\yRPG Human Tree\\n\\wSP: \\y${spH} \\w| Lv.\\y${level}`;
    case "zombie":
      return `\\yRPG Zombie Tree\\n\\wSP: \\y${spZ} \\w| Lv.\\y${level}`;
    case "feats":
      return `\\yRPG Feats\\n\\w${profile.featsUnlocked.length}/${getFeatDefs().length} unlocked`;
    case "profile":
      return `\\yRPG Profile\\n\\wLv.\\y${level} \\w| AP: \\y${num(profile.economy.credits, 0)} \\w| XP: \\y${num(profile.economy.xp, 0)}`;
    case "respec":
      return `\\yRPG Respec\\n\\wLv.\\y${level} \\w| AP: \\y${num(profile.economy.credits, 0)}`;
    default:
      return `\\yRPG Menu\\n\\wHuman SP: \\y${spH} \\w| Zombie SP: \\y${spZ} \\w| Lv.\\y${level}`;
  }
}

function respecCostLabel(profile, kind) {
  const cost = respecApCost(profile, kind);
  return cost <= 0 ? "FREE" : `${cost} AP`;
}

function buildMenuItems(playerId, profile, view, page) {
  const items = [];
  if (view === "root") {
    items.push({ id: "view:human", label: `\\wHuman Tree \\d(SP: ${getAvailableSp(profile, "human")})`, enabled: true });
    items.push({ id: "view:zombie", label: `\\wZombie Tree \\d(SP: ${getAvailableSp(profile, "zombie")})`, enabled: true });
    items.push({ id: "view:feats", label: `\\wFeats & Progress \\d(${profile.featsUnlocked.length}/${getFeatDefs().length})`, enabled: true });
    items.push({ id: "view:profile", label: "\\wMy Profile Summary", enabled: true });
    items.push({ id: "view:respec", label: "\\yRespec Tree", enabled: true });
    return { items, totalPages: 1 };
  }

  if (view === "human" || view === "zombie") {
    const snap = treeSnapshot(profile, view);
    const nodes = snap.nodes.slice().sort((a, b) => String(a.sector).localeCompare(String(b.sector)) || a.y - b.y || a.x - b.x);
    const totalPages = Math.max(1, Math.ceil(nodes.length / PAGE_SIZE));
    const pageClamped = Math.max(0, Math.min(page, totalPages - 1));
    const slice = nodes.slice(pageClamped * PAGE_SIZE, pageClamped * PAGE_SIZE + PAGE_SIZE);
    for (const n of slice) {
      if (n.allocated) {
        const canRef = n.canRefund.ok;
        items.push({
          id: `refund:${view}:${n.id}`,
          label: `\\y${n.name} \\d[ALLOCATED${canRef ? "" : " LOCKED"}]`,
          enabled: canRef,
        });
      } else {
        const can = n.canAllocate.ok;
        const req = [];
        if (n.reqLevel > 1) req.push(`Lv${n.reqLevel}`);
        if (n.reqFeat) req.push(`feat:${n.reqFeat}`);
        items.push({
          id: `alloc:${view}:${n.id}`,
          label: can
            ? `\\w${n.name} \\d[${n.cost} SP${req.length ? " " + req.join(" ") : ""}]`
            : `\\d${n.name} \\d[${n.canAllocate.reason}${req.length ? " " + req.join(" ") : ""}]`,
          enabled: can,
        });
      }
    }
    if (totalPages > 1) {
      if (pageClamped > 0) items.push({ id: `page:${view}:${pageClamped - 1}`, label: "\\w<- Previous", enabled: true });
      if (pageClamped < totalPages - 1) items.push({ id: `page:${view}:${pageClamped + 1}`, label: "\\wNext ->", enabled: true });
    }
    items.push({ id: "view:root", label: "\\w<- Back", enabled: true });
    return { items, totalPages };
  }

  if (view === "feats") {
    const feats = getFeatDefs().map((f) => ({ ...f, progress: getFeatProgress(profile, f.id) }));
    const totalPages = Math.max(1, Math.ceil(feats.length / PAGE_SIZE));
    const pageClamped = Math.max(0, Math.min(page, totalPages - 1));
    const slice = feats.slice(pageClamped * PAGE_SIZE, pageClamped * PAGE_SIZE + PAGE_SIZE);
    for (const f of slice) {
      const prog = f.progress;
      const label = prog.unlocked
        ? `\\y${f.name} \\d[${prog.current}/${prog.target}] \\y[+${num(f.bonusSp, 1)} SP]`
        : `\\w${f.name} \\d[${prog.current}/${prog.target}]`;
      items.push({ id: `featinfo:${f.id}`, label, enabled: false });
    }
    if (totalPages > 1) {
      if (pageClamped > 0) items.push({ id: `page:feats:${pageClamped - 1}`, label: "\\w<- Previous", enabled: true });
      if (pageClamped < totalPages - 1) items.push({ id: `page:feats:${pageClamped + 1}`, label: "\\wNext ->", enabled: true });
    }
    items.push({ id: "view:root", label: "\\w<- Back", enabled: true });
    return { items, totalPages };
  }

  if (view === "profile") {
    const c = profile.career || {};
    const lines = [
      `\\wLevel \\y${num(profile.economy.level, 1)} \\d(XP ${num(profile.economy.xp, 0)})`,
      `\\wCredits \\y${num(profile.economy.credits, 0)}`,
      `\\wHuman SP \\y${getAvailableSp(profile, "human")} \\d(alloc ${profile.rpg.humanAllocated.length})`,
      `\\wZombie SP \\y${getAvailableSp(profile, "zombie")} \\d(alloc ${profile.rpg.zombieAllocated.length})`,
      `\\wEscapes \\y${num(c.escapes, 0)} \\dKills \\y${num(c.kills, 0)} \\dHS \\y${num(c.headshots, 0)}`,
      `\\wBoss kills \\y${num(c.bossKills, 0)} \\dInfects \\y${num(c.infects, 0)} \\dDmg \\y${Math.round(num(c.totalDamage, 0))}`,
    ];
    for (const line of lines) items.push({ id: "info", label: line, enabled: false });
    items.push({ id: "view:root", label: "\\w<- Back", enabled: true });
    return { items, totalPages: 1 };
  }

  if (view === "respec") {
    const rs = canRespecNow(playerId);
    items.push({ id: "respec:human", label: `\\yRespec Human Tree \\d(${respecCostLabel(profile, "full")})`, enabled: rs.ok });
    items.push({ id: "respec:zombie", label: `\\yRespec Zombie Tree \\d(${respecCostLabel(profile, "full")})`, enabled: rs.ok });
    if (!rs.ok) items.push({ id: "info", label: `\\rRespec blocked: ${rs.reason}`, enabled: false });
    items.push({ id: "view:root", label: "\\w<- Back", enabled: true });
    return { items, totalPages: 1 };
  }

  return { items, totalPages: 1 };
}

export function openRpgMenu(playerId, view = "root", page = 0) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot) return false;
  if (!isRpgEnabled()) {
    p.chat("^4[ReZE RPG]^1 The RPG system is currently disabled.");
    return false;
  }
  const profile = profiles.getProfile(playerId);
  if (!profile) {
    p.chat("^4[ReZE RPG]^1 No profile loaded yet — play a round first.");
    return false;
  }
  ensureProfileShape(profile);
  const v = String(view || "root");
  const pg = Math.max(0, num(page, 0) | 0);
  menuState.set(playerId, { view: v, page: pg });
  const { items } = buildMenuItems(playerId, profile, v, pg);
  if (items.length === 0) {
    p.chat("^4[ReZE RPG]^1 Nothing to show here.");
    return false;
  }
  p.showMenu(
    {
      title: menuTitleFor(playerId, profile, v),
      items,
      exitOption: true,
    },
    (_idx, action) => handleRpgMenuAction(playerId, String(action || ""))
  );
  return true;
}

function handleRpgMenuAction(playerId, action) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return;
  const profile = profiles.getProfile(playerId);
  if (!profile) return;
  const st = menuState.get(playerId) || { view: "root", page: 0 };

  if (action.startsWith("view:")) {
    openRpgMenu(playerId, action.slice(5), 0);
    return;
  }
  if (action.startsWith("page:")) {
    const parts = action.split(":");
    openRpgMenu(playerId, parts[1] || "root", num(parts[2], 0));
    return;
  }
  if (action.startsWith("alloc:")) {
    const parts = action.split(":");
    const res = allocateNode(playerId, parts[1], parts.slice(2).join(":"));
    if (!res.ok) p.chat(`^4[ReZE RPG]^1 Cannot allocate: ^3${res.reason}^1`);
    else p.chat(`^4[ReZE RPG]^1 Allocated ^3${parts.slice(2).join(":")}^1 in the ${parts[1]} tree.`);
    openRpgMenu(playerId, st.view, st.page);
    return;
  }
  if (action.startsWith("refund:")) {
    const parts = action.split(":");
    const res = refundNode(playerId, parts[1], parts.slice(2).join(":"));
    if (!res.ok) p.chat(`^4[ReZE RPG]^1 Cannot refund: ^3${res.reason}^1`);
    else p.chat(`^4[ReZE RPG]^1 Refunded ^3${parts.slice(2).join(":")}^1.`);
    openRpgMenu(playerId, st.view, st.page);
    return;
  }
  if (action.startsWith("respec:")) {
    const tree = action.split(":")[1];
    const res = respecTree(playerId, tree);
    if (!res.ok) p.chat(`^4[ReZE RPG]^1 Respec failed: ^3${res.reason}^1`);
    else p.chat(`^4[ReZE RPG]^1 ${tree} tree fully respecced to the hub.`);
    openRpgMenu(playerId, "root", 0);
    return;
  }
}

// ============================================================================
// Web bridge: file-based session handoff to the web Skill Tree UI
// (cstrike-relative, confined to addons/reze/data/rpg_bridge)
// ============================================================================

const BRIDGE_DIR = "addons/reze/data/rpg_bridge";
const SESSIONS_DIR = "addons/reze/data/rpg_bridge/sessions";
const WEB_BASE_URL_FILE = `${BRIDGE_DIR}/web_base_url.txt`;
const SESSION_TTL_SEC = 1800;

const webSessions = new Map(); // token -> { token, playerId, profileId, expiresAt }
const resSeenAt = new Map(); // res_<id>.json file name -> first-seen ms (M9)
let lastSessionSweepMs = 0;
// 10Hz sub-tick used to idle-throttle bridge directory scans when no web
// sessions are live (scans at 1 Hz idle, full 10 Hz while sessions exist).
let pollIdleSubTick = 0;
let randomHexCounter = 0;

/**
 * CSPRNG hex string: `bytes` random bytes -> `2 * bytes` hex chars (M2).
 * Uses the native `reze.server.randomHex` binding when the binary provides it;
 * falls back to sha256 over high-entropy input so older binaries still work.
 */
function randomHex(bytes = 16) {
  const n = Math.max(1, Math.floor(Number(bytes) || 16));
  if (typeof reze.server.randomHex === "function") {
    return String(reze.server.randomHex(n)).slice(0, n * 2);
  }
  randomHexCounter++;
  return reze.server
    .sha256(`${Date.now()}:${randomHexCounter}:${Math.random()}:${Math.random()}:${n}`)
    .slice(0, n * 2);
}

/** HTML-escape for MOTD embedding (&, ", <, >). */
function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function isLoopbackIp(rawIp) {
  let s = String(rawIp || "").trim().toLowerCase();
  if (!s) return false;
  if (s === "loopback" || s === "localhost" || s === "::1") return true;
  if (s.startsWith("[::1]")) return true;
  const colonIdx = s.indexOf(":");
  if (colonIdx > 0 && s.indexOf(":", colonIdx + 1) < 0) s = s.slice(0, colonIdx);
  return s === "localhost" || s.startsWith("127.") || s === "::1";
}

function isPrivateHost(host) {
  const h = String(host || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "localhost" || h === "::1" || h.startsWith("127.")) return true;
  if (h.startsWith("10.") || h.startsWith("192.168.")) return true;
  return /^172\.(1[6-9]|2\d|3[01])\./.test(h);
}

function extractOrigin(rawUrl) {
  const s = String(rawUrl || "").trim();
  const m = s.match(/^(https?:\/\/[^/?#]+)/i);
  return m ? m[1] : "";
}

function extractPort(origin) {
  const m = String(origin || "").match(/^https?:\/\/(?:\[[^\]]+\]|[^:/]+):(\d+)/i);
  return m ? m[1] : "";
}

function originHost(origin) {
  const m = String(origin || "").match(/^https?:\/\/(\[[^\]]+\]|[^:/]+)/i);
  return m ? m[1] : "";
}

function readLiveFastdlOrigin() {
  try {
    const raw = reze.server.readFile(WEB_BASE_URL_FILE);
    return extractOrigin(raw);
  } catch (_err) {
    return "";
  }
}

export function resolveWebBaseUrl(player = null) {
  // The /rpg page is served by the FastDL sidecar itself — never by a static
  // download CDN. Resolution order (first hit wins):
  //   1. rpg.web.base_url from configs/reze/rpg.json — explicit operator
  //      override for NAT/WAN deployments: put the sidecar behind a reverse
  //      proxy and set base_url to its public HTTPS URL
  //      (e.g. https://fastdl.example.com). Leave empty for LAN auto-detect.
  //   2. The live FastDL origin (web_base_url.txt in the rpg_bridge dir),
  //      written by the running sidecar on startup and every /healthz.
  //   3. Loopback for players on the same machine as the game server.
  //   4. The sv_downloadurl origin ONLY when its host is private/loopback
  //      (i.e. the download URL is the sidecar itself). A public external
  //      CDN must never be returned for /rpg: it serves game files only and
  //      would 404 on /rpg.
  const fromCfg = String(cfg.get("rpg.web.base_url", "") || "").trim().replace(/\/+$/, "");
  if (fromCfg) return fromCfg;

  const liveOrigin = readLiveFastdlOrigin();
  if (liveOrigin) return liveOrigin;

  const dlOrigin = extractOrigin(reze.server.getCvarString("sv_downloadurl"));

  if (player && isLoopbackIp(player.ip)) {
    const port = extractPort(dlOrigin) || "8080";
    return `http://127.0.0.1:${port}`;
  }
  if (dlOrigin && isPrivateHost(originHost(dlOrigin))) return dlOrigin;
  return "http://127.0.0.1:8080";
}

// Sanitized snapshot handed to the web UI. NEVER includes account secrets
// (salt / passHash / tokenHashes) — only the public profile surface.
export function buildWebSnapshot(playerId) {
  const profile = profiles.getProfile(playerId);
  if (!profile) return null;
  ensureProfileShape(profile);
  const rs = canRespecNow(playerId);
  return {
    playerId,
    mapName: String(reze.server.mapName || ""),
    respec: {
      canRespecNow: rs.ok,
      reason: rs.reason,
      nodeCostAp: respecApCost(profile, "node"),
      fullCostAp: respecApCost(profile, "full"),
      freeUntilLevel: num(getRpgConfig().respec.free_until_level, 10),
    },
    profile: {
      profileId: profile.profileId,
      lastName: profile.lastName || "Player",
      playtimeSec: num(profile.playtimeSec, 0),
      accountLocked: profiles.isProfileLocked(profile),
      username: (profile.account && profile.account.username) || "",
      economy: {
        credits: num(profile.economy.credits, 0),
        xp: num(profile.economy.xp, 0),
        level: num(profile.economy.level, 1),
        nextLevelXp: typeof economy.getNextLevelXp === "function" ? economy.getNextLevelXp(playerId) : 100,
      },
      career: profile.career || {},
      featsUnlocked: (profile.featsUnlocked || []).slice(),
    },
    human: treeSnapshot(profile, "human"),
    zombie: treeSnapshot(profile, "zombie"),
    feats: getFeatDefs().map((f) => ({ ...f, progress: getFeatProgress(profile, f.id) })),
    leaderboard: {
      level: profiles.getLeaderboard("level", 10),
      escapes: profiles.getLeaderboard("escapes", 10),
      infects: profiles.getLeaderboard("infects", 10),
      bosses: profiles.getLeaderboard("bosses", 10),
      damage: profiles.getLeaderboard("damage", 10),
    },
  };
}

function writeSessionFile(sess, snapshot) {
  reze.server.writeFileAtomic(
    `${SESSIONS_DIR}/${sess.token}.json`,
    JSON.stringify({
      token: sess.token,
      playerId: sess.playerId,
      profileId: sess.profileId,
      expiresAt: sess.expiresAt,
      snapshot,
    }),
    false
  );
}

export function createWebSession(playerId) {
  const profile = profiles.getProfile(playerId);
  if (!profile) return null;
  ensureProfileShape(profile);
  const nowSec = Math.floor(Date.now() / 1000);

  // re-use a still-valid token for this (playerId, profileId) pair
  let token = null;
  for (const [t, s] of webSessions) {
    if (s.playerId === playerId && s.profileId === profile.profileId && s.expiresAt > nowSec) {
      token = t;
      break;
    }
  }
  if (!token) {
    token = randomHex(16); // 32 hex chars, CSPRNG when the binary provides it
  }
  const expiresAt = nowSec + SESSION_TTL_SEC;
  webSessions.set(token, { token, playerId, profileId: profile.profileId, expiresAt });

  const p = reze.players.byId(playerId);
  const snapshot = buildWebSnapshot(playerId);
  writeSessionFile({ token, playerId, profileId: profile.profileId, expiresAt }, snapshot);
  return { token, expiresAt, url: `${resolveWebBaseUrl(p)}/rpg?t=${token}`, snapshot };
}

function expireStaleWebSessions() {
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  for (const [t, s] of webSessions) {
    if (s.expiresAt <= nowSec) {
      webSessions.delete(t);
      reze.server.deleteFile(`${SESSIONS_DIR}/${t}.json`);
    }
  }

  // Sweep SESSIONS_DIR on disk: delete session files whose expiresAt has passed
  // so orphaned post-crash session files (never registered in webSessions) are cleaned
  let sessionFiles = [];
  try {
    sessionFiles = reze.server.listDir(SESSIONS_DIR) || [];
  } catch (_err) {
    sessionFiles = [];
  }
  for (const f of sessionFiles) {
    if (!f.endsWith(".json")) continue;
    const token = f.slice(0, -".json".length);
    if (webSessions.has(token)) continue; // live session — handled above
    let expired = true;
    try {
      const raw = reze.server.readFile(`${SESSIONS_DIR}/${f}`);
      if (raw !== null) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.expiresAt === "number" && parsed.expiresAt > nowSec) {
          expired = false;
        }
      }
    } catch (_err) {
      expired = true; // unreadable/corrupt orphan -> remove
    }
    if (expired) reze.server.deleteFile(`${SESSIONS_DIR}/${f}`);
  }

  // Sweep BRIDGE_DIR: delete res_*.json response files older than 30 s
  let bridgeFiles = [];
  try {
    bridgeFiles = reze.server.listDir(BRIDGE_DIR) || [];
  } catch (_err) {
    bridgeFiles = [];
  }
  const seenNow = new Set();
  for (const f of bridgeFiles) {
    if (!f.startsWith("res_") || !f.endsWith(".json")) continue;
    seenNow.add(f);
    const firstSeen = resSeenAt.get(f);
    if (firstSeen === undefined) {
      resSeenAt.set(f, nowMs);
    } else if (nowMs - firstSeen > 30000) {
      reze.server.deleteFile(`${BRIDGE_DIR}/${f}`);
      resSeenAt.delete(f);
    }
  }
  // clean resSeenAt entries when their files disappear
  for (const f of [...resSeenAt.keys()]) {
    if (!seenNow.has(f)) resSeenAt.delete(f);
  }
}

function cleanupWebSessionsForPlayer(playerId) {
  for (const [t, s] of webSessions) {
    if (s.playerId === playerId) {
      webSessions.delete(t);
      reze.server.deleteFile(`${SESSIONS_DIR}/${t}.json`);
    }
  }
}

function cleanupAllWebSessions() {
  for (const [t] of webSessions) {
    reze.server.deleteFile(`${SESSIONS_DIR}/${t}.json`);
  }
  webSessions.clear();
}

// MOTD launcher: opens the web Skill Tree in the player's MOTD window and
// falls back to the in-game keyboard menu when the web bridge is disabled.
export function openRpgMotd(playerId) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot) return false;
  if (!isRpgEnabled()) {
    p.chat("^4[ReZE RPG]^1 The RPG system is currently disabled.");
    return false;
  }
  if (Boolean(cfg.get("rpg.web.enabled", true)) && typeof p.showMotd === "function") {
    const sess = createWebSession(playerId);
    if (sess) {
      const rawUrl = String(sess.url || "");
      const safeUrl = escapeHtml(rawUrl); // HTML-escape &, ", <, > for MOTD embedding
      const jsUrl = JSON.stringify(rawUrl).replace(/</g, "\\u003c"); // JS-string safe
      const html =
        `<!doctype html><html><head><meta http-equiv="refresh" content="0;url=${safeUrl}">` +
        `<title>ReZE RPG</title></head>` +
        `<body style="background:#090c12;color:#f0c050;font-family:sans-serif;text-align:center;padding-top:40px">` +
        `<h3>Opening ReZE RPG Skill Tree...</h3>` +
        `<p><a style="color:#6cf" href="${safeUrl}">Click here if not redirected</a></p>` +
        `<p style="color:#8fa3c8;font-size:12px">${safeUrl}</p>` +
        `<script>window.location.replace(${jsUrl});</script></body></html>`;
      p.showMotd("ReZE RPG Skill Tree", html);
      p.chat("^4[ReZE RPG]^1 Opened Skill Tree window. Use ^3/rpgmenu^1 for keyboard fallback.");
      return true;
    }
  }
  return openRpgMenu(playerId, "root", 0);
}

// Polls the bridge directory for `req_<id>.json` files from the web UI,
// executes the action against the live session, and writes `res_<id>.json`.
export function pollWebBridge() {
  const tok = reze.perf.begin("rpg.pollWebBridge");
  try {
    const nowMs = Date.now();
    if (nowMs - lastSessionSweepMs > 5000) {
      lastSessionSweepMs = nowMs;
      expireStaleWebSessions();
    }

    // Idle throttle: with no live web sessions, only scan the bridge dir at
    // 1 Hz — crash-orphan request tokens still get an error response within
    // <=1s (< the 2.5s fastdl.py timeout). Active sessions keep full 10 Hz.
    pollIdleSubTick = (pollIdleSubTick + 1) % 10;
    if (webSessions.size === 0 && pollIdleSubTick !== 1) return;

    let entries = [];
    try {
      entries = reze.server.listDir(BRIDGE_DIR) || [];
    } catch (_err) {
      entries = [];
    }

    const reqRe = /^req_([a-zA-Z0-9_-]{8,48})\.json$/;
    for (const entry of entries) {
      const m = reqRe.exec(entry);
      if (!m) continue;
      const reqId = m[1];
      const reqPath = `${BRIDGE_DIR}/${entry}`;
      let raw = null;
      try {
        raw = reze.server.readFile(reqPath);
      } catch (_err) {
        raw = null;
      }
      reze.server.deleteFile(reqPath); // consume the request immediately
      if (raw == null) continue;

      let req = null;
      try {
        req = JSON.parse(raw);
      } catch (_err) {
        req = null;
      }
      const resPath = `${BRIDGE_DIR}/res_${reqId}.json`;
      if (!req || typeof req !== "object") {
        reze.server.writeFileAtomic(resPath, JSON.stringify({ ok: false, reason: "bad_request", snapshot: null }), false);
        continue;
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const sess = webSessions.get(String(req.token || ""));
      const slot = sess ? reze.players.byId(sess.playerId) : null;
      if (!sess || sess.expiresAt <= nowSec || !slot || !slot.connected) {
        reze.server.writeFileAtomic(
          resPath,
          JSON.stringify({ ok: false, reason: "invalid_or_expired_session", snapshot: null }),
          false
        );
        continue;
      }

      const action = String(req.action || "");
      const treeKey = String(req.treeKey || "human");
      const nodeId = String(req.nodeId || "");
      try {
        let res = { ok: false, reason: "unknown_action" };
        switch (action) {
          case "allocate":
          case "refund":
          case "respec": {
            // account-swap guard: the session must still point at the profile bound
            // to this slot, otherwise a swapped account could write to the wrong profile
            const curProf = profiles.getProfile(sess.playerId);
            if (!curProf || (sess.profileId && curProf.profileId !== sess.profileId)) {
              res = { ok: false, reason: "profile_mismatch" };
              break;
            }
            if (action === "allocate") res = allocateNode(sess.playerId, treeKey, nodeId);
            else if (action === "refund") res = refundNode(sess.playerId, treeKey, nodeId);
            else res = respecTree(sess.playerId, treeKey);
            break;
          }
          case "register": {
            const pl = reze.players.byId(sess.playerId);
            if (pl && pl.connected && !pl.bot && typeof profiles.registerAccount === "function") {
              res = profiles.registerAccount(sess.playerId, req.username, req.password);
            } else if (sess.profileId && typeof profiles.registerProfileAccount === "function") {
              // bot / synthetic test slot: register directly on the bound profile
              res = profiles.registerProfileAccount(sess.profileId, req.username, req.password);
            }
            break;
          }
          case "login": {
            const pl = reze.players.byId(sess.playerId);
            if (pl && pl.connected && !pl.bot && typeof profiles.loginAccount === "function") {
              res = profiles.loginAccount(sess.playerId, req.username, req.password);
              if (res && res.ok && res.profile && res.profile.profileId) sess.profileId = res.profile.profileId;
            } else if (typeof profiles.verifyAccountLogin === "function") {
              const v = profiles.verifyAccountLogin(req.username, req.password);
              res = v && v.ok ? { ok: true, reason: "logged in" } : { ok: false, reason: (v && v.reason) || "login_failed" };
              if (v && v.ok && v.profile && v.profile.profileId) sess.profileId = v.profile.profileId;
            }
            break;
          }
          case "refresh":
            res = { ok: true, reason: "refreshed" };
            break;
          default:
            res = { ok: false, reason: "unknown_action" };
            break;
        }

        sess.expiresAt = nowSec + SESSION_TTL_SEC;
        const snap = buildWebSnapshot(sess.playerId);
        writeSessionFile(sess, snap);
        reze.server.writeFileAtomic(
          resPath,
          JSON.stringify({ ok: Boolean(res && res.ok), reason: (res && res.reason) || "", snapshot: snap }),
          false
        );
      } catch (err) {
        reze.server.error(`[ReZE RPG] web bridge error (${reqId}): ${err}`);
        reze.server.writeFileAtomic(
          resPath,
          JSON.stringify({ ok: false, reason: "internal_error", snapshot: null }),
          false
        );
      }
    }
  } finally {
    reze.perf.end(tok);
  }
}

// ============================================================================
// Init: listeners, commands, menus
// ============================================================================

let initialized = false;

export function initRpg() {
  if (initialized) return;
  initialized = true;

  reloadRpgConfig();
  cfg.onReload(() => {
    reloadRpgConfig();
  });

  // Shop SP provider — guarded so this works even before shop.js exposes the hook
  if (typeof shop.setRpgSpProvider === "function") {
    shop.setRpgSpProvider(getTotalAvailableSp);
  }

  // External UI hook (e.g. web panel): print the player's bonuses in chat
  core.on("show_rpg_bonuses", (ev) => {
    if (ev && ev.playerId) printPlayerBonusesChat(ev.playerId);
  });

  // ---- career tracking -----------------------------------------------------
  core.on("damage_dealt", (ev) => {
    const attackerId = resolveId(ev.attackerId, ev.attacker);
    const victimId = resolveId(ev.victimId, ev.victim);
    if (victimId >= 1) lastDamageTakenAt.set(victimId, reze.server.gameTime);
    const profile = profiles.getProfile(attackerId);
    if (!profile) return;
    ensureProfileShape(profile);
    profile.career.totalDamage = num(profile.career.totalDamage, 0) + Math.max(0, num(ev.damage, 0));
  });

  core.on("player_killed_post", (ev) => {
    const attackerId = resolveId(ev.attackerId, ev.attacker);
    const profile = profiles.getProfile(attackerId);
    if (!profile) return;
    ensureProfileShape(profile);
    profile.career.kills = num(profile.career.kills, 0) + 1;
    if (ev.headshot) profile.career.headshots = num(profile.career.headshots, 0) + 1;
    evaluateFeats(attackerId);
  });

  core.on("assist", (ev) => {
    const assisterId = resolveId(ev.assisterId, ev.assister);
    const profile = profiles.getProfile(assisterId);
    if (!profile) return;
    ensureProfileShape(profile);
    profile.career.assists = num(profile.career.assists, 0) + 1;
  });

  core.on("infect_post", (ev) => {
    const attackerId = resolveId(ev.attackerId, ev.attacker);
    const victimId = resolveId(ev.victimId, ev.victim);
    if (victimId >= 1) applyPlayerRpgStats(victimId); // victim is now a zombie
    const profile = profiles.getProfile(attackerId);
    if (!profile) return;
    ensureProfileShape(profile);
    profile.career.infects = num(profile.career.infects, 0) + 1;
    const ri = (roundInfects.get(attackerId) || 0) + 1;
    roundInfects.set(attackerId, ri);
    if (ri > num(profile.career.bestRoundInfects, 0)) profile.career.bestRoundInfects = ri;
    evaluateFeats(attackerId);
  });

  core.on("round_start", () => {
    roundInfects.clear();
    for (const p of reze.players.all()) {
      if (p.connected) applyPlayerRpgStats(p.id);
    }
  });

  core.on("round_end", (ev) => {
    const reason = ev.reason;
    if (reason === core.WinReason.HUMANS_ESCAPED || reason === "humans_escaped") {
      const mapName = String(reze.server.mapName || "");
      for (const p of reze.players.alive()) {
        if (!core.isHuman(p.id)) continue;
        const profile = profiles.getProfile(p.id);
        if (!profile) continue;
        ensureProfileShape(profile);
        profile.career.escapes = num(profile.career.escapes, 0) + 1;
        if (!profile.career.mapEscapes || typeof profile.career.mapEscapes !== "object") profile.career.mapEscapes = {};
        profile.career.mapEscapes[mapName] = num(profile.career.mapEscapes[mapName], 0) + 1;
        evaluateFeats(p.id);
        profiles.saveProfileNow(profile);
      }
    }
    for (const p of reze.players.all()) {
      if (!p.connected || p.bot || p.hltv) continue;
      const profile = profiles.getLoadedProfile(p.id);
      if (profile) profiles.saveProfileNow(profile);
    }
  });

  core.on("boss_damage_post", (ev) => {
    const profile = profiles.getProfile(ev.attackerId);
    if (!profile) return;
    ensureProfileShape(profile);
    profile.career.bossDamage = num(profile.career.bossDamage, 0) + Math.max(0, num(ev.damage, 0));
  });

  core.on("boss_defeated_participants", (ev) => {
    for (const pid of ev.participants || []) {
      const profile = profiles.getProfile(pid);
      if (!profile) continue;
      ensureProfileShape(profile);
      profile.career.bossKills = num(profile.career.bossKills, 0) + 1;
      if (!profile.career.bossKillsByPreset || typeof profile.career.bossKillsByPreset !== "object") {
        profile.career.bossKillsByPreset = {};
      }
      const pk = String(ev.presetKey || "unknown");
      profile.career.bossKillsByPreset[pk] = num(profile.career.bossKillsByPreset[pk], 0) + 1;
      evaluateFeats(pid);
      profiles.saveProfileNow(profile);
    }
  });

  core.on("laser_survived", (ev) => {
    const profile = profiles.getProfile(ev.playerId);
    if (!profile) return;
    ensureProfileShape(profile);
    profile.career.laserSurvivals = num(profile.career.laserSurvivals, 0) + 1;
    evaluateFeats(ev.playerId);
  });

  core.on("materia_cast", (ev) => {
    const profile = profiles.getProfile(ev.playerId);
    if (!profile) return;
    ensureProfileShape(profile);
    profile.career.materiaCasts = num(profile.career.materiaCasts, 0) + 1;
    evaluateFeats(ev.playerId);
  });

  core.on("econ_level_up", (ev) => {
    const profile = profiles.getProfile(ev.playerId);
    if (!profile) return;
    ensureProfileShape(profile);
    const p = reze.players.byId(ev.playerId);
    if (p && p.connected && !p.bot) {
      p.chat(
        `^4[ReZE RPG]^1 Level ^4${ev.newLevel}^1! You have ^4${getAvailableSp(profile, "human")}^1 human SP and ` +
          `^4${getAvailableSp(profile, "zombie")}^1 zombie SP to spend. (/rpg)`
      );
    }
    evaluateFeats(ev.playerId);
    profiles.saveProfileNow(profile);
  });

  core.on("profile_loaded", (ev) => {
    if (ev && ev.playerId >= 1) {
      applyPlayerRpgStats(ev.playerId);
      evaluateFeats(ev.playerId);
    }
  });

  core.on("player_spawn_post", (ev) => {
    const id = ev && ev.id ? ev.id : resolveId(ev && ev.playerId, ev && ev.player);
    if (id >= 1) {
      applyPlayerRpgStats(id);
      grantSpawnArmor(id);
    }
  });

  core.on("humanize_post", (ev) => {
    if (ev && ev.id >= 1) {
      applyPlayerRpgStats(ev.id);
      if (ev.reason === core.HumanReason.SPAWN) grantSpawnArmor(ev.id);
    }
  });

  // ---- unique keystone perks ------------------------------------------------
  core.on("armor_absorbed", (ev) => {
    const pid = resolveId(ev.victimId, ev.victim);
    if (pid < 1 || !core.isHuman(pid)) return;
    const profile = profiles.getProfile(pid);
    if (!profile) return;
    const { perks } = combinedBonuses(profile);
    if (!perks.has("adrenaline_surge")) return;
    const now = reze.server.gameTime;
    let st = perkCooldowns.get(pid);
    if (!st) {
      st = { adrenalineReadyAt: 0 };
      perkCooldowns.set(pid, st);
    }
    if (now < st.adrenalineReadyAt) return;
    st.adrenalineReadyAt = now + 10.0;
    classes.addModifier(pid, classes.Stat.SPEED, "rpg_adrenaline", "ADD", 45, 2.5, 50);
  });

  core.on("boss_damage_pre", (ev) => {
    const profile = profiles.getProfile(ev.attackerId);
    if (!profile) return;
    const { stats } = combinedBonuses(profile);
    const bossDmg = num(stats.boss_dmg, 0);
    if (bossDmg > 0) {
      ev.damage = num(ev.damage, 0) * (1 + bossDmg);
    }
  });

  core.on("armor_drain_pre", (ev) => {
    const profile = profiles.getProfile(ev.attackerId);
    if (!profile) return;
    const { stats } = combinedBonuses(profile);
    const shred = num(stats.armor_shred, 0);
    if (shred > 0) {
      ev.drain = num(ev.drain, 0) * (1 + shred);
    }
  });

  core.on("materia_cd_calc", (ev) => {
    const profile = profiles.getProfile(ev.playerId);
    if (!profile) return;
    const red = num(combinedBonuses(profile).stats.materia_cd_red, 0);
    if (red > 0) {
      ev.effectiveCooldown = Math.max(2, num(ev.baseCooldown, 0) * (1 - Math.min(0.35, red)));
    }
  });

  const REWARD_EXCLUDED_REASONS = new Set(["purchase", "admin", "rpg_respec", "selftest"]);
  core.on("credits_change_pre", (ev) => {
    if (!ev || !(num(ev.delta, 0) > 0)) return;
    if (REWARD_EXCLUDED_REASONS.has(ev.reason)) return;
    const profile = profiles.getProfile(ev.playerId);
    if (!profile) return;
    const mult = num(combinedBonuses(profile).stats.ap_mult, 0);
    if (mult > 0) ev.delta = Math.floor(ev.delta * (1 + mult));
  });

  core.on("xp_change_pre", (ev) => {
    if (!ev || !(num(ev.delta, 0) > 0)) return;
    if (REWARD_EXCLUDED_REASONS.has(ev.reason)) return;
    const profile = profiles.getProfile(ev.playerId);
    if (!profile) return;
    const mult = num(combinedBonuses(profile).stats.xp_mult, 0);
    if (mult > 0) ev.delta = Math.floor(ev.delta * (1 + mult));
  });

  // regen_hps: 1 Hz heal for zombies out of combat for >= 4.0s
  core.on("tick_1hz", () => {
    const tok = reze.perf.begin("rpg.tick_1hz");
    try {
      const now = reze.server.gameTime;
      // Iterate slots directly (no players.alive() array alloc) and bail fast
      // on non-zombies before touching profiles/combinedBonuses.
      const maxPlayers = Math.min(reze.server.maxPlayers, 32);
      for (let id = 1; id <= maxPlayers; id++) {
        const p = reze.players.byId(id);
        if (!p || !p.connected || !p.alive || !core.isZombie(p.id)) continue;
        const profile = profiles.getProfile(p.id);
        if (!profile) continue;
        const { stats } = combinedBonuses(profile);
        const regen = num(stats.regen_hps, 0);
        if (regen <= 0) continue;
        if (now - num(lastDamageTakenAt.get(p.id), -1000) < 4.0) continue;
        p.health = Math.min(p.maxHealth, p.health + regen);
      }
    } finally {
      reze.perf.end(tok);
    }
  });

  // blood_rush + plague_lord on infection (attacker side)
  core.on("infect_post", (ev) => {
    const attackerId = resolveId(ev.attackerId, ev.attacker);
    if (attackerId < 1 || !core.isZombie(attackerId)) return;
    const profile = profiles.getProfile(attackerId);
    if (!profile) return;
    const { perks } = combinedBonuses(profile);
    if (perks.has("blood_rush")) {
      classes.addModifier(attackerId, classes.Stat.SPEED, "rpg_blood_rush", "ADD", 40, 3.5, 50);
      classes.addModifier(attackerId, classes.Stat.KNOCKBACK_TAKEN, "rpg_blood_rush", "MUL", 0.8, 3.5, 50);
    }
    if (perks.has("plague_lord")) {
      const ap = reze.players.byId(attackerId);
      if (!ap) return;
      for (const other of reze.players.alive()) {
        if (!core.isZombie(other.id) || other.id === attackerId) continue;
        const dx = other.origin.x - ap.origin.x;
        const dy = other.origin.y - ap.origin.y;
        const dz = other.origin.z - ap.origin.z;
        if (Math.sqrt(dx * dx + dy * dy + dz * dz) > 220) continue;
        other.health = Math.min(other.maxHealth, other.health + 150);
      }
    }
  });

  // ---- menus & commands ------------------------------------------------------
  core.on("open_rpg_menu", (ev) => {
    const pid = resolveId(ev && ev.playerId, ev && ev.player);
    if (pid >= 1) openRpgMotd(pid);
  });

  reze.on("client_command", (ev) => {
    const cmd = (ev.command || "").toLowerCase();
    if (cmd === "say" || cmd === "say_team") {
      const text = String(ev.args || "").trim().replace(/^"|"$/g, "").toLowerCase();
      if (text === "/rpg" || text === "!rpg" || text === "/tree" || text === "!tree") {
        openRpgMotd(ev.player.id);
        ev.cancel();
      } else if (text === "/rpgmenu" || text === "!rpgmenu") {
        openRpgMenu(ev.player.id, "root", 0);
        ev.cancel();
      } else if (text === "/feats" || text === "!feats") {
        openRpgMenu(ev.player.id, "feats", 0);
        ev.cancel();
      } else if (text === "/bonuses" || text === "!bonuses" || text === "/stats" || text === "!stats") {
        printPlayerBonusesChat(ev.player.id);
        ev.cancel();
      }
    }
  });

  // ---- web bridge polling + session lifecycle ---------------------------------
  reze.on("tick_10hz", pollWebBridge);
  reze.on("player_disconnect", (ev) => {
    if (ev && ev.playerId >= 1) cleanupWebSessionsForPlayer(ev.playerId);
  });
  reze.on("before_reload", () => {
    cleanupAllWebSessions();
  });

  function printSnapshotToConsole(args) {
    let pid = args && args.length > 0 ? parseInt(args[0], 10) : 0;
    if (!pid || !reze.players.byId(pid)) {
      const any = reze.players.all().find((p) => core.isHuman(p.id)) || reze.players.all()[0];
      pid = any ? any.id : 0;
    }
    if (!pid) {
      reze.server.print("[ReZE RPG] no players connected");
      return;
    }
    const snap = getRpgSnapshot(pid);
    if (!snap) {
      reze.server.print(`[ReZE RPG] no profile for player #${pid}`);
      return;
    }
    reze.server.print(
      `[ReZE RPG] snapshot player=#${pid} level=${snap.profile.economy.level} ` +
        `spH=${snap.human.sp} spZ=${snap.zombie.sp} allocH=${snap.human.allocated.length} allocZ=${snap.zombie.allocated.length} ` +
        `feats=${snap.profile.featsUnlocked.length}/${snap.feats.length}`
    );
    reze.server.print(JSON.stringify(snap));
  }

  reze.registerCommand("reze_rpg", (args) => printSnapshotToConsole(args));
  reze.registerCommand("reze_tree", (args) => printSnapshotToConsole(args));
}
