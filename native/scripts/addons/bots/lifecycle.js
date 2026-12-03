import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as classes from "../../modules/classes.js";
import * as materia from "../materia.js";
import { getCurrentObjectivePoint } from "./objectives.js";
import {
  DEFAULT_NAMES,
  MAX_SLOTS,
  SKILL_PROFILES,
  clamp,
  createDefaultMeta,
  hasBotsApi,
  isYapbLoaded,
  numberSetting,
  pickBotName,
  state,
} from "./runtime.js";

/**
 * Returns whether ReZE's managed population should yield to an external bot
 * plugin. Supplying the final two arguments keeps this function independently
 * testable without probing YaPB state.
 */
export function shouldDeferToExternalBots(
  realInGame,
  unmanagedBots,
  yapbLoaded = isYapbLoaded(),
  ybQuotaVal = Number((reze.server.getCvarString("yb_quota") || "").trim())
) {
  if (!state.botCfg.deferToExternalBots) return false;
  if (unmanagedBots > 0) return true;
  if (!yapbLoaded) return false;
  if (Number.isFinite(ybQuotaVal) && ybQuotaVal > 0) return true;
  return realInGame === 0;
}

export function getPopulationCounts() {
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

export function loadBotsConfig() {
  const dom = cfg.getDomain("bots") || {};
  const fill = dom.fill && typeof dom.fill === "object" ? dom.fill : {};
  const rs = dom.round_skip && typeof dom.round_skip === "object" ? dom.round_skip : {};
  const sk = dom.skills && typeof dom.skills === "object" ? dom.skills : {};
  const arch = dom.archetypes && typeof dom.archetypes === "object" ? dom.archetypes : {};
  const hArch = arch.human && typeof arch.human === "object" ? arch.human : {};
  const zArch = arch.zombie && typeof arch.zombie === "object" ? arch.zombie : {};

  state.botCfg = {
    enabled: Boolean(cfg.get("bots.enabled", dom.enabled ?? true)),
    deferToExternalBots: Boolean(
      cfg.get("bots.defer_to_external_bots", dom.defer_to_external_bots ?? true)
    ),
    targetTotal: Math.trunc(numberSetting("bots.fill.target_total", 15, 0, 32)),
    minBots: Math.trunc(numberSetting("bots.fill.min_bots", 0, 0, 32)),
    maxBots: Math.trunc(numberSetting("bots.fill.max_bots", 24, 0, 32)),
    joinDelaySec: numberSetting("bots.fill.join_delay_sec", 1, 0.1, 60),
    kickPreferDead: Boolean(
      cfg.get("bots.fill.kick_prefer_dead", fill.kick_prefer_dead ?? true)
    ),
    roundSkipEnabled: Boolean(
      cfg.get("bots.round_skip.enabled", rs.enabled ?? true)
    ),
    roundSkipGraceSec: numberSetting(
      "bots.round_skip.grace_seconds",
      2.5,
      0.5,
      60
    ),
    shopEnabled: Boolean(cfg.get("bots.shop.enabled", true)),
    buyDelay: numberSetting("bots.shop.min_buy_delay_sec", 4, 1, 60),
    globalItems: Boolean(
      cfg.get("bots.shop.allow_global_limit_items", true)
    ),
    materiaEnabled: Boolean(cfg.get("bots.materia.enabled", true)),
    materiaYieldRadius: numberSetting(
      "bots.materia.yield_to_real_players_radius",
      180,
      0,
      1000
    ),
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

  if (state.botCfg.maxBots < state.botCfg.minBots) {
    state.botCfg.maxBots = state.botCfg.minBots;
  }

  if (hasBotsApi()) {
    reze.bots.configureLearning({
      enabled:
        state.botCfg.enabled &&
        Boolean(cfg.get("bots.learning.enabled", true)),
      influenceNav: Boolean(
        cfg.get("bots.learning.influence_nav", true)
      ),
      maxNodes: Math.trunc(
        numberSetting("bots.learning.max_nodes_per_map", 2500, 1, 2500)
      ),
      maxEdges: Math.trunc(
        numberSetting("bots.learning.max_edges_per_map", 8000, 1, 8000)
      ),
      sessionDecay: numberSetting(
        "bots.learning.session_decay",
        0.985,
        0.01,
        1
      ),
    });
    if (!state.botCfg.enabled) kickBots("all", "Native bots disabled");
  }
}

export function saveHotReloadState() {
  const metas = {};
  for (let id = 1; id <= MAX_SLOTS; id++) {
    if (state.botMeta[id]) {
      metas[id] = state.botMeta[id];
    }
  }

  reze.state.set("bots.runtime", {
    quotaOverride: state.quotaOverride,
    targetTotalOverride: state.targetTotalOverride,
    nameCursor: state.nameCursor,
    metas,
    trustOverrides: [...state.trustOverrides],
  });
}

export function restoreHotReloadState() {
  const saved = reze.state.get("bots.runtime");
  if (typeof reze.state.del === "function") reze.state.del("bots.runtime");
  if (!saved || typeof saved !== "object") return;

  if (Number.isInteger(saved.quotaOverride)) {
    state.quotaOverride = saved.quotaOverride;
  }
  if (Number.isInteger(saved.targetTotalOverride)) {
    state.targetTotalOverride = saved.targetTotalOverride;
  }
  if (Number.isInteger(saved.nameCursor)) {
    state.nameCursor = saved.nameCursor;
  }

  for (const [id, weight] of Array.isArray(saved.trustOverrides)
    ? saved.trustOverrides
    : []) {
    const p = reze.players.byId(id);
    if (
      p?.connected &&
      !p.bot &&
      Number.isFinite(weight) &&
      weight >= 0 &&
      weight <= 2.5
    ) {
      state.trustOverrides.set(id, weight);
    }
  }

  if (saved.metas && typeof saved.metas === "object" && hasBotsApi()) {
    for (const id of reze.bots.list()) {
      const m = saved.metas[id];
      if (m && typeof m === "object") {
        state.botMeta[id] = {
          ...createDefaultMeta(),
          ...m,
          grenade: null,
          contacts: [],
          navPlan: null,
        };
      } else {
        state.botMeta[id] = createDefaultMeta();
      }

      const tier =
        SKILL_PROFILES[state.botMeta[id].tier] || SKILL_PROFILES.regular;
      reze.bots.setProfile(id, tier);
    }
  }
}

export function applyZombieClassForBot(id, meta) {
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
    state.botMeta[id] = meta;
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
        state.botMeta[id] = null;
        kicked += 1;
      }
      if (sel !== "all" && String(id) === sel) break;
    }
  }
  return kicked;
}

export function pickBotToRemove(managedIds, objectivePos) {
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
      score += state.botCfg.kickPreferDead ? 100000 : 1000;
    }
    if (
      p.team === reze.CsTeam.Spectator ||
      p.team === reze.CsTeam.Unassigned
    ) {
      score += 50000;
    }
    if (objectivePos && p.alive) {
      score += reze.vec.distance(p.origin, objectivePos) * 0.1;
    }
    if (p.alive && materia.getPlayerMateria(id)) {
      score -= 20000;
    }

    if (score > bestScore) {
      bestScore = score;
      bestId = id;
    }
  }
  return bestId;
}

export function reconcilePopulation(now) {
  if (!state.botCfg.enabled || !hasBotsApi()) return;

  const { managedIds, realInGame, unmanagedBots } = getPopulationCounts();
  const hasExplicitQuota = state.quotaOverride >= 0;
  if (
    !hasExplicitQuota &&
    shouldDeferToExternalBots(realInGame, unmanagedBots)
  ) {
    return;
  }

  const quotaManagedIds = managedIds.filter(
    (id) => !state.botMeta[id]?.externalControl
  );
  const currentBots = quotaManagedIds.length;
  const extBots = managedIds.length - currentBots;
  const maxAllowedBySlots = Math.max(
    0,
    reze.server.maxPlayers -
      realInGame -
      unmanagedBots -
      extBots -
      1
  );

  let desiredBots = 0;
  if (hasExplicitQuota) {
    desiredBots = clamp(
      state.quotaOverride,
      0,
      Math.min(32, maxAllowedBySlots)
    );
  } else {
    const targetTotal =
      state.targetTotalOverride >= 0
        ? state.targetTotalOverride
        : state.botCfg.targetTotal;
    const rawNeeded = Math.max(
      0,
      targetTotal - realInGame - unmanagedBots - extBots
    );
    desiredBots = Math.min(
      maxAllowedBySlots,
      clamp(rawNeeded, state.botCfg.minBots, state.botCfg.maxBots)
    );
  }

  if (currentBots < desiredBots) {
    if (now - state.lastJoinTime >= state.botCfg.joinDelaySec) {
      const id = addBot(reze.CsTeam.CT);
      if (id > 0) {
        state.lastJoinTime = now;
      }
    }
  } else if (currentBots > desiredBots) {
    const obj = getCurrentObjectivePoint();
    const victimId = pickBotToRemove(
      quotaManagedIds,
      obj ? obj.position : null
    );
    if (victimId > 0) {
      reze.bots.kick(victimId, "Making room for players");
      state.botMeta[victimId] = null;
    }
  }
}

export function stopAllCommands() {
  for (const id of hasBotsApi() ? reze.bots.list() : []) {
    reze.bots.setCommand(id, {
      mode: "idle",
      fire: false,
      altFire: false,
      use: false,
      hasMoveGoal: false,
    });
    if (state.botMeta[id]) {
      state.botMeta[id].grenade = null;
      state.botMeta[id].contacts = [];
      state.botMeta[id].lastCommand = null;
      state.botMeta[id].lastCommandAt = -10;
    }
  }
}

export function invalidateLearning(id) {
  if (!(id >= 1 && id <= MAX_SLOTS)) return;

  reze.bots.invalidatePlayerLearning(id);
  for (const [key, ev] of state.pendingOutcomes) {
    if (ev.playerId === id) state.pendingOutcomes.delete(key);
  }
  for (const [key, ev] of state.realThrows) {
    if (ev.playerId === id) state.realThrows.delete(key);
  }

  const meta = state.botMeta[id];
  if (meta) {
    meta.grenade = null;
    meta.contacts = [];
    meta.navPlan = null;
    meta.lastCommand = null;
    meta.lastCommandAt = -10;
    meta.spawnOrigin = null;
    meta.nextBuyAt =
      reze.server.gameTime + state.botCfg.buyDelay + Math.random() * 8;
    reze.bots.setCommand(id, {
      mode: "idle",
      hasMoveGoal: false,
      fire: false,
    });
  }
}

/**
 * Returns whether a round containing no active or respawn-pending real players
 * has exceeded the configured grace period.
 */
export function evaluateRoundSkip(
  now = reze.server.gameTime,
  players = null
) {
  const list = Array.isArray(players) ? players : reze.players.all();
  let realPlayersInTeams = 0;
  let realHumansAlive = 0;
  let realZombiesAlive = 0;
  let realPendingRespawn = 0;

  for (const p of list) {
    if (!p || p.bot || p.hltv) continue;
    const csTeam = p.team;
    if (csTeam !== reze.CsTeam.CT && csTeam !== reze.CsTeam.Terrorist) {
      continue;
    }

    realPlayersInTeams += 1;
    if (p.alive) {
      if (core.isHuman(p.id)) realHumansAlive += 1;
      else if (core.isZombie(p.id)) realZombiesAlive += 1;
      else if (csTeam === reze.CsTeam.CT) realHumansAlive += 1;
      else if (csTeam === reze.CsTeam.Terrorist) realZombiesAlive += 1;
    } else if (core.isPendingRespawn(p.id)) {
      realPendingRespawn += 1;
    }
  }

  const eligible =
    state.botCfg.roundSkipEnabled &&
    realPlayersInTeams > 0 &&
    realHumansAlive === 0 &&
    realZombiesAlive === 0 &&
    realPendingRespawn === 0;

  if (!eligible) {
    state.roundSkipStartAt = 0;
    return {
      shouldSkip: false,
      realPlayersInTeams,
      realHumansAlive,
      realZombiesAlive,
      realPendingRespawn,
    };
  }

  if (state.roundSkipStartAt <= 0) {
    state.roundSkipStartAt = now;
  }
  const elapsed = now - state.roundSkipStartAt;
  return {
    shouldSkip: elapsed >= state.botCfg.roundSkipGraceSec,
    realPlayersInTeams,
    realHumansAlive,
    realZombiesAlive,
    realPendingRespawn,
  };
}

export function tickRoundSkipGuard(now) {
  if (core.getState() !== core.State.ACTIVE || state.roundSkipFired) {
    state.roundSkipStartAt = 0;
    return;
  }

  const res = evaluateRoundSkip(now);
  if (res.shouldSkip) {
    state.roundSkipFired = true;
    reze.hud.chat(
      0,
      "^4[ReZE]^1 All real players eliminated — skipping bot round."
    );
    core.endRound(core.WinReason.DRAW);
  }
}

export function getBotMeta(id) {
  return id >= 1 && id <= MAX_SLOTS ? state.botMeta[id] : null;
}

export function setExternalControl(id, enabled) {
  if (id < 1 || id > MAX_SLOTS) return false;
  if (!state.botMeta[id]) {
    state.botMeta[id] = createDefaultMeta();
  }
  state.botMeta[id].externalControl = Boolean(enabled);
  return true;
}

export function getStatus() {
  const { managedIds, realInGame, unmanagedBots } = getPopulationCounts();
  return {
    enabled: state.botCfg.enabled,
    externalBotPlugin: shouldDeferToExternalBots(
      realInGame,
      unmanagedBots
    ),
    quotaOverride: state.quotaOverride,
    targetTotal:
      state.targetTotalOverride >= 0
        ? state.targetTotalOverride
        : state.botCfg.targetTotal,
    managedCount: managedIds.length,
    managedIds,
    roundSkipEnabled: state.botCfg.roundSkipEnabled,
    roundSkipGraceSec: state.botCfg.roundSkipGraceSec,
  };
}
