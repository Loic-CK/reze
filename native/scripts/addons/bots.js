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

// Cached map waypoints for Phase 1 / Phase 2 objective progression
let mapObjectives = [];
let mapSpawns = [];
let progressionTargets = [];
const completedTargets = new Set();
const buttonPressedUntil = new Map();

// Per-slot metadata for managed bots (1..32)
const botMeta = Array.from({ length: MAX_SLOTS + 1 }, () => null);
const laserDodgeDecisions = new Map(); // `${id}:${laserId}` -> "dodge" | "miss"

function targetKey(t) {
  if (!t || !t.position) return "";
  const rx = Math.round(t.position.x / 32);
  const ry = Math.round(t.position.y / 32);
  return `${t.kind || "objective"}:${Number.isInteger(t.bspIndex) ? t.bspIndex : -1}:${rx},${ry}`;
}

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
    navPlan: null,
    navPlanAt: -10.0,
    navGoalKey: "",
    navWpIdx: 0,
    spawnOrigin: null,
    activeSubGoal: "",
    blockedTargets: {},
    activeTargetKey: "",
    buttonUseStart: 0,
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
  progressionTargets = [];
  completedTargets.clear();
  buttonPressedUntil.clear();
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
  if (reze.bots && typeof reze.bots.getProgressionTargets === "function") {
    progressionTargets = reze.bots.getProgressionTargets() || [];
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
  if (meta.roamTarget && now < meta.roamUntil && reze.vec.distance(botOrigin, meta.roamTarget) > 72) {
    return meta.roamTarget;
  }
  if (reze.bots && typeof reze.bots.pickRoamTarget === "function") {
    const meshTarget = reze.bots.pickRoamTarget(botOrigin);
    if (meshTarget && reze.vec.distance(botOrigin, meshTarget) > 96) {
      meta.roamTarget = meshTarget;
      meta.roamUntil = now + 6.5;
      return meshTarget;
    }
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

function buildWorldSnapshot(now = reze.server.gameTime) {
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
  const botWorld =
    reze.bots && typeof reze.bots.getWorldSnapshot === "function"
      ? reze.bots.getWorldSnapshot()
      : null;
  const defend = director.getDefendState();
  if (progressionTargets.length === 0 && reze.bots && typeof reze.bots.getProgressionTargets === "function") {
    progressionTargets = reze.bots.getProgressionTargets() || [];
  }

  // Mark non-escape intermediate objectives completed once any alive human reaches them
  if (aliveHumans.length > 0 && Array.isArray(progressionTargets) && progressionTargets.length > 0) {
    for (const t of progressionTargets) {
      if (!t || t.isEscape || t.kind !== "objective" || !t.position) continue;
      const k = targetKey(t);
      if (completedTargets.has(k)) continue;
      for (const h of aliveHumans) {
        const dXY = Math.hypot(h.origin.x - t.position.x, h.origin.y - t.position.y);
        if (dXY <= 140 && Math.abs(h.origin.z - t.position.z) <= 96) {
          completedTargets.add(k);
          break;
        }
      }
    }
  }

  const humanTargets = getCandidateHumanTargets(botWorld, now);
  const obj = humanTargets[0] || getCurrentObjectivePoint();
  const escapeObj =
    mapObjectives.find((o) => o && o.isEscape) ||
    (mapObjectives.length > 0 ? mapObjectives[mapObjectives.length - 1] : null);

  return {
    aliveHumans,
    aliveZombies,
    activeBossList,
    activeLasers,
    botWorld,
    defend,
    obj,
    humanTargets,
    escapeObj,
  };
}

function getCandidateHumanTargets(botWorld, now = reze.server.gameTime) {
  const candidates = [];
  if (Array.isArray(progressionTargets) && progressionTargets.length > 0) {
    const brkByBsp = new Map();
    const btnByBsp = new Map();
    const vehByBsp = new Map();
    if (botWorld && botWorld.valid) {
      for (const b of botWorld.breakables || []) brkByBsp.set(b.bspIndex, b);
      for (const btn of botWorld.buttons || []) btnByBsp.set(btn.bspIndex, btn);
      for (const v of botWorld.vehicles || []) vehByBsp.set(v.bspIndex, v);
    }

    for (const t of progressionTargets) {
      if (!t || !t.position) continue;
      const key = targetKey(t);
      if (t.kind === "breakable") {
        const wb = brkByBsp.get(t.bspIndex);
        if (wb && (wb.isBroken || wb.triggerOnly)) continue;
        candidates.push({
          key,
          position: t.position,
          classname: "func_breakable",
          targetname: t.label,
          isEscape: t.isEscape,
        });
        continue;
      }
      if (t.kind === "button") {
        const wbtn = btnByBsp.get(t.bspIndex);
        if (wbtn && (wbtn.onCooldown || !wbtn.isUsable)) continue;
        if ((buttonPressedUntil.get(key) || 0) > now) continue;
        candidates.push({
          key,
          position: t.position,
          classname: "func_button",
          targetname: t.label,
          isEscape: t.isEscape,
        });
        continue;
      }
      if (t.kind === "vehicle") {
        const wv = vehByBsp.get(t.bspIndex);
        if (wv && wv.reachedDestination) continue;
        candidates.push({
          key,
          position: wv ? wv.boardPoint : t.position,
          classname: "func_tracktrain",
          targetname: t.label,
          isEscape: t.isEscape,
        });
        continue;
      }
      if (!t.isEscape && completedTargets.has(key)) continue;
      candidates.push({
        key,
        position: t.position,
        classname: "objective",
        targetname: t.label,
        isEscape: t.isEscape,
      });
    }
  }

  if (candidates.length === 0) {
    const curObj = getCurrentObjectivePoint();
    if (curObj && curObj.position) {
      candidates.push({
        key: targetKey({ kind: "objective", bspIndex: -1, position: curObj.position }),
        ...curObj,
      });
    } else if (Array.isArray(progressionTargets) && progressionTargets.length > 0) {
      const last = progressionTargets[progressionTargets.length - 1];
      if (last && last.position) {
        candidates.push({
          key: targetKey(last),
          position: last.position,
          classname: "objective",
          targetname: last.label,
          isEscape: last.isEscape,
        });
      }
    }
  }
  return candidates;
}

function selectHumanProgressionTarget(botWorld, now = reze.server.gameTime) {
  const candidates = getCandidateHumanTargets(botWorld, now);
  return candidates[0] || null;
}

function pointInsideBox(p, bMin, bMax, margin = 20) {
  return (
    p.x >= bMin.x - margin &&
    p.x <= bMax.x + margin &&
    p.y >= bMin.y - margin &&
    p.y <= bMax.y + margin &&
    p.z >= bMin.z - margin &&
    p.z <= bMax.z + margin
  );
}

function getCachedNavPlan(meta, from, to, opts, now, bs) {
  if (!reze.bots || typeof reze.bots.planPath !== "function") return null;
  const gx = Math.round(to.x / 64);
  const gy = Math.round(to.y / 64);
  const gz = Math.round(to.z / 64);
  const goalKey = `${opts.isZombie ? "Z" : "H"}:${opts.stage || 0}:${gx},${gy},${gz}:${opts.preferFlank ? 1 : 0}`;
  const stuck = bs && bs.stuckTime >= 1.2;

  const wps = meta.navPlan && Array.isArray(meta.navPlan.waypoints) ? meta.navPlan.waypoints : [];
  const nearEnd = wps.length > 0 && meta.navWpIdx >= wps.length - 1;
  if (
    !stuck &&
    !nearEnd &&
    meta.navPlan &&
    meta.navGoalKey === goalKey &&
    now - meta.navPlanAt < 1.0
  ) {
    return meta.navPlan;
  }

  const plan = reze.bots.planPath(from, to, opts);
  meta.navPlan = plan;
  meta.navPlanAt = now;
  meta.navGoalKey = goalKey;
  meta.navWpIdx = 0;
  return plan;
}

function advanceAndPickWaypoint(meta, origin, waypoints, fallbackPos) {
  if (!Array.isArray(waypoints) || waypoints.length === 0) {
    return fallbackPos;
  }
  let idx = clamp(meta.navWpIdx || 0, 0, waypoints.length - 1);
  while (idx < waypoints.length - 1) {
    const wp = waypoints[idx];
    const distXY = Math.hypot(wp.x - origin.x, wp.y - origin.y);
    const dz = Math.abs(wp.z - origin.z);
    if (distXY <= 72 && dz <= 96) {
      idx += 1;
      continue;
    }
    const nextWp = waypoints[idx + 1];
    const dCur = reze.vec.distance(origin, wp);
    const dNext = reze.vec.distance(origin, nextWp);
    if (dNext + 32 < dCur && dCur < 180 && Math.abs(nextWp.z - origin.z) <= 72) {
      idx += 1;
      continue;
    }
    break;
  }
  meta.navWpIdx = idx;
  return waypoints[idx] || fallbackPos;
}

function applySubGoalToCommand(cmd, p, meta, plan, fallbackGoal, isZombie) {
  const sg =
    plan && Array.isArray(plan.subGoals) && plan.subGoals.length > 0
      ? plan.subGoals[0]
      : null;
  meta.activeSubGoal = sg ? `${sg.action}:${sg.label || ""}` : "move_to";

  if (!sg || sg.action === "move_to") {
    cmd.mode = "run_to";
    cmd.moveGoal = advanceAndPickWaypoint(meta, p.origin, plan ? plan.waypoints : null, fallbackGoal);
    cmd.hasMoveGoal = true;
    cmd.sprintKnifeAllowed = true;
    return;
  }

  if (sg.action === "break") {
    const dist = reze.vec.distance(p.origin, sg.position);
    const range = isZombie ? 78 : 420;
    if (dist <= range) {
      cmd.mode = isZombie ? "run_to" : "hold";
      cmd.moveGoal = sg.position;
      cmd.hasMoveGoal = isZombie;
      cmd.hasAimTarget = true;
      cmd.aimTarget = sg.position;
      cmd.targetEnt = sg.entId || 0;
      cmd.fire = true;
      cmd.altFire = isZombie;
      cmd.weaponPref = isZombie ? "knife" : "primary";
      cmd.sprintKnifeAllowed = false;
    } else {
      cmd.mode = "run_to";
      cmd.moveGoal = advanceAndPickWaypoint(meta, p.origin, plan.waypoints, sg.position);
      cmd.hasMoveGoal = true;
      cmd.sprintKnifeAllowed = true;
    }
    return;
  }

  if (sg.action === "press") {
    const dist = reze.vec.distance(p.origin, sg.position);
    if (sg.activationMethod === "shoot") {
      if (dist <= 450) {
        cmd.mode = "hold";
        cmd.hasAimTarget = true;
        cmd.aimTarget = sg.position;
        cmd.targetEnt = sg.entId || 0;
        cmd.fire = true;
        cmd.weaponPref = isZombie ? "knife" : "primary";
        cmd.sprintKnifeAllowed = false;
      } else {
        cmd.mode = "run_to";
        cmd.moveGoal = advanceAndPickWaypoint(meta, p.origin, plan.waypoints, sg.position);
        cmd.hasMoveGoal = true;
        cmd.sprintKnifeAllowed = true;
      }
      return;
    }
    if (sg.activationMethod === "touch") {
      cmd.mode = "run_to";
      cmd.moveGoal = advanceAndPickWaypoint(meta, p.origin, plan.waypoints, sg.position);
      cmd.hasMoveGoal = true;
      cmd.sprintKnifeAllowed = true;
      return;
    }
    // "use" button
    if (dist <= 98) {
      cmd.mode = dist > 48 ? "run_to" : "hold";
      cmd.moveGoal = sg.position;
      cmd.hasMoveGoal = dist > 48;
      cmd.hasAimTarget = true;
      cmd.aimTarget = sg.position;
      cmd.use = true;
    } else {
      cmd.mode = "run_to";
      cmd.moveGoal = advanceAndPickWaypoint(meta, p.origin, plan.waypoints, sg.position);
      cmd.hasMoveGoal = true;
      cmd.sprintKnifeAllowed = true;
    }
    return;
  }

  if (sg.action === "board") {
    cmd.mode = "run_to";
    cmd.moveGoal = advanceAndPickWaypoint(meta, p.origin, plan.waypoints, sg.position);
    cmd.hasMoveGoal = true;
    cmd.sprintKnifeAllowed = true;
    return;
  }

  if (sg.action === "ride") {
    cmd.mode = "ride_entity";
    cmd.rideEnt = sg.entId || 0;
    cmd.moveGoal = sg.position;
    cmd.hasMoveGoal = true;
    cmd.sprintKnifeAllowed = false;
    return;
  }

  if (sg.action === "teleport") {
    cmd.mode = "run_to";
    cmd.moveGoal = advanceAndPickWaypoint(meta, p.origin, plan.waypoints, sg.position);
    cmd.hasMoveGoal = true;
    cmd.sprintKnifeAllowed = true;
    return;
  }

  // "wait_open"
  cmd.mode = "hold";
  cmd.weaponPref = isZombie ? "knife" : "primary";
  cmd.sprintKnifeAllowed = false;
}

function findActiveEscapeVehicle(pOrigin, botWorld) {
  if (!botWorld || !botWorld.valid || !Array.isArray(botWorld.vehicles)) return null;
  let best = null;
  let bestDist = 1e9;
  for (const v of botWorld.vehicles) {
    if (!v.valid || !v.isEscapeVehicle || v.reachedDestination) continue;
    const d = reze.vec.distance(pOrigin, v.boardPoint);
    if (d < bestDist) {
      bestDist = d;
      best = v;
    }
  }
  return best;
}

function evaluateSafeTacticalDenial(p, meta, snap) {
  if (meta.humanArch === "runner" || !snap.botWorld || !snap.botWorld.valid) return null;
  if (snap.aliveHumans.length === 0 || snap.aliveZombies.length === 0) return null;

  const refObj = snap.escapeObj || snap.obj;
  if (!refObj) return null;

  // Check intact denial bridges within firing range
  for (const brk of snap.botWorld.breakables) {
    if (brk.isBroken || brk.triggerOnly || brk.kind !== "denial_bridge") continue;
    const botDist = reze.vec.distance(p.origin, brk.center);
    if (botDist > 520) continue;

    const botGoalDist = reze.vec.distance(p.origin, refObj.position);
    const brkGoalDist = reze.vec.distance(brk.center, refObj.position);
    if (botGoalDist > brkGoalDist + 32) continue; // Bot must be on the safe side

    const { dist: zmDist } = findNearestEntity(brk.center, snap.aliveZombies);
    if (zmDist > 450) continue;

    let humansSafe = 0;
    let realHumanStranded = false;
    for (const h of snap.aliveHumans) {
      const hGoalDist = reze.vec.distance(h.origin, refObj.position);
      if (hGoalDist <= brkGoalDist + 32) {
        humansSafe += 1;
      } else if (!h.bot) {
        const { dist: hZmDist } = findNearestEntity(h.origin, snap.aliveZombies);
        if (hZmDist > 120) {
          realHumanStranded = true;
        }
      }
    }
    if (!realHumanStranded && humansSafe / snap.aliveHumans.length >= 0.8) {
      return {
        kind: "bridge",
        entId: brk.entId,
        position: brk.center,
        label: brk.targetname || "denial_bridge",
      };
    }
  }

  return null;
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

function planHumanBot(id, p, meta, tier, now, snap, bs) {
  const cmd = {
    mode: "idle",
    hasMoveGoal: false,
    hasAimTarget: false,
    targetEnt: 0,
    rideEnt: 0,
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

  const stage = director.getStage();
  const groundEnt = bs ? bs.groundEntity : 0;

  // 1. Immediate laser survival
  const laserAvoid = evaluateSweptLaserAvoidance(id, p, tier, snap.activeLasers);
  if (laserAvoid) {
    cmd.jump = laserAvoid.jump;
    cmd.crouch = laserAvoid.crouch;
    if (laserAvoid.jump && meta.tier === "veteran") {
      cmd.doubleJump = true;
    }
  }

  // 2. Active escape vehicle riding / boarding
  const escapeVeh = findActiveEscapeVehicle(p.origin, snap.botWorld);
  const { item: nearZm, dist: zmDist } = findNearestEntity(p.origin, snap.aliveZombies);
  if (escapeVeh) {
    const aboard =
      (groundEnt > 0 && groundEnt === escapeVeh.entId) ||
      pointInsideBox(p.origin, escapeVeh.safeDeckWorldMin, escapeVeh.safeDeckWorldMax, 20);
    if (aboard) {
      cmd.mode = "ride_entity";
      cmd.rideEnt = escapeVeh.entId;
      cmd.moveGoal = escapeVeh.boardPoint;
      cmd.hasMoveGoal = true;
      cmd.sprintKnifeAllowed = false;
      cmd.weaponPref = "primary";
      meta.activeSubGoal = `ride:${escapeVeh.targetname || "vehicle"}`;

      if (!escapeVeh.hasDeparted && Array.isArray(escapeVeh.activators)) {
        for (const act of escapeVeh.activators) {
          if (reze.vec.distance(p.origin, act.activatorPos) <= 220) {
            cmd.hasAimTarget = true;
            cmd.aimTarget = act.activatorPos;
            cmd.use = true;
            return cmd;
          }
        }
      }
      if (nearZm && zmDist <= 900) {
        cmd.targetEnt = nearZm.id;
        cmd.hasAimTarget = true;
        cmd.aimTarget = nearZm.origin;
        cmd.fire =
          meta.tier === "casual" || canFireAntiBoostCheck(p.origin, nearZm, snap.aliveHumans);
      }
      return cmd;
    }

    const vehDist = reze.vec.distance(p.origin, escapeVeh.boardPoint);
    const atEscapeStage = !snap.obj || snap.obj.isEscape || vehDist <= 750;
    if (!escapeVeh.hasDeparted && atEscapeStage) {
      const vehPlan = getCachedNavPlan(
        meta,
        p.origin,
        escapeVeh.boardPoint,
        { stage, isZombie: false, allowVehicles: true, currentGroundEnt: groundEnt },
        now,
        bs
      );
      if (nearZm && zmDist <= 550) {
        cmd.mode = "backpedal_shoot";
        cmd.moveGoal = advanceAndPickWaypoint(meta, p.origin, vehPlan ? vehPlan.waypoints : null, escapeVeh.boardPoint);
        cmd.hasMoveGoal = true;
        cmd.targetEnt = nearZm.id;
        cmd.hasAimTarget = true;
        cmd.aimTarget = nearZm.origin;
        cmd.weaponPref = "primary";
        cmd.sprintKnifeAllowed = false;
        cmd.fire =
          meta.tier === "casual" || canFireAntiBoostCheck(p.origin, nearZm, snap.aliveHumans);
        meta.activeSubGoal = `board_combat:${escapeVeh.targetname || "vehicle"}`;
      } else {
        applySubGoalToCommand(cmd, p, meta, vehPlan, escapeVeh.boardPoint, false);
        if (!vehPlan || !vehPlan.subGoals || vehPlan.subGoals.length === 0) {
          cmd.mode = "run_to";
          cmd.moveGoal = escapeVeh.boardPoint;
          cmd.hasMoveGoal = true;
        }
      }
      return cmd;
    }
  }

  // 3. Nearest zombie threat check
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

    // Backpedal along causal nav-graph toward objective or away from zombie
    if (snap.obj && reze.vec.distance(p.origin, snap.obj.position) > 96) {
      let retreatGoal = snap.obj.position;
      let retreatPlan = getCachedNavPlan(
        meta,
        p.origin,
        retreatGoal,
        { stage, isZombie: false, currentGroundEnt: groundEnt },
        now,
        bs
      );
      if (retreatPlan && retreatPlan.partial && bs && bs.stuckTime >= 2.0) {
        meta.roamUntil = 0;
        retreatGoal = pickRoamPoint(p.origin, meta, now);
        retreatPlan = getCachedNavPlan(
          meta,
          p.origin,
          retreatGoal,
          { stage, isZombie: false, currentGroundEnt: groundEnt },
          now,
          bs
        );
      }
      cmd.mode = "backpedal_shoot";
      cmd.moveGoal = advanceAndPickWaypoint(
        meta,
        p.origin,
        retreatPlan ? retreatPlan.waypoints : null,
        retreatGoal
      );
      cmd.hasMoveGoal = true;
      meta.activeSubGoal = "backpedal_nav";
    } else if (zmDist < 360) {
      const away = reze.vec.normalize(reze.vec.sub(p.origin, nearZm.origin));
      cmd.mode = "backpedal_shoot";
      cmd.moveGoal = reze.vec.add(p.origin, reze.vec.scale(away, 260));
      cmd.hasMoveGoal = true;
      meta.activeSubGoal = "backpedal_away";
    } else {
      cmd.mode = "hold";
      meta.activeSubGoal = "hold_fire";
    }
    return cmd;
  }

  // 4. Active boss fight (kite & DPS)
  if (snap.activeBossList.length > 0) {
    const { item: boss, dist: bossDist } = findNearestEntity(p.origin, snap.activeBossList);
    if (boss && bossDist <= 1400) {
      cmd.targetEnt = boss.entId;
      cmd.hasAimTarget = true;
      cmd.aimTarget = boss.origin;
      cmd.weaponPref = "primary";
      cmd.sprintKnifeAllowed = false;
      cmd.fire = true;
      meta.activeSubGoal = "boss_dps";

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

  // 5. Safe tactical denial (break bridge once >=80% humans are safely past)
  const denial = evaluateSafeTacticalDenial(p, meta, snap);
  if (denial) {
    cmd.mode = "hold";
    cmd.hasAimTarget = true;
    cmd.aimTarget = denial.position;
    cmd.targetEnt = denial.entId || 0;
    cmd.weaponPref = "primary";
    cmd.sprintKnifeAllowed = false;
    cmd.fire = true;
    meta.activeSubGoal = `deny:${denial.label}`;
    return cmd;
  }

  // 6. Reachability-aware causal objective progression & stuck recovery
  if (!meta.blockedTargets || typeof meta.blockedTargets !== "object") {
    meta.blockedTargets = {};
  }
  if (bs && bs.stuckTime >= 2.6 && meta.activeTargetKey) {
    meta.blockedTargets[meta.activeTargetKey] = now + 10.0;
    meta.navPlan = null;
    meta.navGoalKey = "";
    meta.activeTargetKey = "";
  }

  const candidateTargets =
    Array.isArray(snap.humanTargets) && snap.humanTargets.length > 0
      ? snap.humanTargets
      : snap.obj
        ? [{ key: targetKey({ kind: "objective", bspIndex: -1, position: snap.obj.position }), ...snap.obj }]
        : [];

  let chosenTarget = null;
  let chosenPlan = null;
  const triedPartial = [];
  let attempts = 0;

  for (const cand of candidateTargets) {
    if (!cand || !cand.position) continue;
    const key = cand.key || "";
    if (key && (meta.blockedTargets[key] || 0) > now) continue;
    if (attempts >= 3) break;
    attempts += 1;

    const d = reze.vec.distance(p.origin, cand.position);
    if (d <= 85) {
      chosenTarget = cand;
      break;
    }

    const candPlan = getCachedNavPlan(
      meta,
      p.origin,
      cand.position,
      { stage, isZombie: false, currentGroundEnt: groundEnt },
      now,
      bs
    );
    if (candPlan && !candPlan.partial) {
      chosenTarget = cand;
      chosenPlan = candPlan;
      break;
    }
    triedPartial.push(cand);
  }

  if (chosenTarget) {
    meta.activeTargetKey = chosenTarget.key || "";
    const objDist = reze.vec.distance(p.origin, chosenTarget.position);
    if (objDist > 85) {
      meta.buttonUseStart = 0;
      applySubGoalToCommand(cmd, p, meta, chosenPlan, chosenTarget.position, false);
      if (chosenTarget.classname === "func_button" && objDist < 120) {
        cmd.use = true;
        cmd.hasAimTarget = true;
        cmd.aimTarget = chosenTarget.position;
        meta.buttonUseStart = now;
      }
      return cmd;
    }
    if (chosenTarget.classname === "func_button") {
      cmd.mode = "hold";
      cmd.use = true;
      cmd.hasAimTarget = true;
      cmd.aimTarget = chosenTarget.position;
      meta.activeSubGoal = "press_obj";
      if (!meta.buttonUseStart) {
        meta.buttonUseStart = now;
      } else if (now - meta.buttonUseStart >= 1.5 && chosenTarget.key) {
        buttonPressedUntil.set(chosenTarget.key, now + 25.0);
        meta.buttonUseStart = 0;
      }
      return cmd;
    }
    meta.buttonUseStart = 0;
  } else {
    meta.buttonUseStart = 0;
    meta.activeTargetKey = "";
    for (const pt of triedPartial) {
      if (pt && pt.key) {
        meta.blockedTargets[pt.key] = now + 8.0;
      }
    }

    // Try following a reachable teammate who is further along toward objective
    const refPos = (snap.escapeObj && snap.escapeObj.position) || (snap.obj && snap.obj.position);
    const allies = [];
    for (const h of snap.aliveHumans) {
      if (!h || h.id === id) continue;
      if (reze.vec.distance(p.origin, h.origin) <= 140) continue;
      const rank = refPos ? reze.vec.distance(h.origin, refPos) : reze.vec.distance(p.origin, h.origin);
      allies.push({ h, rank });
    }
    allies.sort((a, b) => a.rank - b.rank);
    const maxAllies = Math.min(3, allies.length);
    for (let i = 0; i < maxAllies; i++) {
      const ally = allies[i].h;
      const allyPlan = getCachedNavPlan(
        meta,
        p.origin,
        ally.origin,
        { stage, isZombie: false, currentGroundEnt: groundEnt },
        now,
        bs
      );
      if (allyPlan && !allyPlan.partial) {
        applySubGoalToCommand(cmd, p, meta, allyPlan, ally.origin, false);
        meta.activeSubGoal = "follow_ally";
        return cmd;
      }
    }
  }

  // Hold during defend countdown if no further objective
  if (snap.defend && snap.defend.active) {
    cmd.mode = "hold";
    cmd.weaponPref = "primary";
    cmd.sprintKnifeAllowed = false;
    meta.activeSubGoal = "defend_hold";
    return cmd;
  }

  // Roam fallback (e.g., de_dust2 or post-objective waiting) — navigate along nav-mesh
  const roamPt = pickRoamPoint(p.origin, meta, now);
  const roamPlan = getCachedNavPlan(
    meta,
    p.origin,
    roamPt,
    { stage, isZombie: false, currentGroundEnt: groundEnt },
    now,
    bs
  );
  applySubGoalToCommand(cmd, p, meta, roamPlan, roamPt, false);
  meta.activeSubGoal = "roam";
  return cmd;
}

function planZombieBot(id, p, meta, tier, now, snap, bs) {
  const cmd = {
    mode: "idle",
    hasMoveGoal: false,
    hasAimTarget: false,
    targetEnt: 0,
    rideEnt: 0,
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
    meta.activeSubGoal = "frozen";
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
    meta.activeSubGoal = "roam";
    return cmd;
  }

  // 1. Infection melee within close range
  if (hDist <= 105) {
    cmd.mode = "run_to";
    cmd.moveGoal = nearHuman.origin;
    cmd.hasMoveGoal = true;
    cmd.targetEnt = nearHuman.id;
    cmd.hasAimTarget = true;
    cmd.aimTarget = nearHuman.origin;
    cmd.fire = true;
    if (hDist <= 74) {
      cmd.altFire = true;
    }
    if (nearHuman.origin.z - p.origin.z > 42) {
      cmd.jump = true;
    }
    meta.activeSubGoal = "melee";
    return cmd;
  }

  // 2. Causal nav-graph (forward teleport shortcuts, breakable vents, button bypasses)
  const stage = director.getStage();
  const groundEnt = bs ? bs.groundEntity : 0;
  const zmPlan = getCachedNavPlan(
    meta,
    p.origin,
    nearHuman.origin,
    {
      stage,
      isZombie: true,
      preferFlank: meta.zombieArch === "flanker",
      allowTeleports: true,
      botDps: 110,
      currentGroundEnt: groundEnt,
    },
    now,
    bs
  );

  // If primary target is unreachable across a cliff/pit and zombie is stuck, pick another reachable human or roam
  let pursuitTarget = nearHuman;
  let activeZmPlan = zmPlan;
  if (zmPlan && zmPlan.partial && bs && bs.stuckTime >= 2.4) {
    const altHumans = [];
    for (const h of snap.aliveHumans) {
      if (!h || h.id === nearHuman.id) continue;
      altHumans.push({ h, dist: reze.vec.distance(p.origin, h.origin) });
    }
    altHumans.sort((a, b) => a.dist - b.dist);
    let foundReachable = false;
    const maxAlt = Math.min(3, altHumans.length);
    for (let i = 0; i < maxAlt; i++) {
      const alt = altHumans[i].h;
      const altPlan = getCachedNavPlan(
        meta,
        p.origin,
        alt.origin,
        {
          stage,
          isZombie: true,
          preferFlank: meta.zombieArch === "flanker",
          allowTeleports: true,
          botDps: 110,
          currentGroundEnt: groundEnt,
        },
        now,
        bs
      );
      if (altPlan && !altPlan.partial) {
        pursuitTarget = alt;
        activeZmPlan = altPlan;
        foundReachable = true;
        break;
      }
    }
    if (!foundReachable) {
      meta.roamUntil = 0;
      const roamPt = pickRoamPoint(p.origin, meta, now);
      const roamPlan = getCachedNavPlan(
        meta,
        p.origin,
        roamPt,
        { stage, isZombie: true, allowTeleports: true, botDps: 110, currentGroundEnt: groundEnt },
        now,
        bs
      );
      applySubGoalToCommand(cmd, p, meta, roamPlan, roamPt, true);
      meta.activeSubGoal = "roam_unstick";
      return cmd;
    }
  }

  const firstSg =
    activeZmPlan && Array.isArray(activeZmPlan.subGoals) && activeZmPlan.subGoals.length > 0
      ? activeZmPlan.subGoals[0]
      : null;

  if (firstSg && firstSg.action !== "move_to") {
    applySubGoalToCommand(cmd, p, meta, activeZmPlan, pursuitTarget.origin, true);
    return cmd;
  }

  // 3. Direct / flank pursuit along nav waypoints
  let goal = advanceAndPickWaypoint(
    meta,
    p.origin,
    activeZmPlan ? activeZmPlan.waypoints : null,
    pursuitTarget.origin
  );
  if (meta.zombieArch === "flanker" && hDist > 260 && goal === pursuitTarget.origin) {
    const dir = reze.vec.normalize(reze.vec.sub(pursuitTarget.origin, p.origin));
    const perp = { x: -dir.y * meta.flankSign, y: dir.x * meta.flankSign, z: 0 };
    goal = reze.vec.add(pursuitTarget.origin, reze.vec.scale(perp, 110));
  }

  cmd.mode = "run_to";
  cmd.moveGoal = goal;
  cmd.hasMoveGoal = true;
  cmd.targetEnt = pursuitTarget.id;
  cmd.hasAimTarget = true;
  cmd.aimTarget = pursuitTarget.origin;
  meta.activeSubGoal = "pursue";

  if (pursuitTarget.origin.z - p.origin.z > 42 && reze.vec.distance(p.origin, pursuitTarget.origin) < 220) {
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

  const snap = buildWorldSnapshot(now);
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
    if (!meta.spawnOrigin) {
      meta.spawnOrigin = { ...p.origin };
    }
    const tier = SKILL_PROFILES[meta.tier] || SKILL_PROFILES.regular;
    const bs = reze.bots.getState(id);
    const cmd = core.isZombie(id)
      ? planZombieBot(id, p, meta, tier, now, snap, bs)
      : planHumanBot(id, p, meta, tier, now, snap, bs);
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
    let travelSum = 0;
    let travelMax = 0;
    let travelCnt = 0;
    for (const id of st.managedIds) {
      const p = reze.players.byId(id);
      const m = botMeta[id];
      if (p && p.alive && m && m.spawnOrigin) {
        const d = reze.vec.distance(m.spawnOrigin, p.origin);
        travelSum += d;
        if (d > travelMax) travelMax = d;
        travelCnt += 1;
      }
    }
    const travelAvg = travelCnt > 0 ? Math.round(travelSum / travelCnt) : 0;
    reze.server.print(
      `[ReZE Bots] enabled=${st.enabled} external=${st.externalBotPlugin} ` +
        `managed=${st.managedCount} target_total=${st.targetTotal} quota=${st.quotaOverride} ` +
        `round_skip=${st.roundSkipEnabled}(${st.roundSkipGraceSec}s) ` +
        `travel_avg=${travelAvg} travel_max=${Math.round(travelMax)}`
    );
    for (const id of st.managedIds) {
      const p = reze.players.byId(id);
      const m = botMeta[id] || {};
      const bs = reze.bots.getState(id);
      const trav = p && p.alive && m.spawnOrigin ? Math.round(reze.vec.distance(m.spawnOrigin, p.origin)) : 0;
      reze.server.print(
        `  #${id} ${(p ? p.name : "?").padEnd(16)} team=${p ? p.team : 0} alive=${p && p.alive ? 1 : 0} ` +
          `tier=${m.tier || "?"} arch=${m.humanArch || "?"}/${m.zombieArch || "?"} ` +
          `mode=${bs ? bs.activeMode : "?"} spd=${bs ? Math.round(bs.speed2D) : 0} trav=${trav} goal=${m.activeSubGoal || "-"}`
      );
    }
  });

  reze.registerCommand("reze_bot_world", () => {
    if (!hasBotsApi() || typeof reze.bots.getWorldSnapshot !== "function") {
      reze.server.print("[ReZE Bots World] API unavailable.");
      return;
    }
    const w = reze.bots.getWorldSnapshot();
    const g = typeof reze.bots.getGraphStats === "function" ? reze.bots.getGraphStats() : null;
    reze.server.print(
      `[ReZE Bots World] map=${w.mapName} valid=${w.valid} doors=${w.doors.length} ` +
        `breakables=${w.breakables.length} vehicles=${w.vehicles.length} ` +
        `teleports=${w.teleports.length} buttons=${w.buttons.length} ` +
        `nodes=${g ? g.nodeCount : 0} edges=${g ? g.edgeCount : 0} ` +
        `grid=${g ? g.gridNodes : 0} reachable=${g ? g.spawnReachableNodes : 0} prog=${progressionTargets.length}` +
        (g && g.reachMin && g.reachMax
          ? ` reachX=[${Math.round(g.reachMin.x)}..${Math.round(g.reachMax.x)}]` +
            ` reachY=[${Math.round(g.reachMin.y)}..${Math.round(g.reachMax.y)}]` +
            ` reachZ=[${Math.round(g.reachMin.z)}..${Math.round(g.reachMax.z)}]`
          : "")
    );
    for (const d of w.doors) {
      reze.server.print(
        `  door #${d.entId} name=${d.targetname || "-"} open=${d.isOpen} blocking=${d.isBlocking} acts=${d.activators.length}`
      );
    }
    for (const v of w.vehicles) {
      reze.server.print(
        `  vehicle #${v.entId} name=${v.targetname || "-"} escape=${v.isEscapeVehicle} ` +
          `departed=${v.hasDeparted} moving=${v.isMoving} dist=${Math.round(v.totalTravelDist)}`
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
    completedTargets.clear();
    buttonPressedUntil.clear();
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

  reze.on("player_spawn", (ev) => {
    if (!ev || ev.playerId < 1 || ev.playerId > MAX_SLOTS) return;
    const m = botMeta[ev.playerId];
    if (!m) return;
    const p = reze.players.byId(ev.playerId);
    if (p && p.alive && !m.spawnOrigin) {
      m.spawnOrigin = { ...p.origin };
    }
  });

  core.on("round_start_pre", () => {
    roundSkipStartAt = 0;
    roundSkipFired = false;
    laserDodgeDecisions.clear();
    completedTargets.clear();
    buttonPressedUntil.clear();
    for (const id of hasBotsApi() ? reze.bots.list() : []) {
      if (botMeta[id]) {
        botMeta[id].spawnOrigin = null;
        botMeta[id].navPlan = null;
        botMeta[id].navWpIdx = 0;
        botMeta[id].blockedTargets = {};
        botMeta[id].activeTargetKey = "";
        botMeta[id].buttonUseStart = 0;
      }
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
