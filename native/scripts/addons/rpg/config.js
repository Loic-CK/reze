/**
 * RPG config, embedded defaults, normalization, and tree/profile shape helpers.
 */
import * as reze from "reze";
import * as cfg from "../../core/config.js";
import { FORBIDDEN_KEYS, isPlainObject } from "../../core/utils.js";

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

export function num(v, fallback = 0) {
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
          ? { hp_mult: 0.1, damage_dealt: 0.05 }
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

function warnRpg(message) {
  if (reze && reze.server && typeof reze.server.log === "function") {
    reze.server.log(`[ReZE RPG] WARNING: ${message}`);
  }
}

function cloneNode(node) {
  if (!isPlainObject(node)) return node;
  const copy = { ...node };
  if (Array.isArray(node.edges)) copy.edges = [...node.edges];
  if (isPlainObject(node.stats)) copy.stats = { ...node.stats };
  return copy;
}

function mergeNodePatch(node, patch) {
  const merged = cloneNode(node);
  for (const [k, v] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(k) || k === "id") continue;
    if (k === "stats" && isPlainObject(merged.stats) && isPlainObject(v)) {
      const nextStats = { ...merged.stats };
      for (const [sk, sv] of Object.entries(v)) {
        if (FORBIDDEN_KEYS.has(sk)) continue;
        nextStats[sk] = sv;
      }
      merged.stats = nextStats;
    } else if (Array.isArray(v)) {
      merged[k] = [...v];
    } else if (isPlainObject(v)) {
      merged[k] = { ...v };
    } else {
      merged[k] = v;
    }
  }
  return merged;
}

function applyNodeOverrides(humanNodes, zombieNodes, overrides) {
  if (!isPlainObject(overrides)) return;
  const byId = new Map();
  humanNodes.forEach((n, idx) => {
    if (n && typeof n.id === "string") byId.set(n.id, { list: humanNodes, idx });
  });
  zombieNodes.forEach((n, idx) => {
    if (n && typeof n.id === "string") byId.set(n.id, { list: zombieNodes, idx });
  });

  for (const [nodeId, patch] of Object.entries(overrides)) {
    if (FORBIDDEN_KEYS.has(nodeId)) continue;
    if (!isPlainObject(patch)) {
      warnRpg(`node_overrides['${nodeId}'] must be a plain object; ignored.`);
      continue;
    }
    const target = byId.get(nodeId);
    if (!target) {
      warnRpg(`node_overrides['${nodeId}'] did not match any node in human or zombie tree; ignored.`);
      continue;
    }
    target.list[target.idx] = mergeNodePatch(target.list[target.idx], patch);
  }
}

function applyFeatOverrides(feats, overrides) {
  if (!isPlainObject(overrides)) return;
  const byId = new Map();
  feats.forEach((f, idx) => {
    if (f && typeof f.id === "string") byId.set(f.id, idx);
  });

  for (const [featId, patch] of Object.entries(overrides)) {
    if (FORBIDDEN_KEYS.has(featId)) continue;
    if (!isPlainObject(patch)) {
      warnRpg(`feat_overrides['${featId}'] must be a plain object; ignored.`);
      continue;
    }
    const idx = byId.get(featId);
    if (idx === undefined) {
      warnRpg(`feat_overrides['${featId}'] did not match any feat; ignored.`);
      continue;
    }
    const merged = { ...feats[idx] };
    for (const [k, v] of Object.entries(patch)) {
      if (FORBIDDEN_KEYS.has(k) || k === "id") continue;
      merged[k] = v;
    }
    feats[idx] = merged;
  }
}

function makeTree(key, nodes) {
  const byId = new Map();
  for (const n of nodes) byId.set(n.id, n);
  let hubId = nodes.length > 0 ? nodes[0].id : `${key[0]}_start`;
  const hubNode = nodes.find((n) => n.kind === "hub") || byId.get(`${key[0]}_start`) || null;
  if (hubNode) {
    hubId = hubNode.id;
  } else {
    warnRpg(`Tree '${key}' is missing a hub node (expected kind="hub" or id="${key[0]}_start"); falling back to '${hubId}'.`);
  }
  return { key, hubId, nodes, byId };
}

export function reloadRpgConfig() {
  let dom = {};
  try {
    dom = cfg.getDomain("rpg") || {};
  } catch (_err) {
    dom = {};
  }
  const hasDomTrees =
    dom && typeof dom === "object" && dom.trees && Array.isArray(dom.trees.human) && dom.trees.human.length > 0 &&
    Array.isArray(dom.trees.zombie) && dom.trees.zombie.length > 0;

  const humanNodes = (hasDomTrees ? dom.trees.human : buildFallbackTree("human")).map(cloneNode);
  const zombieNodes = (hasDomTrees ? dom.trees.zombie : buildFallbackTree("zombie")).map(cloneNode);
  const feats = (Array.isArray(dom.feats) && dom.feats.length > 0 ? dom.feats : buildFallbackFeats()).map((f) => (
    isPlainObject(f) ? { ...f } : f
  ));

  if (dom && typeof dom === "object") {
    if (dom.node_overrides !== undefined) applyNodeOverrides(humanNodes, zombieNodes, dom.node_overrides);
    if (dom.feat_overrides !== undefined) applyFeatOverrides(feats, dom.feat_overrides);
  }

  rpgConfig = {
    enabled: dom.enabled !== undefined ? Boolean(dom.enabled) : true,
    sp_per_level: Math.max(1, num(dom.sp_per_level, 1)),
    feat_bonus_sp: Math.max(0, num(dom.feat_bonus_sp, 1)),
    respec: { ...DEFAULT_RESPEC, ...(dom.respec && typeof dom.respec === "object" ? dom.respec : {}) },
    caps: { ...DEFAULT_CAPS, ...(dom.caps && typeof dom.caps === "object" ? dom.caps : {}) },
    feats,
    trees: {
      human: humanNodes,
      zombie: zombieNodes,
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

export function allocKeyFor(treeKey) {
  return treeKey === "zombie" ? "zombieAllocated" : "humanAllocated";
}

export function normalizeTreeKey(treeKey) {
  const k = String(treeKey || "").toLowerCase();
  return k === "zombie" || k === "z" ? "zombie" : "human";
}

export function resolveId(primary, fallback = 0) {
  const pick = (v) => {
    if (typeof v === "number") return Number.isInteger(v) ? v : 0;
    if (v && typeof v === "object" && typeof v.id === "number") return v.id;
    return 0;
  };
  return pick(primary) || pick(fallback) || 0;
}

export function getTree(treeKey) {
  const key = normalizeTreeKey(treeKey);
  if (!treeCache[key]) treeCache[key] = makeTree(key, getRpgConfig().trees[key]);
  return treeCache[key];
}

export function getFeatDefs() {
  return getRpgConfig().feats;
}

export function nodeCost(node) {
  if (!node || node.kind === "hub") return 0;
  // Honor an explicit `cost: 0` (free node); only missing/invalid costs fall
  // back to the default of 1.
  if (node.cost === undefined || node.cost === null) return 1;
  return Math.max(0, num(node.cost, 1));
}
