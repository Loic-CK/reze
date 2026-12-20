import * as i18n from "../../core/i18n.js";

export function createBossLifecycleModule({ deps, helpers, constants, state, presets }) {
  const { reze, cfg, core, econ, abilities, bossAi, objectives } = deps;
  const {
    clamp,
    numOrUndef,
    toVec3,
    fmtInt,
    makeCancellable,
    broadcastDhud,
    aliveHumanCount,
    getZoneById,
    checkProximityBoxTriggers,
    hasBossApi,
  } = helpers;
  const {
    ZONE_MIN_RADIUS,
    ZONE_MAX_RADIUS,
    ZONE_MIN_BASE_HP,
    ZONE_MAX_BASE_HP,
    ZONE_MAX_HP_PER_HUMAN,
    ZONE_MIN_SPEED,
    ZONE_MAX_SPEED,
    DEFAULT_ARENA_RADIUS,
    SPAWN_AHEAD_DIST,
    KILL_DESTROY_DELAY_MS,
    SND_FALLBACK,
    SND_XEN_OPEN,
    SND_XEN_CHARGE,
    SND_XEN_ARRIVE,
  } = constants;
  const PRESETS = presets;
  const activeBosses = state.activeBosses;

  function isEnabled() {
    return Boolean(cfg.get("bosses.enabled", true));
  }

  function getBoss(entId) {
    return activeBosses.get(entId) || null;
  }

  function getActiveBosses() {
    return [...activeBosses.values()];
  }

  function isAnyBossActive() {
    for (const b of activeBosses.values()) {
      if (b.state === "active") return true;
    }
    return false;
  }

  function resolveArenaCenterAndSafeSpawn(origin, floorZ, preset, arenaRadius, structures, ignoreEntId) {
    let cx = origin.x;
    let cy = origin.y;

    if (Array.isArray(structures)) {
      const walls = [];
      for (const s of structures) {
        if (!s || (s.kind !== "wall" && s.type !== "wall")) continue;
        const a = toVec3(s.pointA);
        const b = toVec3(s.pointB);
        if (!a || !b) continue;
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        if (Math.hypot(mx - origin.x, my - origin.y) <= arenaRadius * 1.4) {
          walls.push({ a, b });
        }
      }
      if (walls.length >= 3) {
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const w of walls) {
          for (const p of [w.a, w.b]) {
            if (p.x < minX) minX = p.x;
            if (p.x > maxX) maxX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.y > maxY) maxY = p.y;
          }
        }
        const wx = (minX + maxX) / 2;
        const wy = (minY + maxY) / 2;
        if (Math.hypot(wx - origin.x, wy - origin.y) <= arenaRadius * 0.5) {
          cx = wx;
          cy = wy;
        }
      }
    }

    const bodyR = Math.max(24, Math.round(Math.max(Math.abs(preset.mins.x), Math.abs(preset.maxs.x)) * 0.9));
    const hasTraceHull = typeof reze.entities.traceHull === "function";

    const probeCandidate = (x, y, baseZ) => {
      const trF = reze.entities.traceLine({ x, y, z: baseZ + 64 }, { x, y, z: baseZ - 512 }, ignoreEntId, true);
      if (!trF || trF.allSolid || trF.fraction >= 1.0) return null;
      const fz = trF.endPos.z;
      const cz = fz + 44;

      if (hasTraceHull) {
        const trH = reze.entities.traceHull({ x, y, z: cz }, { x, y, z: cz }, 1, ignoreEntId, true);
        if (trH && (trH.startSolid || trH.allSolid)) return null;
      }

      const dirs = [
        { x: bodyR, y: 0 },
        { x: -bodyR, y: 0 },
        { x: 0, y: bodyR },
        { x: 0, y: -bodyR },
      ];
      for (const d of dirs) {
        const ex = x + d.x;
        const ey = y + d.y;
        const trL = reze.entities.traceLine({ x, y, z: cz }, { x: ex, y: ey, z: cz }, ignoreEntId, true);
        if (trL && ((trL.fraction < 1.0 && !trL.allSolid) || trL.startSolid)) return null;
        if (hasTraceHull) {
          const trH = reze.entities.traceHull({ x, y, z: cz }, { x: ex, y: ey, z: cz }, 1, ignoreEntId, true);
          if (trH && ((trH.fraction < 1.0 && !trH.allSolid) || trH.startSolid)) return null;
        }
      }

      return { x, y, floorZ: fz, spawnPos: { x, y, z: fz + preset.hoverZ + 4 } };
    };

    const direct = probeCandidate(cx, cy, floorZ);
    if (direct) return direct;

    const radii = [40, 80, 120, 160];
    for (const r of radii) {
      for (let i = 0; i < 8; i++) {
        const ang = (i * 45 * Math.PI) / 180;
        const px = cx + Math.cos(ang) * r;
        const py = cy + Math.sin(ang) * r;
        if (Math.hypot(px - cx, py - cy) > arenaRadius * 0.75) continue;
        const cand = probeCandidate(px, py, floorZ);
        if (cand) return cand;
      }
    }

    return { x: cx, y: cy, floorZ, spawnPos: { x: cx, y: cy, z: floorZ + preset.hoverZ + 4 } };
  }

  function spawnBoss(optsOrZone) {
    if (!isEnabled()) return null;
    if (!hasBossApi()) return null;

    const o = optsOrZone && typeof optsOrZone === "object" ? optsOrZone : {};
    const zone = o.zoneId ? getZoneById(o.zoneId) : null;
    const presetKey =
      typeof o.preset === "string" && PRESETS[o.preset.toLowerCase()]
        ? o.preset.toLowerCase()
        : zone
          ? zone.preset
          : "gargantua";
    const preset = PRESETS[presetKey];

    const origin = toVec3(o.origin) || (zone ? toVec3(zone.origin) : null) || { x: 0, y: 0, z: 0 };
    const floorZ = numOrUndef(o.floorZ, zone ? zone.floorZ : undefined, origin.z - 36) ?? origin.z - 36;
    const baseHp = clamp(numOrUndef(o.baseHp, zone ? zone.baseHp : undefined, preset.baseHp) ?? preset.baseHp, ZONE_MIN_BASE_HP, ZONE_MAX_BASE_HP);
    const hpPerHuman = clamp(numOrUndef(o.hpPerHuman, zone ? zone.hpPerHuman : undefined, preset.hpPerHuman) ?? preset.hpPerHuman, 0, ZONE_MAX_HP_PER_HUMAN);
    const moveSpeed = clamp(numOrUndef(o.moveSpeed, zone ? zone.moveSpeed : undefined, preset.moveSpeed) ?? preset.moveSpeed, ZONE_MIN_SPEED, ZONE_MAX_SPEED);
    const arenaRadius = clamp(numOrUndef(o.arenaRadius, zone ? zone.arenaRadius : undefined, DEFAULT_ARENA_RADIUS) ?? DEFAULT_ARENA_RADIUS, ZONE_MIN_RADIUS, ZONE_MAX_RADIUS);
    const testMode = o.testMode === true;
    const patrolMode = objectives.normalizePatrolMode(o.patrolMode ?? o.patrol_mode ?? (zone ? zone.patrolMode : "arena"));
    const waypoints = objectives.normalizeWaypoints(o.waypoints ?? (zone ? zone.waypoints : []));
    const gate = objectives.normalizeGate(o.gate !== undefined ? o.gate : zone ? zone.gate : null);
    const lockEscape =
      o.lockEscape !== undefined ? Boolean(o.lockEscape) :
      zone && zone.lockEscape !== undefined ? Boolean(zone.lockEscape) : true;
    const autoWinOnKill = Boolean(o.autoWinOnKill ?? (zone ? zone.autoWinOnKill : false));
    const holdMapTrigger = Boolean(o.holdMapTrigger ?? o.hold_map_trigger ?? (zone ? zone.holdMapTrigger : false));
    const structures =
      typeof objectives.normalizeStructures === "function"
        ? objectives.normalizeStructures(o.structures ?? (zone ? zone.structures : []))
        : [];
    const humanTeleport =
      typeof objectives.normalizeTeleportPoint === "function"
        ? objectives.normalizeTeleportPoint(o.humanTeleport !== undefined ? o.humanTeleport : zone ? zone.humanTeleport : null)
        : null;
    const zombieTeleport =
      typeof objectives.normalizeTeleportPoint === "function"
        ? objectives.normalizeTeleportPoint(o.zombieTeleport !== undefined ? o.zombieTeleport : zone ? zone.zombieTeleport : null)
        : null;

    const maxHp = Math.max(ZONE_MIN_BASE_HP, Math.round(baseHp + aliveHumanCount() * hpPerHuman));

    const spawnPos = { x: origin.x, y: origin.y, z: floorZ + preset.hoverZ + 4 };

    const ent = reze.entities.createBoss({
      origin: spawnPos,
      model: preset.model,
      mins: preset.mins,
      maxs: preset.maxs,
      sequence: preset.seq.idle,
      framerate: 1.0,
      scale: 1.0,
      color: { r: 255, g: 255, b: 255 },
      renderFx: 0,
      renderAmt: 255,
    });
    if (!ent || !ent.id) return null;

    const boss = {
      entId: ent.id,
      presetKey,
      preset,
      zoneId: zone ? zone.id : o.zoneId || o.id || null,
      origin: { x: origin.x, y: origin.y, z: origin.z },
      floorZ,
      arenaRadius,
      baseHp,
      hpPerHuman,
      moveSpeed,
      baseMoveSpeed: moveSpeed,
      maxHp,
      curHp: maxHp,
      state: "active",
      enraged: false,
      nextAbilityAt: reze.server.gameTime + (testMode ? 1.5 : 3.2),
      damageByPlayer: new Map(),
      testMode,
      _allowTestAbilities: Boolean(o._allowTestAbilities),
      onDone: typeof o.onDone === "function" ? o.onDone : null,
      patrolMode,
      waypoints,
      gate,
      lockEscape,
      autoWinOnKill,
      holdMapTrigger,
      structures,
      humanTeleport,
      zombieTeleport,
      humanExitTeleport: objectives.normalizeTeleportPoint(o.humanExitTeleport ?? zone?.humanExitTeleport),
      wpIndex: 0,
      wpDir: 1,
      yaw: 0,
      spawnedAt: reze.server.gameTime,
      killTimerId: 0,
      testTimerId: 0,
      fxTimerId: 0,
    };
    activeBosses.set(ent.id, boss);
    objectives.activateBossObjectives(boss);

    const safe = resolveArenaCenterAndSafeSpawn(origin, floorZ, preset, arenaRadius, structures, ent.id);
    ent.origin = safe.spawnPos;
    boss.origin = { x: safe.x, y: safe.y, z: safe.floorZ + 8 };
    boss.floorZ = safe.floorZ;

    const xenFx = {
      sprShockwave: state.sprShockwave,
      sprXenPortal: state.sprXenPortal,
      sprXenFlare: state.sprXenFlare,
      sprXenBeam: state.sprXenBeam,
      sprLgtning: state.sprLgtning,
      sounds: { open: SND_XEN_OPEN, charge: SND_XEN_CHARGE, arrive: SND_XEN_ARRIVE },
    };
    boss.xenFx = xenFx;
    bossAi.initBossAiState(boss, reze.server.gameTime, xenFx);

    boss.fxTimerId = reze.setTimeout(() => {
      boss.fxTimerId = 0;
      if (boss.state !== "active") return;
      broadcastDhud(`A XEN RIFT OPENS — ${preset.name} (${fmtInt(maxHp)} HP)!`, preset.color, 3.0);
      i18n.broadcastChat("events.boss_entered", { name: preset.name, hp: fmtInt(maxHp) });
      reze.server.print(
        `[ReZE Bosses] Spawned ${preset.name} ent=${ent.id} hp=${maxHp} arena=${Math.round(arenaRadius)} ` +
          `@(${Math.round(boss.origin.x)}, ${Math.round(boss.origin.y)}, ${Math.round(boss.origin.z)})${testMode ? " [TEST]" : ""}`
      );
    }, 0);
    return boss;
  }

  function spawnBossAtPlayer(playerId, opts = {}) {
    const p = reze.players.byId(playerId);
    if (!p || !p.connected) return null;

    const o = opts && typeof opts === "object" ? opts : {};
    const yaw = ((Number(p.viewAngles?.y) || 0) * Math.PI) / 180.0;
    const look = { x: Math.cos(yaw), y: Math.sin(yaw), z: 0 };
    const dist = numOrUndef(o.distance, SPAWN_AHEAD_DIST) ?? SPAWN_AHEAD_DIST;

    const vo = p.viewOfs || { x: 0, y: 0, z: 0 };
    const eye = { x: p.origin.x + vo.x, y: p.origin.y + vo.y, z: p.origin.z + vo.z };
    let spawnX = p.origin.x + look.x * dist;
    let spawnY = p.origin.y + look.y * dist;

    const trWall = reze.entities.traceLine(eye, { x: spawnX, y: spawnY, z: p.origin.z }, playerId, true);
    if (trWall && !trWall.allSolid && trWall.fraction < 1.0 && trWall.fraction > 0.05) {
      spawnX = eye.x + (spawnX - eye.x) * trWall.fraction * 0.9;
      spawnY = eye.y + (spawnY - eye.y) * trWall.fraction * 0.9;
    }

    const trFloor = reze.entities.traceLine(
      { x: spawnX, y: spawnY, z: p.origin.z + 48 },
      { x: spawnX, y: spawnY, z: p.origin.z - 512 },
      0,
      true
    );
    const floorZ = trFloor && !trFloor.allSolid && trFloor.fraction < 1.0 ? trFloor.endPos.z : p.origin.z - 36;

    return spawnBoss({
      ...o,
      origin: { x: spawnX, y: spawnY, z: floorZ + 8 },
      floorZ,
      arenaRadius: numOrUndef(o.arenaRadius, 420) ?? 420,
    });
  }

  function damageBoss(entId, attackerId, rawDamage) {
    const boss = activeBosses.get(entId);
    if (!boss) return 0;
    if (boss.state !== "active") return boss.curHp;

    const dmg = Number(rawDamage);
    if (!Number.isFinite(dmg) || dmg <= 0) return boss.curHp;

    if (attackerId >= 1 && core.isZombie(attackerId) && !Boolean(cfg.get("bosses.hit_zombies", false))) {
      return boss.curHp;
    }

    const bPre = core.emit(
      "boss_damage_pre",
      makeCancellable({
        entId,
        presetKey: boss.presetKey,
        attackerId,
        damage: dmg,
      })
    );
    if (bPre && bPre.cancelled) return boss.curHp;
    const finalDmg = Math.max(0, bPre ? Number(bPre.damage) : dmg);
    if (!(finalDmg > 0)) return boss.curHp;

    boss.curHp -= finalDmg;
    if (!boss.testMode) {
      if (attackerId >= 1 && core.isHuman(attackerId)) {
        boss.damageByPlayer.set(attackerId, (boss.damageByPlayer.get(attackerId) || 0) + finalDmg);
      }
      core.emit("boss_damage_post", { entId, presetKey: boss.presetKey, attackerId, damage: finalDmg });
    }

    const ent = reze.entities.byId(entId);
    const hitPos = ent && ent.valid ? ent.origin : boss.origin;
    reze.fx.sparks(hitPos);
    reze.fx.dlight(hitPos, 14, boss.preset.color, 4, 20);
    if (reze.worldUi && typeof reze.worldUi.recordBossDamage === "function") {
      const dmgPos = {
        x: hitPos.x,
        y: hitPos.y,
        z: hitPos.z + Math.max(24, (boss.preset?.maxs?.z ?? 80) * 0.55),
      };
      reze.worldUi.recordBossDamage(entId, dmgPos, finalDmg, finalDmg >= 120);
    }

    if (boss.curHp <= 0) {
      boss.curHp = 0;
      killBoss(boss, attackerId);
    } else {
      abilities.onBossEnrageCheck(boss);
      bossAi.onBossDamagedAi(boss, attackerId, finalDmg, reze.server.gameTime);
    }
    return boss.curHp;
  }

  function killBoss(boss, killerId) {
    if (!boss || boss.state === "dying") return;
    boss.state = "dying";
    const isTest = boss.testMode === true;
    if (!isTest) {
      core.emit("boss_defeated_participants", {
        entId: boss.entId,
        zoneId: boss.zoneId,
        presetKey: boss.presetKey,
        killerId: killerId || 0,
        participants: Array.from(boss.damageByPlayer.keys()),
      });
    }
    abilities.cleanupBossAbilities(boss.entId);
    bossAi.onBossDyingAi(boss);
    objectives.onBossDefeatedObjectives(boss, killerId);

    const ent = reze.entities.byId(boss.entId);
    if (ent && ent.valid) {
      ent.velocity = { x: 0, y: 0, z: 0 };
      if (typeof ent.setAnim === "function") {
        ent.setAnim(boss.preset.seq.die, 1.0, true);
      }
    }
    const pos = ent && ent.valid ? ent.origin : boss.origin;

    if (state.sprShockwave > 0) {
      reze.fx.beamCylinder(pos, 96, state.sprShockwave, {
        lifeTenths: 14,
        width: 22,
        noise: 8,
        color: boss.preset.color,
        brightness: 250,
        speed: 16,
      });
      reze.fx.beamCylinder(pos, 48, state.sprShockwave, {
        lifeTenths: 20,
        width: 14,
        noise: 0,
        color: { r: 255, g: 255, b: 255 },
        brightness: 250,
        speed: 10,
      });
    }
    reze.fx.dlight(pos, 48, boss.preset.color, 24, 30);
    reze.fx.sparks(pos);
    reze.fx.sparks({ x: pos.x + 32, y: pos.y, z: pos.z + 24 });
    reze.fx.sparks({ x: pos.x - 32, y: pos.y, z: pos.z + 24 });
    reze.fx.sparks({ x: pos.x, y: pos.y + 32, z: pos.z + 24 });
    reze.sound.emitAt(pos, (state.presetSounds[boss.presetKey] || {}).die || SND_FALLBACK, 1.0, 1.2, 0, 100);

    let topId = 0;
    let rewardAp = 0;
    let rewardXp = 0;
    if (!isTest) {
      rewardAp = Math.max(0, Math.floor(numOrUndef(cfg.get("bosses.kill_reward_ap", 25), 25) ?? 25));
      rewardXp = Math.max(0, Math.floor(numOrUndef(cfg.get("bosses.kill_reward_xp", 60), 60) ?? 60));
      const topBonusAp = Math.max(0, Math.floor(numOrUndef(cfg.get("bosses.top_damager_bonus_ap", 10), 10) ?? 10));
      const topBonusXp = Math.max(0, Math.floor(numOrUndef(cfg.get("bosses.top_damager_bonus_xp", 20), 20) ?? 20));

      let topDmg = 0;
      for (const [pid, dmg] of boss.damageByPlayer.entries()) {
        if (dmg > topDmg) {
          topDmg = dmg;
          topId = pid;
        }
      }
      for (const [pid, dmg] of boss.damageByPlayer.entries()) {
        const p = reze.players.byId(pid);
        if (!p || !p.connected || !core.isHuman(pid)) continue;
        if (rewardAp > 0) econ.addCredits(pid, rewardAp, "boss_kill", true);
        if (rewardXp > 0) econ.addXp(pid, rewardXp, "boss_kill");
        if (pid === topId && topDmg > 0) {
          if (topBonusAp > 0) econ.addCredits(pid, topBonusAp, "boss_top_damager", true);
          if (topBonusXp > 0) econ.addXp(pid, topBonusXp, "boss_top_damager");
        }
      }
    }

    const killer = killerId >= 1 ? reze.players.byId(killerId) : null;
    const killerName =
      killer && killer.connected && killer.name
        ? killer.name
        : topId >= 1 && reze.players.byId(topId)
          ? reze.players.byId(topId).name || `Player #${topId}`
          : "the survivors";
    if (isTest) {
      broadcastDhud(`TEST BOSS ${boss.preset.name.toUpperCase()} DEFEATED!`, { r: 255, g: 215, b: 40 }, 3.5);
      reze.server.print(`[ReZE Bosses] Test boss ${boss.preset.name} (ent=${boss.entId}) defeated by ${killerName} (id=${killerId}) [TEST]`);
    } else {
      broadcastDhud(`BOSS ${boss.preset.name.toUpperCase()} DEFEATED!`, { r: 255, g: 215, b: 40 }, 3.5);
      i18n.broadcastChat("events.boss_down", {
        name: boss.preset.name,
        killer: killerName,
        ap: rewardAp,
        xp: rewardXp,
      });
      reze.server.print(`[ReZE Bosses] ${boss.preset.name} (ent=${boss.entId}) defeated by ${killerName} (id=${killerId})`);
    }

    if (boss.testMode && typeof boss.onDone === "function") {
      const cb = boss.onDone;
      boss.onDone = null;
      try {
        cb();
      } catch (err) {
        reze.server.error(`[ReZE Bosses] boss.onDone error: ${err}`);
      }
    }

    boss.killTimerId = reze.setTimeout(() => {
      boss.killTimerId = 0;
      activeBosses.delete(boss.entId);
      destroyBossEntity(boss.entId);
    }, KILL_DESTROY_DELAY_MS);
  }

  function destroyBossEntity(entId) {
    if (reze.worldUi && typeof reze.worldUi.removeBossBar === "function") {
      reze.worldUi.removeBossBar(entId);
    }
    if (reze.entities && typeof reze.entities.destroyBoss === "function") {
      reze.entities.destroyBoss(entId);
    } else {
      const ent = reze.entities.byId(entId);
      if (ent && ent.valid) ent.remove();
    }
  }

  function despawnBoss(boss) {
    if (!boss) return;
    abilities.cleanupBossAbilities(boss.entId);
    bossAi.cleanupBossAiState(boss.entId);
    objectives.releaseBossObjectives(boss.entId);
    if (boss.killTimerId) {
      reze.clearTimer(boss.killTimerId);
      boss.killTimerId = 0;
    }
    if (boss.testTimerId) {
      reze.clearTimer(boss.testTimerId);
      boss.testTimerId = 0;
    }
    if (boss.fxTimerId) {
      reze.clearTimer(boss.fxTimerId);
      boss.fxTimerId = 0;
    }
    activeBosses.delete(boss.entId);
    destroyBossEntity(boss.entId);
  }

  function despawnAllBosses() {
    abilities.cleanupAllBossAbilities();
    bossAi.cleanupAllBossAiStates();
    objectives.releaseAllBossObjectives();
    for (const boss of [...activeBosses.values()]) {
      despawnBoss(boss);
    }
    activeBosses.clear();
    if (reze.worldUi && typeof reze.worldUi.clear === "function") {
      reze.worldUi.clear();
    }
  }

  function triggerBossAbility(bossOrEntId, abilityKey, target = null) {
    const boss = typeof bossOrEntId === "number" ? activeBosses.get(bossOrEntId) : bossOrEntId;
    return abilities.triggerBossAbility(boss, abilityKey, target);
  }

  function getBossAbilityState(entId) {
    return abilities.getBossAbilityState(entId);
  }

  function getBossAiState(entId) {
    return bossAi.getBossAiSnapshot(entId);
  }

  function isEscapeLockedByBoss() {
    return objectives.isEscapeLockedByBoss();
  }

  function getActiveBossLockCount() {
    return objectives.getActiveBossLockCount();
  }

  function getActiveBossStructureCount() {
    return typeof objectives.getActiveBossStructureCount === "function"
      ? objectives.getActiveBossStructureCount()
      : 0;
  }

  function getHeldTriggerCount() {
    return typeof objectives.getHeldTriggerCount === "function" ? objectives.getHeldTriggerCount() : 0;
  }

  function tickBoss(boss, now) {
    const ent = reze.entities.byId(boss.entId);
    if (!ent || !ent.valid) {
      // Route through despawnBoss so killTimerId/testTimerId/fxTimerId are
      // cleared instead of leaking when the entity vanishes underneath us.
      if (boss.testMode && typeof boss.onDone === "function") {
        const cb = boss.onDone;
        boss.onDone = null;
        try {
          cb();
        } catch (err) {
          reze.server.error(`[ReZE Bosses] boss.onDone error: ${err}`);
        }
      }
      despawnBoss(boss);
      return;
    }
    bossAi.tickBossAi(boss, now, {
      abilities,
      sounds: state.presetSounds[boss.presetKey] || {},
      sprShockwave: state.sprShockwave,
      fallbackSound: SND_FALLBACK,
      xenFx: boss.xenFx,
    });
    if (reze.worldUi && typeof reze.worldUi.setBossBar === "function" && boss.maxHp > 0) {
      const ratio = clamp(boss.curHp / boss.maxHp, 0, 1);
      const zOffset = Math.max(48, (boss.preset?.maxs?.z ?? 96) + 18);
      reze.worldUi.setBossBar(boss.entId, ent.origin, ratio, zOffset, 0.45);
    }
  }

  function onTick10Hz() {
    const tok = reze.perf.begin("bosses.tick_10hz");
    try {
      state.tickCounter++;
      checkProximityBoxTriggers();
      if (activeBosses.size > 0) {
        const now = reze.server.gameTime;
        for (const boss of [...activeBosses.values()]) {
          if (boss.state === "active") tickBoss(boss, now);
        }
      }
    } finally {
      reze.perf.end(tok);
    }
  }

  return {
    isEnabled,
    getBoss,
    getActiveBosses,
    isAnyBossActive,
    spawnBoss,
    spawnBossAtPlayer,
    damageBoss,
    killBoss,
    despawnBoss,
    despawnAllBosses,
    triggerBossAbility,
    getBossAbilityState,
    getBossAiState,
    isEscapeLockedByBoss,
    getActiveBossLockCount,
    getActiveBossStructureCount,
    getHeldTriggerCount,
    onTick10Hz,
  };
}
