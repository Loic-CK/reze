import * as i18n from "../../core/i18n.js";

export function createBossZoneModule({ deps, helpers, constants, state, presets, callbacks }) {
  const { reze, cfg, core, zoneEditor, director, objectives } = deps;
  const { clamp, numOrUndef, toVec3, broadcastDhud, outPrint, isTriggerStateAllowed } = helpers;
  const {
    TRIGGER_MODES,
    ZONE_MIN_RADIUS,
    ZONE_MAX_RADIUS,
    ZONE_MIN_BASE_HP,
    ZONE_MAX_BASE_HP,
    ZONE_MAX_HP_PER_HUMAN,
    ZONE_MIN_SPEED,
    ZONE_MAX_SPEED,
    ZONE_MAX_TRIGGER_DELAY,
    DEFAULT_ARENA_RADIUS,
    TEST_BOSS_TIMEOUT_MS,
    RING_SEGMENTS,
  } = constants;
  const { PRESETS, PRESET_KEYS } = presets;
  const { isEnabled, spawnBoss, despawnBoss } = callbacks;
  const activeBosses = state.activeBosses;
  const firedZoneIds = state.firedZoneIds;
  const zoneTriggerBoxes = state.zoneTriggerBoxes;
  const pendingTriggerTimers = state.pendingTriggerTimers;

  function normalizeBossZone(raw, idx = 0) {
    const r = raw && typeof raw === "object" ? raw : {};
    const i = Number.isFinite(Number(idx)) ? Math.max(0, Math.floor(Number(idx))) : 0;

    const presetKey =
      typeof r.preset === "string" && PRESETS[r.preset.toLowerCase()] ? r.preset.toLowerCase() : "gargantua";
    const preset = PRESETS[presetKey];
    const origin = toVec3(r.origin) || { x: 0, y: 0, z: 0 };
    const floorZ = numOrUndef(r.floorZ, r.floor_z, origin.z - 36) ?? origin.z - 36;

    return {
      id: typeof r.id === "string" && r.id ? r.id : "zone_" + (i + 1),
      label: typeof r.label === "string" && r.label ? r.label : i === 0 ? "Boss Arena" : "Boss Arena " + (i + 1),
      preset: presetKey,
      origin,
      floorZ,
      arenaRadius: clamp(numOrUndef(r.arenaRadius, r.arena_radius, DEFAULT_ARENA_RADIUS) ?? DEFAULT_ARENA_RADIUS, ZONE_MIN_RADIUS, ZONE_MAX_RADIUS),
      baseHp: clamp(numOrUndef(r.baseHp, r.base_hp, preset.baseHp) ?? preset.baseHp, ZONE_MIN_BASE_HP, ZONE_MAX_BASE_HP),
      hpPerHuman: clamp(numOrUndef(r.hpPerHuman, r.hp_per_human, preset.hpPerHuman) ?? preset.hpPerHuman, 0, ZONE_MAX_HP_PER_HUMAN),
      moveSpeed: clamp(numOrUndef(r.moveSpeed, r.move_speed, preset.moveSpeed) ?? preset.moveSpeed, ZONE_MIN_SPEED, ZONE_MAX_SPEED),
      trigger: TRIGGER_MODES.includes(r.trigger) ? r.trigger : "proximity_box",
      bspTargetname: String(r.bspTargetname ?? r.bsp_targetname ?? ""),
      triggerDelaySec: clamp(numOrUndef(r.triggerDelaySec, r.trigger_delay_sec, 0) ?? 0, 0, ZONE_MAX_TRIGGER_DELAY),
      patrolMode: objectives.normalizePatrolMode(r.patrolMode ?? r.patrol_mode),
      waypoints: objectives.normalizeWaypoints(r.waypoints),
      gate: objectives.normalizeGate(r.gate),
      lockEscape: r.lockEscape !== undefined ? Boolean(r.lockEscape) : r.lock_escape !== undefined ? Boolean(r.lock_escape) : true,
      autoWinOnKill: Boolean(r.autoWinOnKill ?? r.auto_win_on_kill ?? false),
      holdMapTrigger: Boolean(r.holdMapTrigger ?? r.hold_map_trigger ?? false),
      structures: typeof objectives.normalizeStructures === "function" ? objectives.normalizeStructures(r.structures) : [],
      humanTeleport: typeof objectives.normalizeTeleportPoint === "function" ? objectives.normalizeTeleportPoint(r.humanTeleport ?? r.human_teleport) : null,
      humanExitTeleport: objectives.normalizeTeleportPoint(raw?.humanExitTeleport ?? raw?.human_exit_teleport),
      zombieTeleport: typeof objectives.normalizeTeleportPoint === "function" ? objectives.normalizeTeleportPoint(r.zombieTeleport ?? r.zombie_teleport) : null,
    };
  }

  function createBossZoneFromTwoPoints(spawnPos, edgePos, opts = {}) {
    const sp = toVec3(spawnPos) || { x: 0, y: 0, z: 0 };
    const ep = toVec3(edgePos) || sp;
    const o = opts && typeof opts === "object" ? opts : {};
    const existingCount = Number.isFinite(Number(o.existingCount))
      ? Math.max(0, Math.floor(Number(o.existingCount)))
      : state.bossZones.length;

    const trFloor = reze.entities.traceLine(
      { x: sp.x, y: sp.y, z: sp.z + 48 },
      { x: sp.x, y: sp.y, z: sp.z - 512 },
      0,
      true
    );
    const floorZ = trFloor && !trFloor.allSolid && trFloor.fraction < 1.0 ? trFloor.endPos.z : sp.z - 36;

    const dist = Math.hypot(ep.x - sp.x, ep.y - sp.y);
    const arenaRadius = dist < 64 ? DEFAULT_ARENA_RADIUS : clamp(Math.round(dist), ZONE_MIN_RADIUS, ZONE_MAX_RADIUS);

    return normalizeBossZone(
      {
        id: "zone_" + (existingCount + 1),
        label: existingCount === 0 ? "Boss Arena" : "Boss Arena " + (existingCount + 1),
        preset: "gargantua",
        origin: { x: sp.x, y: sp.y, z: floorZ + 8 },
        floorZ,
        arenaRadius,
        trigger: "proximity_box",
        bspTargetname: "",
        triggerDelaySec: 0,
        patrolMode: "arena",
        waypoints: [],
        gate: null,
        lockEscape: true,
        autoWinOnKill: false,
        holdMapTrigger: false,
        structures: [],
        humanTeleport: null,
        humanExitTeleport: null,
        zombieTeleport: null,
      },
      existingCount
    );
  }

  function getBossZones() {
    return state.bossZones.slice();
  }

  function getZoneById(zoneId) {
    return state.bossZones.find((z) => z.id === zoneId) || null;
  }

  function exportBossZonesJson() {
    return JSON.stringify({ bosses: { zones: state.bossZones } }, null, 2);
  }

  function reloadBossZones() {
    let zones = [];
    try {
      const saved = zoneEditor.loadZones("boss");
      if (Array.isArray(saved) && saved.length > 0) {
        zones = saved.map((z, i) => normalizeBossZone(z, i));
      }
    } catch (err) {
      zones = [];
    }
    if (zones.length === 0) {
      const cfgZones = cfg.get("bosses.zones", null);
      if (Array.isArray(cfgZones) && cfgZones.length > 0) {
        zones = cfgZones.map((z, i) => normalizeBossZone(z, i));
      }
    }
    state.bossZones = zones;
    if (typeof objectives.syncHoldZones === "function") objectives.syncHoldZones(state.bossZones);
    const liveZoneIds = new Set();
    for (const b of activeBosses.values()) {
      if (b.zoneId) liveZoneIds.add(b.zoneId);
    }
    for (const zid of [...firedZoneIds]) {
      if (!liveZoneIds.has(zid)) firedZoneIds.delete(zid);
    }
    rebuildZoneTriggers();
    recomputeZoneFlags();
    return state.bossZones;
  }

  function renderBossZoneWireframe(playerId, zone, sprBeam, selected, drawLine) {
    if (!zone || !reze.fx) return;
    const spr = sprBeam || state.sprLaserbeam;
    if (typeof drawLine !== "function" && (!(spr > 0) || typeof reze.fx.beamPointsTo !== "function")) return;

    const preset = PRESETS[zone.preset] || PRESETS.gargantua;
    const o = zone.origin || { x: 0, y: 0, z: 0 };
    const fz = typeof zone.floorZ === "number" ? zone.floorZ : o.z;
    const radius = clamp(zone.arenaRadius || DEFAULT_ARENA_RADIUS, ZONE_MIN_RADIUS, ZONE_MAX_RADIUS);
    const bright = selected ? 235 : 130;
    const ringColor = selected ? { r: 255, g: 60, b: 190 } : { r: 150, g: 50, b: 140 };

    const beam = (a, b, color, width) => {
      if (typeof drawLine === "function") drawLine(a, b, color, width, bright);
      else reze.fx.beamPointsTo?.(playerId, a, b, spr, 3, width, color, bright, 0, 0);
    };

    const segs = selected ? RING_SEGMENTS : 8;
    let prev = null;
    for (let i = 0; i <= segs; i++) {
      const ang = (i % segs) * ((Math.PI * 2) / segs);
      const pt = { x: o.x + Math.cos(ang) * radius, y: o.y + Math.sin(ang) * radius, z: fz + 6 };
      if (prev) beam(prev, pt, ringColor, selected ? 4 : 3);
      prev = pt;
    }

    beam({ x: o.x, y: o.y, z: fz }, { x: o.x, y: o.y, z: fz + 110 }, { r: 255, g: 220, b: 40 }, 8);

    if (selected) {
      const cx = o.x;
      const cy = o.y;
      const cz = fz + preset.hoverZ;
      const mn = preset.mins;
      const mx = preset.maxs;
      const c = preset.color;
      const bottom = [
        { x: cx + mn.x, y: cy + mn.y, z: cz + mn.z },
        { x: cx + mx.x, y: cy + mn.y, z: cz + mn.z },
        { x: cx + mx.x, y: cy + mx.y, z: cz + mn.z },
        { x: cx + mn.x, y: cy + mx.y, z: cz + mn.z },
      ];
      const top = bottom.map((p) => ({ x: p.x, y: p.y, z: cz + mx.z }));
      for (let i = 0; i < 4; i++) {
        beam(bottom[i], bottom[(i + 1) % 4], c, 3);
        beam(top[i], top[(i + 1) % 4], c, 3);
        beam(bottom[i], top[i], c, 3);
      }
    }

    objectives.renderObjectivesWireframe(playerId, zone, spr, selected, drawLine);
  }

  function getZoneSummaryLines(z) {
    if (!z) return [];
    const preset = PRESETS[z.preset] || PRESETS.gargantua;
    return [
      `${z.label} [${z.id}] preset=${z.preset} (${preset.name}) trigger=${z.trigger}` +
        (z.trigger === "bsp_trigger"
          ? ` target='${zoneEditor.formatBspSource ? zoneEditor.formatBspSource(z.bspTargetname) : z.bspTargetname}'`
          : "") +
        ` delay=${z.triggerDelaySec}s`,
      `arena: radius=${Math.round(z.arenaRadius)} floorZ=${Math.round(z.floorZ)} ` +
        `hp=${Math.round(z.baseHp)}+${Math.round(z.hpPerHuman)}/human speed=${Math.round(z.moveSpeed)}`,
      `path: ${z.patrolMode || "arena"} (${Array.isArray(z.waypoints) ? z.waypoints.length : 0} wps) | ` +
        `gate: ${z.gate ? "ON" : "off"} | lockEscape: ${z.lockEscape !== false ? "ON" : "off"}` +
        (z.autoWinOnKill ? " | autoWin: ON" : "") +
        (z.holdMapTrigger ? " | holdTimer: ON" : "") +
        (Array.isArray(z.structures) && z.structures.length > 0 ? ` | structs: ${z.structures.length}` : "") +
        (z.humanTeleport || z.zombieTeleport || z.humanExitTeleport ? ` | tp: ${z.humanTeleport ? "H" : ""}${z.zombieTeleport ? "Z" : ""}${z.humanExitTeleport ? "E" : ""}` : ""),
    ];
  }

  function nudgeBossZone(zone, field, delta) {
    if (!zone) return null;
    const z = zone;
    const d = Number(delta);
    switch (String(field)) {
      case "preset": {
        if (typeof delta === "string" && PRESETS[delta.toLowerCase()]) {
          z.preset = delta.toLowerCase();
        } else {
          const cur = PRESET_KEYS.indexOf(z.preset);
          const step = Number.isFinite(d) ? Math.round(d) : 1;
          const ni = (((cur < 0 ? 0 : cur) + step) % PRESET_KEYS.length + PRESET_KEYS.length) % PRESET_KEYS.length;
          z.preset = PRESET_KEYS[ni];
        }
        const p = PRESETS[z.preset];
        z.baseHp = p.baseHp;
        z.hpPerHuman = p.hpPerHuman;
        z.moveSpeed = p.moveSpeed;
        break;
      }
      case "arenaRadius":
        z.arenaRadius = clamp(
          (z.arenaRadius || DEFAULT_ARENA_RADIUS) + (Number.isFinite(d) ? d : 0),
          ZONE_MIN_RADIUS,
          ZONE_MAX_RADIUS
        );
        break;
      case "floorZ": {
        const dz = Number.isFinite(d) ? d : 0;
        z.floorZ = (z.floorZ || 0) + dz;
        if (z.origin) z.origin = { ...z.origin, z: z.floorZ + 8 };
        break;
      }
      case "baseHp":
        z.baseHp = clamp((z.baseHp || 6000) + (Number.isFinite(d) ? d : 0), ZONE_MIN_BASE_HP, ZONE_MAX_BASE_HP);
        break;
      case "hpPerHuman":
        z.hpPerHuman = clamp((z.hpPerHuman || 0) + (Number.isFinite(d) ? d : 0), 0, ZONE_MAX_HP_PER_HUMAN);
        break;
      case "moveSpeed":
        z.moveSpeed = clamp((z.moveSpeed || 175) + (Number.isFinite(d) ? d : 0), ZONE_MIN_SPEED, ZONE_MAX_SPEED);
        break;
      case "trigger": {
        if (typeof delta === "string" && TRIGGER_MODES.includes(delta)) {
          z.trigger = delta;
        } else {
          const cur = TRIGGER_MODES.indexOf(z.trigger);
          const step = Number.isFinite(d) ? Math.round(d) : 1;
          const ni = (((cur < 0 ? 0 : cur) + step) % TRIGGER_MODES.length + TRIGGER_MODES.length) % TRIGGER_MODES.length;
          z.trigger = TRIGGER_MODES[ni];
        }
        break;
      }
      case "bspTargetname":
        z.bspTargetname = String(delta ?? z.bspTargetname ?? "");
        break;
      case "triggerDelaySec":
        z.triggerDelaySec = clamp((z.triggerDelaySec || 0) + (Number.isFinite(d) ? d : 0), 0, ZONE_MAX_TRIGGER_DELAY);
        break;
      case "holdMapTrigger":
        z.holdMapTrigger = !z.holdMapTrigger;
        break;
      default:
        return null;
    }
    return z;
  }

  function getFineTuneItems(zone, session) {
    const z = zone || {};
    const preset = PRESETS[z.preset] || PRESETS.gargantua;
    return [
      { id: "preset+", label: `Cycle Preset (now: ${preset.name})`, field: "preset", delta: 1 },
      { id: "radius+", label: `Arena Radius +32 (now ${Math.round(z.arenaRadius || DEFAULT_ARENA_RADIUS)})`, field: "arenaRadius", delta: 32 },
      { id: "radius-", label: "Arena Radius -32", field: "arenaRadius", delta: -32 },
      { id: "floor+", label: "FloorZ +4", field: "floorZ", delta: 4 },
      { id: "floor-", label: "FloorZ -4", field: "floorZ", delta: -4 },
      { id: "hp+", label: `Base HP +2000 (now ${Math.round(z.baseHp ?? preset.baseHp)})`, field: "baseHp", delta: 2000 },
      { id: "hp-", label: "Base HP -2000", field: "baseHp", delta: -2000 },
      { id: "hph+", label: `HP/Human +250 (now ${Math.round(z.hpPerHuman ?? preset.hpPerHuman)})`, field: "hpPerHuman", delta: 250 },
      { id: "hph-", label: "HP/Human -250", field: "hpPerHuman", delta: -250 },
      { id: "speed+", label: `Move Speed +20 (now ${Math.round(z.moveSpeed ?? preset.moveSpeed)})`, field: "moveSpeed", delta: 20 },
      { id: "speed-", label: "Move Speed -20", field: "moveSpeed", delta: -20 },
    ];
  }

  function getSettingsItems(zone, session) {
    const z = zone || {};
    const bspNow = zoneEditor.formatBspSource ? zoneEditor.formatBspSource(z.bspTargetname) : z.bspTargetname || "(none)";
    return [
      { id: "mode", label: `Cycle Trigger Mode (now: ${z.trigger || "proximity_box"})`, field: "trigger", delta: 1 },
      { id: "bsp_aim", label: "Bind Aimed / Nearby Map Object (Crosshair)", field: "bspTargetname", delta: "" },
      { id: "bsp", label: `Pick Nearest BSP Trigger... (now: ${bspNow})`, field: "bspTargetname", delta: "" },
      { id: "delay+", label: `Trigger Delay +2s (now ${Math.round(z.triggerDelaySec || 0)}s)`, field: "triggerDelaySec", delta: 2 },
      { id: "delay-", label: "Trigger Delay -2s", field: "triggerDelaySec", delta: -2 },
      {
        id: "hold_trigger",
        label: `Hold Map Trigger Until Boss Dies (now ${z.holdMapTrigger ? "ON" : "OFF"})`,
        field: "holdMapTrigger",
        delta: 1,
      },
    ];
  }

  function onTestZone(playerId, zone, onDone) {
    const done = typeof onDone === "function" ? onDone : () => {};
    if (!zone) {
      done();
      return;
    }
    const boss = spawnBoss({ ...zone, testMode: true, _allowTestAbilities: true, baseHp: 1500, hpPerHuman: 0 });
    if (!boss) {
      done();
      return;
    }

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (boss.testTimerId) {
        reze.clearTimer(boss.testTimerId);
        boss.testTimerId = 0;
      }
      done();
    };
    boss.onDone = finish;

    boss.testTimerId = reze.setTimeout(() => {
      boss.testTimerId = 0;
      despawnBoss(boss);
      finish();
    }, TEST_BOSS_TIMEOUT_MS);

    if (playerId > 0) {
      outPrint(playerId, `[ReZE Bosses] Test boss '${boss.preset.name}' spawned at zone '${zone.label}' [${zone.id}] — kill it or wait 12s!`);
    }
  }

  function findMatchingBspZones(ent) {
    if (!ent) return [];
    const out = [];
    for (const z of state.bossZones) {
      if (z.trigger !== "bsp_trigger" || firedZoneIds.has(z.id)) continue;
      if (typeof zoneEditor.matchesBspSource === "function") {
        if (zoneEditor.matchesBspSource(z.bspTargetname, ent)) out.push(z);
      } else if (String(z.bspTargetname || "").toLowerCase() === String(ent.targetname || "").toLowerCase() && ent.targetname) {
        out.push(z);
      }
    }
    return out;
  }

  function recomputeZoneFlags() {
    let prox = 0;
    let bsp = false;
    for (const z of state.bossZones) {
      if (firedZoneIds.has(z.id)) continue;
      if (z.trigger === "proximity_box") prox++;
      else if (z.trigger === "bsp_trigger") bsp = true;
    }
    state.unfiredProxCount = prox;
    state.hasBspZones = bsp;
  }

  function checkProximityBoxTriggers(opts = {}) {
    if (!isEnabled() || state.unfiredProxCount === 0) return;
    const o = opts && typeof opts === "object" ? opts : {};
    const alive = reze.players.alive();
    if (alive.length === 0) return;
    for (const z of state.bossZones) {
      if (z.trigger !== "proximity_box" || firedZoneIds.has(z.id)) continue;
      const r = clamp(z.arenaRadius || DEFAULT_ARENA_RADIUS, ZONE_MIN_RADIUS, ZONE_MAX_RADIUS);
      for (const p of alive) {
        if (!p.connected || !core.isHuman(p.id)) continue;
        if (zoneEditor.isEditing(p.id)) continue;
        if (!o.ignoreState && !isTriggerStateAllowed(p)) continue;
        const dx = p.origin.x - z.origin.x;
        const dy = p.origin.y - z.origin.y;
        if (Math.hypot(dx, dy) > r) continue;
        if (p.origin.z < z.floorZ - 32 || p.origin.z > z.floorZ + 192) continue;
        scheduleZoneSpawn(z);
        break;
      }
    }
  }

  function clearZoneTriggers() {
    for (const tid of pendingTriggerTimers) {
      reze.clearTimer(tid);
    }
    pendingTriggerTimers.clear();
    for (const entId of zoneTriggerBoxes.keys()) {
      const ent = reze.entities.byId(entId);
      if (ent && ent.valid) ent.remove();
    }
    zoneTriggerBoxes.clear();
  }

  function rebuildZoneTriggers() {
    clearZoneTriggers();
    for (const z of state.bossZones) {
      if (z.trigger !== "proximity_box") continue;
      const o = z.origin;
      const r = clamp(z.arenaRadius || DEFAULT_ARENA_RADIUS, ZONE_MIN_RADIUS, ZONE_MAX_RADIUS);
      const ent = reze.entities.createTriggerBox(
        { x: o.x - r, y: o.y - r, z: z.floorZ - 8 },
        { x: o.x + r, y: o.y + r, z: z.floorZ + 128 },
        "reze_boss_zone_" + z.id
      );
      if (ent && ent.id) {
        zoneTriggerBoxes.set(ent.id, z.id);
      }
    }
  }

  function scheduleZoneSpawn(z, activatorId = 0) {
    if (!z || firedZoneIds.has(z.id)) return;
    firedZoneIds.add(z.id);
    recomputeZoneFlags();
    const delayMs = Math.max(0, numOrUndef(z.triggerDelaySec, 0) || 0) * 1000;
    if (delayMs <= 0) {
      spawnBoss(z);
      return;
    }
    const secs = Math.round(delayMs / 1000);
    director.startDefend("BOSS INCOMING", secs, activatorId);
    broadcastDhud(`BOSS INCOMING IN ${secs}s!`, { r: 255, g: 185, b: 40 }, 3.0);
    i18n.broadcastChat("events.boss_arrives_in", {
      name: (PRESETS[z.preset] || PRESETS.gargantua).name,
      seconds: secs,
    });
    const tid = reze.setTimeout(() => {
      pendingTriggerTimers.delete(tid);
      spawnBoss(z);
    }, delayMs);
    pendingTriggerTimers.add(tid);
  }

  return {
    normalizeBossZone,
    createBossZoneFromTwoPoints,
    getBossZones,
    getZoneById,
    exportBossZonesJson,
    reloadBossZones,
    renderBossZoneWireframe,
    getZoneSummaryLines,
    nudgeBossZone,
    getFineTuneItems,
    getSettingsItems,
    onTestZone,
    findMatchingBspZones,
    recomputeZoneFlags,
    checkProximityBoxTriggers,
    isTriggerStateAllowed,
    clearZoneTriggers,
    rebuildZoneTriggers,
    scheduleZoneSpawn,
  };
}
