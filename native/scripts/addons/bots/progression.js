import { INTERACTIVE_BUTTON_CLASSNAMES } from "../../core/constants.js";

const BUTTON_USE_COOLDOWN_SEC = 1.5;
const SF_DOOR_TOGGLE = 32;
const ESCAPE_VEHICLE_RE = /(rescate|rescue|escape|heli|chopper|boat|ship|evac|final)/i;

function selectPrimaryEscapeVehicle(vehicles, isActivatedFn) {
  const candidates = (Array.isArray(vehicles) ? vehicles : []).filter(
    (v) => v?.isEscapeVehicle && v.boardingOrigin
  );
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];
  const named = candidates.filter((v) => ESCAPE_VEHICLE_RE.test(String(v.targetname || "")));
  const pool = named.length > 0 ? named : candidates;
  if (pool.length === 1) return pool[0];
  const active = pool.find(
    (v) =>
      isActivatedFn(v) ||
      (Array.isArray(v.activators) && v.activators.some((act) => isActivatedFn(act)))
  );
  return active || pool[0];
}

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
  let cachedGraph = undefined;
  let cachedEntities = undefined;
  let cachedObjectives = undefined;

  function invalidateTargetCache() {
    cachedStageKey = null;
    cachedTarget = null;
    cachedButton = null;
    cachedButtonResolvedKey = null;
  }

  function invalidateBspCache() {
    cachedGraph = undefined;
    cachedEntities = undefined;
    cachedObjectives = undefined;
    invalidateTargetCache();
  }

  function getCausalGraph() {
    if (cachedGraph === undefined) {
      cachedGraph =
        typeof reze.bsp?.getCausalGraph === "function" ? reze.bsp.getCausalGraph() : null;
    }
    return cachedGraph;
  }

  function getEntities() {
    if (cachedEntities === undefined) {
      const list = typeof reze.bsp?.getEntities === "function" ? reze.bsp.getEntities() : [];
      cachedEntities = Array.isArray(list) ? list : [];
    }
    return cachedEntities;
  }

  function getObjectives() {
    if (cachedObjectives === undefined) {
      const list = typeof reze.bsp?.getObjectives === "function" ? reze.bsp.getObjectives() : [];
      cachedObjectives = Array.isArray(list) ? list : [];
    }
    return cachedObjectives;
  }

  function resetRound() {
    activatedTargets.clear();
    lastButtonAttempts.clear();
    lastTriggerOrigin = null;
    invalidateBspCache();
  }

  function recordKey(key) {
    const clean = String(key || "").trim().toLowerCase();
    if (clean) activatedTargets.add(clean);
  }

  function isActivated(item = {}) {
    const {
      targetname,
      bspIndex,
      entityId,
      activatorTargetname,
      activatorBspIndex,
      model,
      targetBspIndices,
    } = item;
    const tn = String(targetname || activatorTargetname || "").trim().toLowerCase();
    if (tn && activatedTargets.has(tn)) return true;
    const bsp = Number(bspIndex ?? activatorBspIndex) || 0;
    if (bsp > 0 && activatedTargets.has(`bsp:${bsp}`)) return true;
    const ent = Number(entityId) || 0;
    if (ent > 0 && activatedTargets.has(`ent:${ent}`)) return true;
    const mod = String(model || "").trim().toLowerCase();
    if (mod && activatedTargets.has(`model:${mod}`)) return true;
    if (
      Array.isArray(targetBspIndices) &&
      targetBspIndices.length > 0 &&
      targetBspIndices.every((idx) => Number(idx) > 0 && activatedTargets.has(`bsp:${Number(idx)}`))
    ) {
      return true;
    }
    return false;
  }

  function targetForName(targetname) {
    const name = String(targetname || "").trim();
    if (!name) return null;
    const entities = getEntities();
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

  function markActivated({ targetname, target, model, entityId, bspIndex, origin } = {}) {
    recordKey(targetname);
    if (Number(bspIndex) > 0) activatedTargets.add(`bsp:${Number(bspIndex)}`);
    if (Number(entityId) > 0) activatedTargets.add(`ent:${Number(entityId)}`);
    const mod = String(model || "").trim().toLowerCase();
    if (mod) activatedTargets.add(`model:${mod}`);

    const entities = getEntities();
    const cleanTn = String(targetname || "").trim().toLowerCase();
    const matchedEnt =
      entities.find(
        (e) =>
          (Number(bspIndex) > 0 && Number(e?.bspIndex) === Number(bspIndex)) ||
          (mod && String(e?.model || "").trim().toLowerCase() === mod) ||
          (cleanTn && String(e?.targetname || "").trim().toLowerCase() === cleanTn)
      ) || null;
    if (Number(matchedEnt?.bspIndex) > 0) {
      activatedTargets.add(`bsp:${Number(matchedEnt.bspIndex)}`);
    }

    const buttons = Array.isArray(getCausalGraph()?.buttons) ? getCausalGraph().buttons : [];
    const matchedBtn = buttons.find(
      (b) =>
        (Number(bspIndex) > 0 && Number(b?.bspIndex) === Number(bspIndex)) ||
        (matchedEnt && Number(b?.bspIndex) === Number(matchedEnt.bspIndex)) ||
        (mod && String(b?.model || "").trim().toLowerCase() === mod) ||
        (cleanTn && String(b?.targetname || "").trim().toLowerCase() === cleanTn)
    );
    if (Array.isArray(matchedBtn?.targetBspIndices)) {
      for (const idx of matchedBtn.targetBspIndices) {
        if (Number(idx) > 0) activatedTargets.add(`bsp:${Number(idx)}`);
      }
    }
    if (target && !matchedBtn) recordKey(target);

    const hasNonZeroOrigin =
      origin && Number.isFinite(origin.x) && (origin.x !== 0 || origin.y !== 0 || origin.z !== 0);
    if (hasNonZeroOrigin) {
      lastTriggerOrigin = { ...origin };
    } else if (matchedEnt?.centroid || matchedEnt?.origin) {
      lastTriggerOrigin = { ...(matchedEnt.centroid || matchedEnt.origin) };
    } else if (targetname) {
      const resolved = targetForName(targetname);
      if (resolved?.origin) lastTriggerOrigin = { ...resolved.origin };
    }
    invalidateTargetCache();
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
      target: String(button?.target || ""),
      model: String(button?.model || ""),
      targetBspIndices: Array.isArray(button?.targetBspIndices) ? [...button.targetBspIndices] : [],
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

    const primaryEscapeVeh = selectPrimaryEscapeVehicle(vehicles, isActivated);
    if (
      primaryEscapeVeh &&
      (isActivated(primaryEscapeVeh) ||
        (Array.isArray(primaryEscapeVeh.activators) &&
          primaryEscapeVeh.activators.some((act) => isActivated(act))))
    ) {
      return null;
    }

    const entities = getEntities();
    const toggleDoorIndices = new Set();
    for (const e of entities) {
      const cls = String(e?.classname || "").toLowerCase();
      if (
        (cls === "func_door" || cls === "func_door_rotating") &&
        (Number(e.spawnflags) & SF_DOOR_TOGGLE) !== 0 &&
        Number(e.bspIndex) > 0
      ) {
        toggleDoorIndices.add(Number(e.bspIndex));
      }
    }

    const closedDoorIndices = new Set(
      doors
        .filter((d) => d && !d.startOpen && !toggleDoorIndices.has(Number(d.bspIndex) || 0))
        .map((d) => Number(d.bspIndex) || 0)
    );
    const vehicleIndices = new Set(
      vehicles
        .filter((v) => v && !v.isEscapeVehicle && !primaryEscapeVeh)
        .map((v) => Number(v.bspIndex) || 0)
    );
    const primaryVehBsp = Number(primaryEscapeVeh?.bspIndex) || 0;
    const escapeObjs = objectives.filter((o) => o?.isEscape);
    const defendObjs = objectives.filter((o) => !o?.isEscape && Number(o?.defendSeconds) > 0);
    const spawnPos = humanSpawnCentroid(entities);

    const candidates = [];
    for (const button of buttons) {
      if (button?.method !== "use" || isActivated(button)) continue;
      if (escapeObjs.some((obj) => linksToObjective(button, obj))) continue;

      const targets = Array.isArray(button.targetBspIndices) ? button.targetBspIndices : [];
      if (primaryVehBsp > 0 && targets.some((idx) => Number(idx) === primaryVehBsp)) continue;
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
    const v = selectPrimaryEscapeVehicle(vehicles, isActivated);
    if (v) {
      const vIdx = Number(v.bspIndex) || 0;
      const vName = String(v.targetname || "").trim().toLowerCase();
      const summonButtons = buttons.filter(
        (b) =>
          b?.method === "use" &&
          ((vIdx > 0 && Array.isArray(b.targetBspIndices) && b.targetBspIndices.some((idx) => Number(idx) === vIdx)) ||
            (vName.length > 0 && String(b.target || "").trim().toLowerCase() === vName))
      );
      if (summonButtons.length === 1) {
        const summonBtn = summonButtons[0];
        if (!isActivated(summonBtn)) {
          return makeButtonTarget(summonBtn);
        }
        const summonedFar =
          summonBtn.position &&
          distSq(summonBtn.position, v.boardingOrigin) > 700 * 700;
        if (summonedFar) {
          const wps = Array.isArray(v.waypoints) ? v.waypoints : [];
          const slowMax = Math.max(25, Number(v.speed || 100) * 0.5);
          const nearWps = wps
            .filter((wp) => wp?.origin && distSq(wp.origin, summonBtn.position) <= 2000 * 2000)
            .sort((a, b) => distSq(a.origin, summonBtn.position) - distSq(b.origin, summonBtn.position));
          const slowWp = nearWps.find((wp) => Number(wp.speed) > 0 && Number(wp.speed) < slowMax);
          const boardingWp =
            slowWp ||
            nearWps.find((wp) => distSq(wp.origin, summonBtn.position) <= 1600 * 1600) ||
            null;
          if (!boardingWp) {
            return makeButtonTarget(summonBtn);
          }
          return {
            targetname: String(v.targetname || ""),
            model: String(v.model || ""),
            classname: String(v.classname || "func_tracktrain"),
            bspIndex: Number(v.bspIndex) || 0,
            origin: { ...boardingWp.origin },
            stagingWait: true,
          };
        }
      }
      return {
        targetname: String(v.targetname || ""),
        model: String(v.model || ""),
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

    const objList = getObjectives();
    const graph = getCausalGraph();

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

  function entityCenterOrigin(entity) {
    const o = entity?.origin;
    const hasOrigin = Boolean(o && (o.x !== 0 || o.y !== 0 || o.z !== 0));
    const mins = entity?.mins;
    const maxs = entity?.maxs;
    const hasBounds = Boolean(
      mins && maxs && (maxs.x > mins.x || maxs.y > mins.y || maxs.z > mins.z)
    );
    if (hasBounds) {
      const base = hasOrigin ? o : { x: 0, y: 0, z: 0 };
      return {
        x: base.x + (Number(mins.x) + Number(maxs.x)) * 0.5,
        y: base.y + (Number(mins.y) + Number(maxs.y)) * 0.5,
        z: base.z + (Number(mins.z) + Number(maxs.z)) * 0.5,
      };
    }
    return hasOrigin ? o : null;
  }

  function findLiveButton(target) {
    const classname = String(target?.classname || "").toLowerCase();
    if (
      (!target?.model && !target?.targetname && !target?.target) ||
      !INTERACTIVE_BUTTON_CLASSNAMES.includes(classname) ||
      typeof reze.entities?.findByClass !== "function"
    ) {
      return null;
    }
    const candidates = reze.entities.findByClass(classname);
    let live = [];
    if (target.model) {
      live = candidates.filter((entity) => String(entity?.model || "") === target.model);
    }
    if (live.length === 0 && target.targetname) {
      const tn = target.targetname.toLowerCase();
      live = candidates.filter((entity) => String(entity?.targetname || "").toLowerCase() === tn);
    }
    if (live.length === 0 && target.origin) {
      const tgt = String(target.target || "").trim().toLowerCase();
      live = candidates.filter((entity) => {
        if (tgt && String(entity?.target || "").trim().toLowerCase() !== tgt) return false;
        const c = entityCenterOrigin(entity);
        return c && distSq(c, target.origin) <= 48 * 48;
      });
    }
    return live.length === 1 ? live[0] : null;
  }

  function resolveLiveButton(target) {
    if (!target?.model && !target?.targetname && !target?.target) return null;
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
    if (!target || isActivated(target)) return;
    const button = resolveLiveButton(target);
    if (!button?.valid) return;

    const liveOrigin = button.origin;
    const hasLiveOrigin = Boolean(
      liveOrigin && (liveOrigin.x !== 0 || liveOrigin.y !== 0 || liveOrigin.z !== 0)
    );
    const buttonOrigin = hasLiveOrigin ? liveOrigin : target.origin;
    const mins = button.mins;
    const maxs = button.maxs;
    const hasBounds = Boolean(
      mins && maxs && (maxs.x > mins.x || maxs.y > mins.y || maxs.z > mins.z)
    );
    const ox = hasLiveOrigin ? Number(liveOrigin.x) || 0 : 0;
    const oy = hasLiveOrigin ? Number(liveOrigin.y) || 0 : 0;
    const oz = hasLiveOrigin ? Number(liveOrigin.z) || 0 : 0;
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
      const reachSq = hasBounds
        ? distSq(player.origin, {
            x: Math.max(ox + Number(mins.x), Math.min(player.origin.x, ox + Number(maxs.x))),
            y: Math.max(oy + Number(mins.y), Math.min(player.origin.y, oy + Number(maxs.y))),
            z: Math.max(oz + Number(mins.z), Math.min(player.origin.z, oz + Number(maxs.z))),
          })
        : distSq(player.origin, buttonOrigin);
      if (reachSq > radiusSquared) continue;

      const eye = {
        x: player.origin.x,
        y: player.origin.y,
        z: player.origin.z + (Number(player.viewOfs?.z) || 28),
      };
      const trace = reze.entities.traceLine?.(eye, buttonOrigin, id, true);
      if (!trace || trace.startSolid || trace.allSolid ||
          (trace.hitEnt !== button.id && Number(trace.fraction) < 0.99)) {
        continue;
      }
      const key = `${roundKey}:${director.getStage?.() ?? 0}:${button.id}:${id}`;
      if (now - (lastButtonAttempts.get(key) ?? -Infinity) < BUTTON_USE_COOLDOWN_SEC) continue;
      lastButtonAttempts.set(key, now);
      reze.entities.useEntity(button.id, id);
      break;
    }
  }

  function getActiveCatchupTeleports() {
    const graph = getCausalGraph();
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
    invalidateTargetCache,
    invalidateBspCache,
    resetRound,
    markActivated,
    isActivated,
    getCausalGraph,
    getEntities,
    getActiveTarget,
    getDefendAnchor,
    pressActiveButton,
    getActiveCatchupTeleports,
  };
}
