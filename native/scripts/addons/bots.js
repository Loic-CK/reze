/**
 * ReZE Native — Autonomous Zombie Escape Bot Planner (`addons/bots.js`)
 *
 * Phase 1: Native Bot Core & Playable MVP
 * - Auto-fills server to `target_total` (default 15 = real_players + bots),
 *   gracefully removing bots as real players join (dead -> trailing -> alive).
 * - Defers automatically if an external bot plugin (e.g. YaPB) is active and
 *   `defer_to_external_bots` is enabled (unless explicit `reze_bot_quota` is set).
 * - Assigns skill tiers (`casual` | `regular` | `veteran`), human archetypes
 *   (`runner` | `defender` | `flex`), and zombie archetypes
 *   (`rusher` | `flanker` | `tank`).
 * - Staggered 10 Hz tactical evaluation (4-6 bots per tick -> ~2.5-4 Hz/bot)
 *   driving the 60 Hz C++ `reze.bots` motor with laser dodging, boss kiting,
 *   anti-boost-griefing, grenade throws, defend holds, and melee/knockback play.
 * - 1 Hz real-player round-skip guard (`round_skip.grace_seconds`, default 2.5s):
 *   skips bot-only rounds when all real players are dead and none are pending
 *   zombie respawn, while never skipping while a real zombie is alive/respawning.
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as classes from "../modules/classes.js";
import * as director from "../modules/director.js";
import * as mapprofile from "../modules/mapprofile.js";
import * as weapons from "./weapons.js";
import * as bosses from "./bosses.js";

const CSW_HEGRENADE = 4;
const CSW_FLASHBANG = 25;
const FL_ONGROUND = 1 << 9;
const MAX_SLOTS = 32;
const PLANNER_BATCH_SIZE = 5;

const SKILL_PROFILES = Object.freeze({
  casual: Object.freeze({
    reactionSec: 0.30,
    maxTurnRateDeg: 210,
    aimSmoothness: 8.5,
    aimNoiseDeg: 2.4,
    burstDurationSec: 0.45,
    burstPauseSec: 0.22,
    allowDoubleJump: true,
    allowCrouchOnKb: false,
    allowKnifeSprint: true,
    laserDodgeRate: 0.60,
  }),
  regular: Object.freeze({
    reactionSec: 0.20,
    maxTurnRateDeg: 320,
    aimSmoothness: 12.0,
    aimNoiseDeg: 1.3,
    burstDurationSec: 0.55,
    burstPauseSec: 0.14,
    allowDoubleJump: true,
    allowCrouchOnKb: true,
    allowKnifeSprint: true,
    laserDodgeRate: 0.80,
  }),
  veteran: Object.freeze({
    reactionSec: 0.13,
    maxTurnRateDeg: 440,
    aimSmoothness: 16.5,
    aimNoiseDeg: 0.6,
    burstDurationSec: 0.65,
    burstPauseSec: 0.10,
    allowDoubleJump: true,
    allowCrouchOnKb: true,
    allowKnifeSprint: true,
    laserDodgeRate: 0.92,
  }),
});

const HUMAN_LOADOUTS = Object.freeze({
  runner: Object.freeze({
    primaryKeys: ["p90", "mp5", "m4a1", "famas"],
    secondaryKeys: ["deagle", "usp", "fiveseven"],
  }),
  defender: Object.freeze({
    primaryKeys: ["m249", "p90", "xm1014", "m3"],
    secondaryKeys: ["deagle", "elite"],
  }),
  flex: Object.freeze({
    primaryKeys: ["p90", "m4a1", "ak47", "aug"],
    secondaryKeys: ["deagle", "usp", "glock18"],
  }),
});

const DEFAULT_NAMES = [
  "Vanguard", "Cipher", "Kestrel", "Rook", "Specter", "Pulse",
  "Nova", "Beacon", "Warden", "Sable", "Drift", "Talon",
  "Orion", "Helix", "Jolt", "Flint", "Echo", "Aegis",
  "Strider", "Volt", "Brimstone", "Maverick", "Cobalt", "Vector",
];

let initialized = false;

let botCfg = {
  enabled: true,
  deferToExternalBots: true,
  targetTotal: 15,
  minBots: 0,
  maxBots: 24,
  joinDelaySec: 1.0,
  kickPreferDead: true,
  roundSkipEnabled: true,
  roundSkipGraceSec: 2.5,
  skills: { casual: 0.25, regular: 0.50, veteran: 0.25 },
  humanArchetypes: { runner: 0.35, defender: 0.45, flex: 0.20 },
  zombieArchetypes: { rusher: 0.45, flanker: 0.35, tank: 0.20 },
  names: DEFAULT_NAMES.slice(),
};

// Runtime overrides & state
let quotaOverride = -1; // -1 = auto-fill to targetTotal
let targetTotalOverride = -1;
let lastJoinTime = -10.0;
let plannerCursor = 1;
let roundSkipStartAt = 0;
let roundSkipFired = false;
let nameCursor = 0;

// Cached map waypoints for Phase 1 objective progression
let mapObjectives = [];
let mapSpawns = [];

// Per-slot metadata for managed bots (1..32)
const botMeta = Array.from({ length: MAX_SLOTS + 1 }, () => null);
const laserDodgeDecisions = new Map(); // `${id}:${laserId}` -> "dodge" | "miss"

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function hasBotsApi() {
  return Boolean(reze.bots && typeof reze.bots.create === "function");
}

function isYapbLoaded() {
  const ybQuota = (reze.server.getCvarString("yb_quota") || "").trim();
  const ybVer = (reze.server.getCvarString("yapb_version") || "").trim();
  return ybQuota !== "" || ybVer !== "";
}

export function shouldDeferToExternalBots(
  realInGame,
  unmanagedBots,
  yapbLoaded = isYapbLoaded(),
  ybQuotaVal = Number((reze.server.getCvarString("yb_quota") || "").trim())
) {
  if (!botCfg.deferToExternalBots) return false;
  if (unmanagedBots > 0) return true;
  if (!yapbLoaded) return false;
  if (Number.isFinite(ybQuotaVal) && ybQuotaVal > 0) return true;
  return realInGame === 0;
}

function getPopulationCounts() {
  const managedIds = hasBotsApi() ? reze.bots.list() : [];
  const managedSet = new Set(managedIds);
  let realInGame = 0;
  let unmanagedBots = 0;
  for (const p of reze.players.all()) {
    if (p.hltv) continue;
    if (p.bot) {
      if (!managedSet.has(p.id)) unmanagedBots += 1;
    } else {
      realInGame += 1;
    }
  }
  return { managedIds, realInGame, unmanagedBots };
}

function loadBotsConfig() {
  const dom = cfg.getDomain("bots") || {};
  const fill = dom.fill && typeof dom.fill === "object" ? dom.fill : {};
  const rs = dom.round_skip && typeof dom.round_skip === "object" ? dom.round_skip : {};
  const sk = dom.skills && typeof dom.skills === "object" ? dom.skills : {};
  const arch = dom.archetypes && typeof dom.archetypes === "object" ? dom.archetypes : {};
  const hArch = arch.human && typeof arch.human === "object" ? arch.human : {};
  const zArch = arch.zombie && typeof arch.zombie === "object" ? arch.zombie : {};

  botCfg = {
    enabled: Boolean(cfg.get("bots.enabled", dom.enabled ?? true)),
    deferToExternalBots: Boolean(cfg.get("bots.defer_to_external_bots", dom.defer_to_external_bots ?? true)),
    targetTotal: clamp(Number(cfg.get("bots.fill.target_total", fill.target_total ?? 15)), 0, 32),
    minBots: clamp(Number(cfg.get("bots.fill.min_bots", fill.min_bots ?? 0)), 0, 32),
    maxBots: clamp(Number(cfg.get("bots.fill.max_bots", fill.max_bots ?? 24)), 0, 32),
    joinDelaySec: Math.max(0.1, Number(cfg.get("bots.fill.join_delay_sec", fill.join_delay_sec ?? 1.0))),
    kickPreferDead: Boolean(cfg.get("bots.fill.kick_prefer_dead", fill.kick_prefer_dead ?? true)),
    roundSkipEnabled: Boolean(cfg.get("bots.round_skip.enabled", rs.enabled ?? true)),
    roundSkipGraceSec: Math.max(0.5, Number(cfg.get("bots.round_skip.grace_seconds", rs.grace_seconds ?? 2.5))),
    skills: {
      casual: Math.max(0, Number(sk.casual ?? 0.25)),
      regular: Math.max(0, Number(sk.regular ?? 0.50)),
      veteran: Math.max(0, Number(sk.veteran ?? 0.25)),
    },
    humanArchetypes: {
      runner: Math.max(0, Number(hArch.runner ?? 0.35)),
      defender: Math.max(0, Number(hArch.defender ?? 0.45)),
      flex: Math.max(0, Number(hArch.flex ?? 0.20)),
    },
    zombieArchetypes: {
      rusher: Math.max(0, Number(zArch.rusher ?? 0.45)),
      flanker: Math.max(0, Number(zArch.flanker ?? 0.35)),
      tank: Math.max(0, Number(zArch.tank ?? 0.20)),
    },
    names: Array.isArray(dom.names) && dom.names.length > 0
      ? dom.names.map((n) => String(n).trim()).filter(Boolean)
      : DEFAULT_NAMES.slice(),
  };
  if (botCfg.maxBots < botCfg.minBots) {
    botCfg.maxBots = botCfg.minBots;
  }
}

function saveHotReloadState() {
  const metas = {};
  for (let id = 1; id <= MAX_SLOTS; id++) {
    if (botMeta[id]) {
      metas[id] = botMeta[id];
    }
  }
  reze.state.set("bots.runtime", {
    quotaOverride,
    targetTotalOverride,
    nameCursor,
    metas,
  });
}

function restoreHotReloadState() {
  const saved = reze.state.get("bots.runtime");
  if (typeof reze.state.del === "function") reze.state.del("bots.runtime");
  if (!saved || typeof saved !== "object") return;

  if (Number.isInteger(saved.quotaOverride)) quotaOverride = saved.quotaOverride;
  if (Number.isInteger(saved.targetTotalOverride)) targetTotalOverride = saved.targetTotalOverride;
  if (Number.isInteger(saved.nameCursor)) nameCursor = saved.nameCursor;

  if (saved.metas && typeof saved.metas === "object" && hasBotsApi()) {
    for (const id of reze.bots.list()) {
      const m = saved.metas[id];
      if (m && typeof m === "object") {
        botMeta[id] = m;
      } else {
        botMeta[id] = createDefaultMeta();
      }
      const tier = SKILL_PROFILES[botMeta[id].tier] || SKILL_PROFILES.regular;
      reze.bots.setProfile(id, tier);
    }
  }
}

function pickWeighted(weights, fallbackKey) {
  const entries = Object.entries(weights || {});
  let total = 0;
  for (const [, w] of entries) {
    if (Number.isFinite(w) && w > 0) total += w;
  }
  if (total <= 0) return fallbackKey;
  let r = Math.random() * total;
  for (const [k, w] of entries) {
    if (!Number.isFinite(w) || w <= 0) continue;
    r -= w;
    if (r <= 0) return k;
  }
  return fallbackKey;
}

function createDefaultMeta(tierOverride = "") {
  const tier = tierOverride && SKILL_PROFILES[tierOverride]
    ? tierOverride
    : pickWeighted(botCfg.skills, "regular");
  const humanArch = pickWeighted(botCfg.humanArchetypes, "defender");
  const zombieArch = pickWeighted(botCfg.zombieArchetypes, "rusher");
  return {
    tier,
    humanArch,
    zombieArch,
    flankSign: Math.random() < 0.5 ? 1 : -1,
    roamTarget: null,
    roamUntil: 0,
    lastNadeAt: -10.0,
    nextCheckAt: 0,
  };
}

function pickBotName() {
  const activeNames = new Set();
  for (const p of reze.players.all()) {
    activeNames.add(String(p.name || "").toLowerCase());
  }
  const pool = botCfg.names.length > 0 ? botCfg.names : DEFAULT_NAMES;
  for (let i = 0; i < pool.length; i++) {
    const idx = (nameCursor + i) % pool.length;
    const candidate = pool[idx];
    if (!activeNames.has(candidate.toLowerCase())) {
      nameCursor = (idx + 1) % pool.length;
      return candidate;
    }
  }
  nameCursor = (nameCursor + 1) % pool.length;
  const suffix = Math.floor(10 + Math.random() * 89);
  return `${pool[nameCursor].slice(0, 14)}_${suffix}`;
}

function cacheMapNavigationHints() {
  mapObjectives = [];
  mapSpawns = [];
  const prof = mapprofile.ensureProfile();
  if (prof && Array.isArray(prof.stages)) {
    for (const st of prof.stages) {
      if (st && st.position) {
        mapObjectives.push({
          position: { ...st.position },
          targetname: st.targetname || "",
          classname: st.classname || "",
          isEscape: Boolean(st.isEscape),
          order: Number(st.order || 0),
        });
      }
    }
    mapObjectives.sort((a, b) => a.order - b.order);
  }
  const bspData = reze.bsp.getMapData();
  if (bspData && bspData.valid && Array.isArray(bspData.entities)) {
    for (const ent of bspData.entities) {
      if (ent.classname === "info_player_start" || ent.classname === "info_player_deathmatch") {
        mapSpawns.push({ ...ent.origin });
      }
    }
  }
}

function applyZombieClassForBot(id, meta) {
  if (!meta) return;
  const key = meta.zombieArch === "tank"
    ? "zm_heavy"
    : meta.zombieArch === "rusher"
      ? "zm_fast"
      : "zm_classic";
  const cls = classes.findClass(key);
  if (cls) {
    classes.setNextClass(id, core.Team.ZOMBIE, cls.id);
  }
}

export function addBot(team = reze.CsTeam.CT, tier = "") {
  if (!hasBotsApi()) return 0;
  const meta = createDefaultMeta(String(tier || "").toLowerCase());
  const profile = SKILL_PROFILES[meta.tier] || SKILL_PROFILES.regular;
  const name = pickBotName();

  const st = core.getState();
  const canRespawnNow =
    st === core.State.WAITING ||
    st === core.State.WARMUP ||
    st === core.State.COUNTDOWN;

  const id = reze.bots.create(name, {
    team,
    respawn: canRespawnNow,
    profile,
  });
  if (id > 0) {
    botMeta[id] = meta;
    applyZombieClassForBot(id, meta);
  }
  return id;
}

export function kickBots(selector = "all", reason = "Removed") {
  if (!hasBotsApi()) return 0;
  const sel = String(selector || "all").trim().toLowerCase();
  let kicked = 0;

  for (const id of reze.bots.list()) {
    const p = reze.players.byId(id);
    const matches =
      sel === "all" ||
      String(id) === sel ||
      (p && String(p.name || "").toLowerCase().includes(sel));
    if (matches) {
      if (reze.bots.kick(id, reason)) {
        botMeta[id] = null;
        kicked += 1;
      }
      if (sel !== "all" && String(id) === sel) break;
    }
  }
  return kicked;
}

function pickBotToRemove(managedIds, objectivePos) {
  if (managedIds.length === 0) return 0;

  let bestId = managedIds[managedIds.length - 1];
  let bestScore = -1e9;

  for (const id of managedIds) {
    const p = reze.players.byId(id);
    if (!p || !p.connected) {
      return id;
    }
    let score = 0;
    if (!p.alive) {
      score += botCfg.kickPreferDead ? 100000 : 1000;
    }
    if (p.team === reze.CsTeam.Spectator || p.team === reze.CsTeam.Unassigned) {
      score += 50000;
    }
    if (objectivePos && p.alive) {
      score += reze.vec.distance(p.origin, objectivePos) * 0.1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestId = id;
    }
  }
  return bestId;
}

function getCurrentObjectivePoint() {
  if (mapObjectives.length === 0) return null;
  const stageIdx = Math.max(0, Math.min(mapObjectives.length - 1, director.getStage() - 1));
  return mapObjectives[stageIdx] || mapObjectives[mapObjectives.length - 1];
}

function reconcilePopulation(now) {
  if (!botCfg.enabled || !hasBotsApi()) return;

  const { managedIds, realInGame, unmanagedBots } = getPopulationCounts();
  const hasExplicitQuota = quotaOverride >= 0;
  if (!hasExplicitQuota && shouldDeferToExternalBots(realInGame, unmanagedBots)) {
    return;
  }

  const currentBots = managedIds.length;
  const maxAllowedBySlots = Math.max(0, reze.server.maxPlayers - realInGame - unmanagedBots - 1);

  let desiredBots = 0;
  if (hasExplicitQuota) {
    desiredBots = clamp(quotaOverride, 0, Math.min(32, maxAllowedBySlots));
  } else {
    const targetTotal = targetTotalOverride >= 0 ? targetTotalOverride : botCfg.targetTotal;
    const rawNeeded = Math.max(0, targetTotal - realInGame - unmanagedBots);
    desiredBots = clamp(rawNeeded, botCfg.minBots, Math.min(botCfg.maxBots, maxAllowedBySlots));
  }

  if (currentBots < desiredBots) {
    if (now - lastJoinTime >= botCfg.joinDelaySec) {
      const id = addBot(reze.CsTeam.CT);
      if (id > 0) {
        lastJoinTime = now;
      }
    }
  } else if (currentBots > desiredBots) {
    const obj = getCurrentObjectivePoint();
    const victimId = pickBotToRemove(managedIds, obj ? obj.position : null);
    if (victimId > 0) {
      reze.bots.kick(victimId, "Making room for players");
      botMeta[victimId] = null;
    }
  }
}

function canFireAntiBoostCheck(botOrigin, zombiePlayer, aliveHumans) {
  const zVel = zombiePlayer.velocity;
  const airborne = (zombiePlayer.flags & FL_ONGROUND) === 0 && zVel.z > 20;
  if (!airborne) return true;

  const bulletDir = reze.vec.normalize(reze.vec.sub(zombiePlayer.origin, botOrigin));
  for (const h of aliveHumans) {
    if (h.id === zombiePlayer.id) continue;
    if (h.origin.z > zombiePlayer.origin.z + 36) {
      const toHuman = reze.vec.normalize(reze.vec.sub(h.origin, zombiePlayer.origin));
      if (reze.vec.dot(bulletDir, toHuman) > 0.65) {
        return false; // Hold fire briefly to avoid knockback-boosting zombie onto human platform
      }
    }
  }
  return true;
}

function evaluateSweptLaserAvoidance(id, p, tier, activeLasers) {
  if (!activeLasers || activeLasers.length === 0) return null;
  const dodgeRate = tier.laserDodgeRate ?? 0.80;
  const pOrigin = p.origin;

  for (const l of activeLasers) {
    // Check if laser is near player horizontally
    const midX = (l.curA.x + l.curB.x) * 0.5;
    const midY = (l.curA.y + l.curB.y) * 0.5;
    const midZ = (l.curA.z + l.curB.z) * 0.5;
    const dx = pOrigin.x - midX;
    const dy = pOrigin.y - midY;
    const distXY = Math.hypot(dx, dy);
    if (distXY > 260) continue;

    // Check if beam is sweeping toward or across player
    const key = `${id}:${l.id}`;
    let decision = laserDodgeDecisions.get(key);
    if (!decision) {
      decision = Math.random() <= dodgeRate ? "dodge" : "miss";
      laserDodgeDecisions.set(key, decision);
      if (laserDodgeDecisions.size > 512) {
        laserDodgeDecisions.clear();
      }
    }
    if (decision !== "dodge") continue;

    const relZ = midZ - pOrigin.z;
    if (relZ >= -24 && relZ <= 10) {
      return { jump: true, crouch: false };
    }
    if (relZ > 10 && relZ <= 42) {
      return { jump: false, crouch: true };
    }
  }
  return null;
}

function pickRoamPoint(botOrigin, meta, now) {
  if (meta.roamTarget && now < meta.roamUntil && reze.vec.distance(botOrigin, meta.roamTarget) > 64) {
    return meta.roamTarget;
  }
  if (mapSpawns.length > 1) {
    const sp = mapSpawns[Math.floor(Math.random() * mapSpawns.length)];
    if (reze.vec.distance(botOrigin, sp) > 96) {
      meta.roamTarget = sp;
      meta.roamUntil = now + 6.0;
      return sp;
    }
  }
  const ang = Math.random() * Math.PI * 2;
  const cand = {
    x: botOrigin.x + Math.cos(ang) * 320,
    y: botOrigin.y + Math.sin(ang) * 320,
    z: botOrigin.z,
  };
  meta.roamTarget = cand;
  meta.roamUntil = now + 3.5;
  return cand;
}

function buildWorldSnapshot() {
  const aliveHumans = [];
  const aliveZombies = [];
  for (const p of reze.players.alive()) {
    if (core.isHuman(p.id)) aliveHumans.push(p);
    else if (core.isZombie(p.id)) aliveZombies.push(p);
  }

  const activeBossList = [];
  for (const b of bosses.getActiveBosses()) {
    if (b && b.state === "active" && b.entId > 0) {
      const e = reze.entities.byId(b.entId);
      if (e && e.valid) {
        activeBossList.push({ entId: b.entId, origin: e.origin, hp: b.curHp || e.health });
      }
    }
  }
  const dirBoss = director.getBossState();
  if (dirBoss && dirBoss.active && dirBoss.ent > 0) {
    const e = reze.entities.byId(dirBoss.ent);
    if (e && e.valid) {
      activeBossList.push({ entId: dirBoss.ent, origin: e.origin, hp: dirBoss.hp });
    }
  }

  const activeLasers =
    reze.lasers && typeof reze.lasers.list === "function" ? reze.lasers.list() : [];
  const defend = director.getDefendState();
  const obj = getCurrentObjectivePoint();

  return { aliveHumans, aliveZombies, activeBossList, activeLasers, defend, obj };
}

function findNearestEntity(origin, list) {
  let best = null;
  let bestDist = 1e9;
  for (const item of list) {
    const d = reze.vec.distance(origin, item.origin);
    if (d < bestDist) {
      bestDist = d;
      best = item;
    }
  }
  return { item: best, dist: bestDist };
}

function planHumanBot(id, p, meta, tier, now, snap) {
  const cmd = {
    mode: "idle",
    hasMoveGoal: false,
    hasAimTarget: false,
    targetEnt: 0,
    fire: false,
    altFire: false,
    crouch: false,
    jump: false,
    doubleJump: false,
    use: false,
    reload: false,
    sprintKnifeAllowed: true,
    crouchOnKnockback: false,
    weaponPref: "auto",
    grenadeClass: "",
  };

  // 1. Immediate laser survival
  const laserAvoid = evaluateSweptLaserAvoidance(id, p, tier, snap.activeLasers);
  if (laserAvoid) {
    cmd.jump = laserAvoid.jump;
    cmd.crouch = laserAvoid.crouch;
    if (laserAvoid.jump && meta.tier === "veteran") {
      cmd.doubleJump = true;
    }
  }

  // 2. Nearest zombie threat check
  const { item: nearZm, dist: zmDist } = findNearestEntity(p.origin, snap.aliveZombies);
  const threatRange =
    meta.humanArch === "defender" ? 860 : meta.humanArch === "flex" ? 680 : 500;

  if (nearZm && zmDist <= threatRange) {
    cmd.targetEnt = nearZm.id;
    cmd.hasAimTarget = true;
    cmd.aimTarget = nearZm.origin;
    cmd.sprintKnifeAllowed = false;

    const allowFire =
      meta.tier === "casual" || canFireAntiBoostCheck(p.origin, nearZm, snap.aliveHumans);

    // Occasional grenade throw into clustered/close zombies
    if (
      allowFire &&
      zmDist >= 180 &&
      zmDist <= 560 &&
      now - meta.lastNadeAt >= 10.0 &&
      meta.tier !== "casual"
    ) {
      const hasFlash = p.getBpAmmo(CSW_FLASHBANG) > 0 || p.hasItem("weapon_flashbang");
      const hasHe = p.getBpAmmo(CSW_HEGRENADE) > 0 || p.hasItem("weapon_hegrenade");
      if (hasFlash) {
        cmd.weaponPref = "grenade";
        cmd.grenadeClass = "weapon_flashbang";
        cmd.fire = true;
        meta.lastNadeAt = now;
      } else if (hasHe) {
        cmd.weaponPref = "grenade";
        cmd.grenadeClass = "weapon_hegrenade";
        cmd.fire = true;
        meta.lastNadeAt = now;
      }
    }

    if (cmd.weaponPref === "auto") {
      cmd.weaponPref = "primary";
      cmd.fire = allowFire;
    }

    // Backpedal toward objective or away from zombie
    if (snap.obj && reze.vec.distance(p.origin, snap.obj.position) > 96) {
      cmd.mode = "backpedal_shoot";
      cmd.moveGoal = snap.obj.position;
      cmd.hasMoveGoal = true;
    } else if (zmDist < 360) {
      const away = reze.vec.normalize(reze.vec.sub(p.origin, nearZm.origin));
      cmd.mode = "backpedal_shoot";
      cmd.moveGoal = reze.vec.add(p.origin, reze.vec.scale(away, 260));
      cmd.hasMoveGoal = true;
    } else {
      cmd.mode = "hold";
    }
    return cmd;
  }

  // 3. Active boss fight (kite & DPS)
  if (snap.activeBossList.length > 0) {
    const { item: boss, dist: bossDist } = findNearestEntity(p.origin, snap.activeBossList);
    if (boss && bossDist <= 1400) {
      cmd.targetEnt = boss.entId;
      cmd.hasAimTarget = true;
      cmd.aimTarget = boss.origin;
      cmd.weaponPref = "primary";
      cmd.sprintKnifeAllowed = false;
      cmd.fire = true;

      if (bossDist < 340) {
        const away = reze.vec.normalize(reze.vec.sub(p.origin, boss.origin));
        cmd.mode = "backpedal_shoot";
        cmd.moveGoal = reze.vec.add(p.origin, reze.vec.scale(away, 260));
        cmd.hasMoveGoal = true;
      } else if (bossDist > 620) {
        cmd.mode = "run_to";
        cmd.moveGoal = boss.origin;
        cmd.hasMoveGoal = true;
      } else {
        cmd.mode = "hold";
      }
      return cmd;
    }
  }

  // 4. Objective / pack / frontier progression
  if (snap.obj) {
    const objDist = reze.vec.distance(p.origin, snap.obj.position);
    if (objDist > 85) {
      cmd.mode = "run_to";
      cmd.moveGoal = snap.obj.position;
      cmd.hasMoveGoal = true;
      cmd.sprintKnifeAllowed = true;
      if (snap.obj.classname === "func_button" && objDist < 120) {
        cmd.use = true;
        cmd.hasAimTarget = true;
        cmd.aimTarget = snap.obj.position;
      }
      return cmd;
    }
    if (snap.obj.classname === "func_button") {
      cmd.mode = "hold";
      cmd.use = true;
      cmd.hasAimTarget = true;
      cmd.aimTarget = snap.obj.position;
      return cmd;
    }
  }

  // Hold during defend countdown if no further objective
  if (snap.defend && snap.defend.active) {
    cmd.mode = "hold";
    cmd.weaponPref = "primary";
    cmd.sprintKnifeAllowed = false;
    return cmd;
  }

  // Roam fallback (e.g., de_dust2 or post-objective waiting)
  cmd.mode = "run_to";
  cmd.moveGoal = pickRoamPoint(p.origin, meta, now);
  cmd.hasMoveGoal = true;
  cmd.sprintKnifeAllowed = true;
  return cmd;
}

function planZombieBot(id, p, meta, tier, now, snap) {
  const cmd = {
    mode: "idle",
    hasMoveGoal: false,
    hasAimTarget: false,
    targetEnt: 0,
    fire: false,
    altFire: false,
    crouch: false,
    jump: false,
    doubleJump: false,
    use: false,
    reload: false,
    sprintKnifeAllowed: true,
    crouchOnKnockback: meta.tier !== "casual",
    weaponPref: "knife",
    grenadeClass: "",
  };

  if (core.isFirstZombieFrozen(id)) {
    cmd.mode = "hold";
    return cmd;
  }

  const laserAvoid = evaluateSweptLaserAvoidance(id, p, tier, snap.activeLasers);
  if (laserAvoid) {
    cmd.jump = laserAvoid.jump;
    cmd.crouch = laserAvoid.crouch;
  }

  const { item: nearHuman, dist: hDist } = findNearestEntity(p.origin, snap.aliveHumans);
  if (!nearHuman) {
    cmd.mode = "run_to";
    cmd.moveGoal = pickRoamPoint(p.origin, meta, now);
    cmd.hasMoveGoal = true;
    return cmd;
  }

  let goal = nearHuman.origin;
  if (meta.zombieArch === "flanker" && hDist > 260) {
    const dir = reze.vec.normalize(reze.vec.sub(nearHuman.origin, p.origin));
    const perp = { x: -dir.y * meta.flankSign, y: dir.x * meta.flankSign, z: 0 };
    goal = reze.vec.add(nearHuman.origin, reze.vec.scale(perp, 110));
  }

  cmd.mode = "run_to";
  cmd.moveGoal = goal;
  cmd.hasMoveGoal = true;
  cmd.targetEnt = nearHuman.id;
  cmd.hasAimTarget = true;
  cmd.aimTarget = nearHuman.origin;

  if (hDist <= 105) {
    cmd.fire = true;
    if (hDist <= 74) {
      cmd.altFire = true;
    }
  }

  if (nearHuman.origin.z - p.origin.z > 42 && hDist < 220) {
    cmd.jump = true;
  }

  return cmd;
}

function runStaggeredPlanner(now) {
  if (!hasBotsApi()) return;
  const st = core.getState();
  if (st === core.State.ROUND_END) {
    return;
  }

  const managed = reze.bots.list();
  if (managed.length === 0) return;

  const snap = buildWorldSnapshot();
  const inHold = core.isCountdownHold();
  const batch = Math.min(PLANNER_BATCH_SIZE, managed.length);

  for (let i = 0; i < batch; i++) {
    const idx = (plannerCursor + i) % managed.length;
    const id = managed[idx];
    const p = reze.players.byId(id);
    if (!p || !p.connected || !p.alive) continue;

    let meta = botMeta[id];
    if (!meta) {
      meta = createDefaultMeta();
      botMeta[id] = meta;
    }
    if (meta.externalControl) continue;
    const tier = SKILL_PROFILES[meta.tier] || SKILL_PROFILES.regular;
    const cmd = core.isZombie(id)
      ? planZombieBot(id, p, meta, tier, now, snap)
      : planHumanBot(id, p, meta, tier, now, snap);
    if (inHold) {
      cmd.fire = false;
      cmd.altFire = false;
      cmd.mode = "hold";
      cmd.hasMoveGoal = false;
    }
    reze.bots.setCommand(id, cmd);
  }

  plannerCursor = (plannerCursor + batch) % managed.length;
}

/**
 * Pure helper exported for self-testing as well as the 1 Hz tick:
 * Returns `{ shouldSkip, realPlayersInTeams, realHumansAlive, realZombiesAlive, realPendingRespawn }`.
 */
export function evaluateRoundSkip(now = reze.server.gameTime, players = null) {
  const list = Array.isArray(players) ? players : reze.players.all();
  let realPlayersInTeams = 0;
  let realHumansAlive = 0;
  let realZombiesAlive = 0;
  let realPendingRespawn = 0;

  for (const p of list) {
    if (!p || p.bot || p.hltv) continue;
    const csTeam = p.team;
    if (csTeam !== reze.CsTeam.CT && csTeam !== reze.CsTeam.Terrorist) continue;

    realPlayersInTeams += 1;
    if (p.alive) {
      if (core.isHuman(p.id)) realHumansAlive += 1;
      else if (core.isZombie(p.id)) realZombiesAlive += 1;
    } else if (core.isPendingRespawn(p.id)) {
      realPendingRespawn += 1;
    }
  }

  const eligible =
    botCfg.roundSkipEnabled &&
    realPlayersInTeams > 0 &&
    realHumansAlive === 0 &&
    realZombiesAlive === 0 &&
    realPendingRespawn === 0;

  if (!eligible) {
    roundSkipStartAt = 0;
    return {
      shouldSkip: false,
      realPlayersInTeams,
      realHumansAlive,
      realZombiesAlive,
      realPendingRespawn,
    };
  }

  if (roundSkipStartAt <= 0) {
    roundSkipStartAt = now;
  }
  const elapsed = now - roundSkipStartAt;
  return {
    shouldSkip: elapsed >= botCfg.roundSkipGraceSec,
    realPlayersInTeams,
    realHumansAlive,
    realZombiesAlive,
    realPendingRespawn,
  };
}

function tickRoundSkipGuard(now) {
  if (core.getState() !== core.State.ACTIVE || roundSkipFired) {
    roundSkipStartAt = 0;
    return;
  }
  const res = evaluateRoundSkip(now);
  if (res.shouldSkip) {
    roundSkipFired = true;
    reze.hud.chat(0, "^4[ReZE]^1 All real players eliminated — skipping bot round.");
    core.endRound(core.WinReason.DRAW);
  }
}

export function getBotMeta(id) {
  return id >= 1 && id <= MAX_SLOTS ? botMeta[id] : null;
}

export function setExternalControl(id, enabled) {
  if (id < 1 || id > MAX_SLOTS) return false;
  if (!botMeta[id]) {
    botMeta[id] = createDefaultMeta();
  }
  botMeta[id].externalControl = Boolean(enabled);
  return true;
}

export function getStatus() {
  const { managedIds, realInGame, unmanagedBots } = getPopulationCounts();
  return {
    enabled: botCfg.enabled,
    externalBotPlugin: shouldDeferToExternalBots(realInGame, unmanagedBots),
    quotaOverride,
    targetTotal: targetTotalOverride >= 0 ? targetTotalOverride : botCfg.targetTotal,
    managedCount: managedIds.length,
    managedIds,
    roundSkipEnabled: botCfg.roundSkipEnabled,
    roundSkipGraceSec: botCfg.roundSkipGraceSec,
  };
}

function handleConsoleCommands() {
  reze.registerCommand("reze_bot_target_total", (args) => {
    const val = Number(args && args[0]);
    if (!Number.isFinite(val)) {
      reze.server.print(`[ReZE Bots] target_total=${targetTotalOverride >= 0 ? targetTotalOverride : botCfg.targetTotal}`);
      return;
    }
    targetTotalOverride = clamp(Math.trunc(val), 0, 32);
    quotaOverride = -1;
    reze.server.print(`[ReZE Bots] target_total set to ${targetTotalOverride}.`);
  });

  reze.registerCommand("reze_bot_quota", (args) => {
    const val = Number(args && args[0]);
    if (!Number.isFinite(val)) {
      reze.server.print(`[ReZE Bots] quota=${quotaOverride} (-1 = auto target_total)`);
      return;
    }
    quotaOverride = val < 0 ? -1 : clamp(Math.trunc(val), 0, 32);
    reze.server.print(`[ReZE Bots] quota set to ${quotaOverride}.`);
  });

  reze.registerCommand("reze_bot_add", (args) => {
    const teamArg = String((args && args[0]) || "ct").trim().toLowerCase();
    const tierArg = String((args && args[1]) || "").trim().toLowerCase();
    const team =
      teamArg === "t" || teamArg === "zm" || teamArg === "zombie" || teamArg === "terrorist"
        ? reze.CsTeam.Terrorist
        : reze.CsTeam.CT;
    const id = addBot(team, tierArg);
    if (id > 0) {
      const m = botMeta[id];
      reze.server.print(`[ReZE Bots] Added bot #${id} (tier=${m.tier}, h=${m.humanArch}, z=${m.zombieArch}).`);
    } else {
      reze.server.print("[ReZE Bots] Failed to add bot (server full or API unavailable).");
    }
  });

  reze.registerCommand("reze_bot_kick", (args) => {
    const sel = String((args && args[0]) || "all").trim();
    const n = kickBots(sel, "Kicked by admin");
    reze.server.print(`[ReZE Bots] Kicked ${n} managed bot(s).`);
  });

  reze.registerCommand("reze_bot_status", () => {
    const st = getStatus();
    reze.server.print(
      `[ReZE Bots] enabled=${st.enabled} external=${st.externalBotPlugin} ` +
        `managed=${st.managedCount} target_total=${st.targetTotal} quota=${st.quotaOverride} ` +
        `round_skip=${st.roundSkipEnabled}(${st.roundSkipGraceSec}s)`
    );
    for (const id of st.managedIds) {
      const p = reze.players.byId(id);
      const m = botMeta[id] || {};
      const bs = reze.bots.getState(id);
      reze.server.print(
        `  #${id} ${(p ? p.name : "?").padEnd(16)} team=${p ? p.team : 0} alive=${p && p.alive ? 1 : 0} ` +
          `tier=${m.tier || "?"} arch=${m.humanArch || "?"}/${m.zombieArch || "?"} ` +
          `mode=${bs ? bs.activeMode : "?"} spd=${bs ? Math.round(bs.speed2D) : 0}`
      );
    }
  });
}

export function initBots() {
  if (initialized) return;
  initialized = true;

  loadBotsConfig();
  cfg.onReload(loadBotsConfig);
  cacheMapNavigationHints();
  restoreHotReloadState();

  weapons.setBotLoadoutProvider((id) => {
    const meta = botMeta[id];
    if (!meta) return HUMAN_LOADOUTS.flex;
    return HUMAN_LOADOUTS[meta.humanArch] || HUMAN_LOADOUTS.flex;
  });

  handleConsoleCommands();

  reze.on("before_reload", () => {
    saveHotReloadState();
  });

  reze.on("map_start", () => {
    botMeta.fill(null);
    laserDodgeDecisions.clear();
    roundSkipStartAt = 0;
    roundSkipFired = false;
    lastJoinTime = -10.0;
    loadBotsConfig();
    cacheMapNavigationHints();
  });

  reze.on("player_disconnect", (ev) => {
    if (ev && ev.playerId >= 1 && ev.playerId <= MAX_SLOTS) {
      botMeta[ev.playerId] = null;
    }
  });

  core.on("round_start_pre", () => {
    roundSkipStartAt = 0;
    roundSkipFired = false;
    laserDodgeDecisions.clear();
    for (const id of hasBotsApi() ? reze.bots.list() : []) {
      applyZombieClassForBot(id, botMeta[id]);
    }
  });

  core.on("tick_10hz", (ev) => {
    const now = ev && Number.isFinite(ev.gameTime) ? ev.gameTime : reze.server.gameTime;
    runStaggeredPlanner(now);
  });

  core.on("tick_1hz", (ev) => {
    const now = ev && Number.isFinite(ev.gameTime) ? ev.gameTime : reze.server.gameTime;
    reconcilePopulation(now);
    tickRoundSkipGuard(now);
  });

  const { realInGame, unmanagedBots } = getPopulationCounts();
  reze.server.log(
    `[ReZE Bots] Native bot planner initialized (target_total=${botCfg.targetTotal}, external=${shouldDeferToExternalBots(realInGame, unmanagedBots)}).`
  );
}
