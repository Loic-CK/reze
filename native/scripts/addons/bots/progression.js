import { INTERACTIVE_BUTTON_CLASSNAMES } from "../../core/constants.js";

const BUTTON_USE_COOLDOWN_SEC = 1.5;

function distSq(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

function humanSpawnCentroid(entities) {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let count = 0;
  for (const ent of entities) {
    const cls = String(ent?.classname || "").toLowerCase();
    if (cls === "info_player_start" || cls === "info_player_counterterrorist") {
      const org = ent.origin || ent.centroid;
      if (!org) continue;
      sx += Number(org.x) || 0;
      sy += Number(org.y) || 0;
      sz += Number(org.z) || 0;
      count += 1;
    }
  }
  return count > 0 ? { x: sx / count, y: sy / count, z: sz / count } : null;
}

export function createProgression({ reze, cfg, core, director, isMovementHeld, getConfig }) {
  const activatedTargets = new Set();
  const lastButtonAttempts = new Map();
  let lastTriggerOrigin = null;
  let cachedStageKey = null;
  let cachedTarget = null;
  let cachedButton = null;
  let cachedButtonResolvedKey = null;

  function invalidateCache() {
    cachedStageKey = null;
    cachedTarget = null;
    cachedButton = null;
    cachedButtonResolvedKey = null;
  }

  function resetRound() {
    activatedTargets.clear();
    lastButtonAttempts.clear();
    lastTriggerOrigin = null;
    invalidateCache();
  }

  function recordKey(key) {
    const clean = String(key || "").trim().toLowerCase();
    if (clean) activatedTargets.add(clean);
  }

  function isActivated({ targetname, bspIndex, entityId, activatorTargetname, activatorBspIndex } = {}) {
    const tn = String(targetname || activatorTargetname || "").trim().toLowerCase();
    if (tn && activatedTargets.has(tn)) return true;
    const bsp = Number(bspIndex ?? activatorBspIndex) || 0;
    if (bsp > 0 && activatedTargets.has(`bsp:${bsp}`)) return true;
    const ent = Number(entityId) || 0;
    if (ent > 0 && activatedTargets.has(`ent:${ent}`)) return true;
    return false;
  }

  function targetForName(targetname) {
    const name = String(targetname || "").trim();
    if (!name) return null;
    const entities = typeof reze.bsp?.getEntities === "function" ? reze.bsp.getEntities() : [];
    const entity = entities.find((candidate) =>
      String(candidate?.targetname || "").trim().toLowerCase() === name.toLowerCase()
    );
    const position = entity?.centroid || entity?.origin;
    if (!position) return null;
    return {
      targetname: String(entity.targetname || name),
      classname: String(entity.classname || ""),
      bspIndex: Number(entity.bspIndex) || 0,
      origin: { ...position },
    };
  }

  function markActivated({ targetname, entityId, bspIndex, origin } = {}) {
    recordKey(targetname);
    if (Number(bspIndex) > 0) activatedTargets.add(`bsp:${Number(bspIndex)}`);
    if (Number(entityId) > 0) activatedTargets.add(`ent:${Number(entityId)}`);
    const hasNonZeroOrigin =
      origin && Number.isFinite(origin.x) && (origin.x !== 0 || origin.y !== 0 || origin.z !== 0);
    if (hasNonZeroOrigin) {
      lastTriggerOrigin = { ...origin };
    } else if (targetname) {
      const resolved = targetForName(targetname);
      if (resolved?.origin) lastTriggerOrigin = { ...resolved.origin };
    }
    invalidateCache();
  }

  function linksToObjective(button, objective) {
    const bIdx = Number(button?.bspIndex) || 0;
    const oIdx = Number(objective?.bspIndex) || 0;
    const bName = String(button?.targetname || "").trim().toLowerCase();
    const oName = String(objective?.targetname || "").trim().toLowerCase();
    return (
      (Array.isArray(button?.targetBspIndices) &&
        button.targetBspIndices.some((index) => Number(index) === oIdx)) ||
      (bIdx > 0 && bIdx === oIdx) ||
      (bName.length > 0 && bName === oName)
    );
  }

  function makeButtonTarget(button, fallbackObj = null) {
    const position = button?.position || fallbackObj?.position;
    if (!position) return null;
    return {
      targetname: String(button?.targetname || fallbackObj?.targetname || ""),
      classname: String(button?.classname || fallbackObj?.classname || "func_button"),
      bspIndex: Number(button?.bspIndex) || Number(fallbackObj?.bspIndex) || 0,
      origin: { ...position },
    };
  }

  function intermediateButtonTarget(objectives, graph) {
    const buttons = Array.isArray(graph?.buttons) ? graph.buttons : [];
    const doors = Array.isArray(graph?.doors) ? graph.doors : [];
    const vehicles = Array.isArray(graph?.vehicles) ? graph.vehicles : [];
    if (buttons.length === 0) return null;

    const closedDoorIndices = new Set(
      doors.filter((d) => d && !d.startOpen).map((d) => Number(d.bspIndex) || 0)
    );
    const vehicleIndices = new Set(vehicles.map((v) => Number(v?.bspIndex) || 0));
    const escapeObjs = objectives.filter((o) => o?.isEscape);
    const defendObjs = objectives.filter((o) => !o?.isEscape && Number(o?.defendSeconds) > 0);
    const entities = typeof reze.bsp?.getEntities === "function" ? reze.bsp.getEntities() : [];
    const spawnPos = humanSpawnCentroid(entities);

    const candidates = [];
    for (const button of buttons) {
      if (button?.method !== "use" || isActivated(button)) continue;
      if (escapeObjs.some((obj) => linksToObjective(button, obj))) continue;

      const targets = Array.isArray(button.targetBspIndices) ? button.targetBspIndices : [];
      const opensDoor = targets.some((idx) => closedDoorIndices.has(Number(idx)));
      const startsVehicle = targets.some((idx) => vehicleIndices.has(Number(idx)));
      const linkedDefend = defendObjs.find((obj) => linksToObjective(button, obj)) || null;
      if (!opensDoor && !startsVehicle && !linkedDefend) continue;

      const target = makeButtonTarget(button, linkedDefend);
      if (!target) continue;
      const order = linkedDefend ? Number(linkedDefend.order) || 9999 : 9999;
      const spawnDist = spawnPos ? distSq(spawnPos, target.origin) : 0;
      candidates.push({ target, order, spawnDist });
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => a.order - b.order || a.spawnDist - b.spawnDist);
    return candidates[0].target;
  }

  function escapeFallbackTarget(objectives, graph) {
    const buttons = Array.isArray(graph?.buttons) ? graph.buttons : [];
    const matches = [];
    for (const objective of objectives) {
      if (!objective?.isEscape) continue;
      for (const button of buttons) {
        if (button?.method === "use" && linksToObjective(button, objective)) {
          matches.push({ objective, button });
        }
      }
    }
    if (matches.length === 1) {
      return makeButtonTarget(matches[0].button, matches[0].objective);
    }
    if (matches.length > 1) return null;

    const vehicles = Array.isArray(graph?.vehicles) ? graph.vehicles : [];
    const escapeVehicles = vehicles.filter((v) => v?.isEscapeVehicle && v.boardingOrigin);
    if (escapeVehicles.length === 1) {
      const v = escapeVehicles[0];
      return {
        targetname: String(v.targetname || ""),
        classname: String(v.classname || "func_tracktrain"),
        bspIndex: Number(v.bspIndex) || 0,
        origin: { ...v.boardingOrigin },
      };
    }

    const escapeObjs = objectives.filter((o) => o?.isEscape && o.position);
    if (escapeObjs.length === 1) {
      const o = escapeObjs[0];
      return {
        targetname: String(o.targetname || ""),
        classname: String(o.classname || "trigger_once"),
        bspIndex: Number(o.bspIndex) || 0,
        origin: { ...o.position },
      };
    }

    const zones = cfg.get?.("director.escape_zones", []);
    if (Array.isArray(zones) && zones.length > 0 && zones[0]?.mins && zones[0]?.maxs) {
      const z = zones[0];
      const min = Array.isArray(z.mins)
        ? { x: Number(z.mins[0]), y: Number(z.mins[1]), z: Number(z.mins[2]) }
        : z.mins;
      const max = Array.isArray(z.maxs)
        ? { x: Number(z.maxs[0]), y: Number(z.maxs[1]), z: Number(z.maxs[2]) }
        : z.maxs;
      return {
        targetname: String(z.label || "escape_zone"),
        classname: "trigger_multiple",
        bspIndex: 0,
        origin: {
          x: (Number(min.x) + Number(max.x)) * 0.5,
          y: (Number(min.y) + Number(max.y)) * 0.5,
          z: (Number(min.z) + Number(max.z)) * 0.5,
        },
      };
    }
    return null;
  }

  function computeStageTarget() {
    const flow = director.getStageFlow?.();
    if (flow && Array.isArray(flow.stages) && flow.stages.length > 0) {
      const stage = Number(director.getStage?.() ?? 1);
      const rule = flow.stages.find((entry) => Number(entry.order) === stage);
      return targetForName(rule?.targetname);
    }

    const objectives = typeof reze.bsp?.getObjectives === "function" ? reze.bsp.getObjectives() : [];
    const graph = typeof reze.bsp?.getCausalGraph === "function" ? reze.bsp.getCausalGraph() : null;
    const objList = Array.isArray(objectives) ? objectives : [];

    if (getConfig().tactics.enabled) {
      const intermediate = intermediateButtonTarget(objList, graph);
      if (intermediate) return intermediate;
    }
    return escapeFallbackTarget(objList, graph);
  }

  function getActiveTarget(roundKey) {
    const flow = director.getStageFlow?.();
    const hasFlow = Boolean(flow && Array.isArray(flow.stages) && flow.stages.length > 0);
    const stage = hasFlow ? Number(director.getStage?.() ?? 1) : 0;
    const key = `${roundKey}:${stage}:${activatedTargets.size}:${hasFlow ? "flow" : "auto"}`;
    if (cachedStageKey === key) return cachedTarget;
    cachedStageKey = key;
    cachedTarget = computeStageTarget();
    cachedButton = null;
    cachedButtonResolvedKey = null;
    return cachedTarget;
  }

  function findLiveButton(target) {
    const classname = String(target?.classname || "").toLowerCase();
    if (
      !target?.targetname ||
      !INTERACTIVE_BUTTON_CLASSNAMES.includes(classname) ||
      typeof reze.entities?.findByClass !== "function"
    ) {
      return null;
    }
    const live = reze.entities.findByClass(classname).filter((entity) =>
      String(entity?.targetname || "").toLowerCase() === target.targetname.toLowerCase()
    );
    return live.length === 1 ? live[0] : null;
  }

  function resolveLiveButton(target) {
    if (!target?.targetname) return null;
    if (cachedButton?.valid) return cachedButton;
    if (cachedButtonResolvedKey === cachedStageKey && cachedButton === null) return null;
    cachedButton = findLiveButton(target);
    cachedButtonResolvedKey = cachedStageKey;
    return cachedButton;
  }

  function pressActiveButton(roundKey) {
    const behavior = getConfig().behavior;
    if (!behavior.pressEscapeButtons || isMovementHeld()) return;
    const target = getActiveTarget(roundKey);
    const button = resolveLiveButton(target);
    if (!target || !button?.valid) return;

    const liveOrigin = button.origin;
    const buttonOrigin =
      liveOrigin && (liveOrigin.x !== 0 || liveOrigin.y !== 0 || liveOrigin.z !== 0)
        ? liveOrigin
        : target.origin;
    const now = Number(reze.server.gameTime) || 0;
    const radiusSquared = behavior.buttonUseRadius * behavior.buttonUseRadius;

    for (const id of reze.bots.list?.() || []) {
      const player = reze.players.byId(id);
      if (
        !player?.connected ||
        !player.alive ||
        player.hltv ||
        core.isZombie?.(id) ||
        (typeof reze.bots.isBot === "function" && !reze.bots.isBot(id))
      ) {
        continue;
      }
      if (distSq(player.origin, buttonOrigin) > radiusSquared) continue;

      const eye = {
        x: player.origin.x,
        y: player.origin.y,
        z: player.origin.z + (Number(player.viewOfs?.z) || 28),
      };
      const trace = reze.entities.traceLine?.(eye, buttonOrigin, id, false);
      if (!trace || trace.startSolid || trace.allSolid ||
          (trace.hitEnt !== button.id && Number(trace.fraction) < 0.99)) {
        continue;
      }
      const key = `${roundKey}:${director.getStage?.() ?? 0}:${button.id}:${id}`;
      if (now - (lastButtonAttempts.get(key) ?? -Infinity) < BUTTON_USE_COOLDOWN_SEC) continue;
      lastButtonAttempts.set(key, now);
      reze.entities.useEntity(button.id, id);
    }
  }

  function getActiveCatchupTeleports() {
    const graph = typeof reze.bsp?.getCausalGraph === "function" ? reze.bsp.getCausalGraph() : null;
    const teleports = Array.isArray(graph?.teleports) ? graph.teleports : [];
    return teleports.filter((tp) =>
      tp?.hasDestination &&
      (!tp.startsDisabled ||
        (Array.isArray(tp.activators) && tp.activators.some((act) => isActivated(act))))
    );
  }

  function getDefendAnchor(roundKey) {
    return lastTriggerOrigin || getActiveTarget(roundKey)?.origin || null;
  }

  return {
    invalidateCache,
    resetRound,
    markActivated,
    isActivated,
    getActiveTarget,
    getDefendAnchor,
    pressActiveButton,
    getActiveCatchupTeleports,
  };
}
