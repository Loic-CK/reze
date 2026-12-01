import * as reze from "reze";
import * as hud from "../../modules/hud.js";
import * as zoneEditor from "../../modules/zone_editor.js";
import { objectiveState } from "./runtime_state.js";
import { clamp, normalizeStructures, normalizeTeleportPoint } from "./schema.js";
import { broadcastDhud, probeFloor } from "./support.js";

export const SPR_GLOW = "sprites/glow01.spr";

export function spawnBossStructures(boss) {
  if (!reze.entities || typeof reze.entities.createSolidBox !== "function") return [];
  const structs = normalizeStructures(boss ? boss.structures : null);
  const spawned = [];
  for (const s of structs) {
    if (s.kind === "floor") {
      const ent = reze.entities.createSolidBox(s.mins, s.maxs, SPR_GLOW, "reze_boss_floor");
      const entIds = [];
      if (ent && ent.valid && ent.id > 0) entIds.push(ent.id);
      spawned.push({ kind: "floor", entIds, box: s });
    } else if (s.kind === "wall") {
      const a = s.pointA;
      const b = s.pointB;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      const halfT = s.thickness * 0.5;
      const entIds = [];
      const spawnSeg = (p0, p1) => {
        const ent = reze.entities.createSolidBox(
          { x: Math.min(p0.x, p1.x) - halfT, y: Math.min(p0.y, p1.y) - halfT, z: s.floorZ },
          { x: Math.max(p0.x, p1.x) + halfT, y: Math.max(p0.y, p1.y) + halfT, z: s.floorZ + s.height },
          SPR_GLOW,
          "reze_boss_wall"
        );
        if (ent && ent.valid && ent.id > 0) entIds.push(ent.id);
      };
      if (Math.abs(dx) <= 24 || Math.abs(dy) <= 24) {
        spawnSeg(a, b);
      } else {
        const segs = clamp(Math.ceil(len / 32), 2, 10);
        for (let i = 0; i < segs; i++) {
          const t0 = i / segs;
          const t1 = (i + 1) / segs;
          spawnSeg(
            { x: a.x + dx * t0, y: a.y + dy * t0 },
            { x: a.x + dx * t1, y: a.y + dy * t1 }
          );
        }
      }
      spawned.push({ kind: "wall", entIds, wall: s });
    }
  }
  return spawned;
}

export function destroyBossStructures(lock, withFx = false) {
  if (!lock || !Array.isArray(lock.structures)) return;
  for (const rec of lock.structures) {
    if (!rec || !Array.isArray(rec.entIds)) continue;
    if (withFx) {
      let mid = null;
      if (rec.kind === "floor" && rec.box) {
        const b = rec.box;
        mid = { x: (b.mins.x + b.maxs.x) / 2, y: (b.mins.y + b.maxs.y) / 2, z: b.maxs.z };
      } else if (rec.kind === "wall" && rec.wall) {
        const w = rec.wall;
        mid = {
          x: (w.pointA.x + w.pointB.x) / 2,
          y: (w.pointA.y + w.pointB.y) / 2,
          z: w.floorZ + w.height / 2,
        };
      }
      if (mid) {
        if (objectiveState.sprShockwave > 0) {
          reze.fx.beamCylinder(mid, 56, objectiveState.sprShockwave, {
            lifeTenths: 12,
            width: 14,
            noise: 6,
            color: { r: 255, g: 170, b: 60 },
            brightness: 240,
            speed: 10,
          });
        }
        emitSparks(mid);
      }
    }
    for (const eid of rec.entIds) {
      const ent = reze.entities.byId(eid);
      if (ent && ent.valid) {
        ent.remove();
      }
    }
  }
  lock.structures = [];
}

export function getActiveBossStructureCount() {
  let count = 0;
  for (const lock of objectiveState.activeLocks.values()) {
    if (!Array.isArray(lock.structures)) continue;
    for (const rec of lock.structures) {
      if (!rec || !Array.isArray(rec.entIds)) continue;
      for (const eid of rec.entIds) {
        const ent = reze.entities.byId(eid);
        if (ent && ent.valid) count++;
      }
    }
  }
  return count;
}

function drawStructureVisuals(structures) {
  if (!Array.isArray(structures) || structures.length === 0 || !(objectiveState.sprLaserbeam > 0)) return;
  for (const rec of structures) {
    if (!rec) continue;
    if (rec.kind === "floor" && rec.box) {
      const b = rec.box;
      const z = b.maxs.z + 2;
      const cyan = { r: 90, g: 240, b: 255 };
      const corners = [
        { x: b.mins.x, y: b.mins.y, z },
        { x: b.maxs.x, y: b.mins.y, z },
        { x: b.maxs.x, y: b.maxs.y, z },
        { x: b.mins.x, y: b.maxs.y, z },
      ];
      for (let i = 0; i < 4; i++) {
        reze.fx.beamPoints(
          corners[i],
          corners[(i + 1) % 4],
          objectiveState.sprLaserbeam,
          4,
          8,
          cyan,
          220,
          0,
          1
        );
      }
      reze.fx.beamPoints(
        { x: b.mins.x, y: b.mins.y, z },
        { x: b.maxs.x, y: b.maxs.y, z },
        objectiveState.sprLaserbeam,
        4,
        6,
        cyan,
        200,
        0,
        1
      );
      reze.fx.beamPoints(
        { x: b.mins.x, y: b.maxs.y, z },
        { x: b.maxs.x, y: b.mins.y, z },
        objectiveState.sprLaserbeam,
        4,
        6,
        cyan,
        200,
        0,
        1
      );
    } else if (rec.kind === "wall" && rec.wall) {
      const w = rec.wall;
      const a = w.pointA;
      const b = w.pointB;
      const amber = { r: 255, g: 110, b: 40 };
      const railColor = { r: 255, g: 55, b: 30 };
      reze.fx.beamPoints(
        { x: a.x, y: a.y, z: w.floorZ },
        { x: a.x, y: a.y, z: w.floorZ + w.height },
        objectiveState.sprLaserbeam,
        4,
        12,
        amber,
        240,
        0,
        1
      );
      reze.fx.beamPoints(
        { x: b.x, y: b.y, z: w.floorZ },
        { x: b.x, y: b.y, z: w.floorZ + w.height },
        objectiveState.sprLaserbeam,
        4,
        12,
        amber,
        240,
        0,
        1
      );
      for (let z = w.floorZ + 18; z <= w.floorZ + w.height - 8; z += 28) {
        reze.fx.beamPoints(
          { x: a.x, y: a.y, z },
          { x: b.x, y: b.y, z },
          objectiveState.sprLaserbeam,
          4,
          8,
          railColor,
          250,
          0,
          1
        );
      }
    }
  }
}

function drawGateVisuals(gate) {
  const a = gate.pointA;
  const b = gate.pointB;
  const amber = { r: 255, g: 140, b: 30 };
  const railColor = { r: 255, g: 55, b: 30 };

  if (objectiveState.sprLaserbeam > 0) {
    reze.fx.beamPoints(
      { x: a.x, y: a.y, z: gate.floorZ },
      { x: a.x, y: a.y, z: gate.floorZ + gate.height },
      objectiveState.sprLaserbeam,
      4,
      12,
      amber,
      240,
      0,
      1
    );
    reze.fx.beamPoints(
      { x: b.x, y: b.y, z: gate.floorZ },
      { x: b.x, y: b.y, z: gate.floorZ + gate.height },
      objectiveState.sprLaserbeam,
      4,
      12,
      amber,
      240,
      0,
      1
    );
    for (let z = gate.floorZ + 18; z <= gate.floorZ + gate.height - 8; z += 28) {
      reze.fx.beamPoints(
        { x: a.x, y: a.y, z },
        { x: b.x, y: b.y, z },
        objectiveState.sprLaserbeam,
        4,
        8,
        railColor,
        250,
        0,
        1
      );
    }
  }
  if (objectiveState.sprLgtning > 0) {
    reze.fx.beamPoints(
      { x: a.x, y: a.y, z: gate.floorZ + 16 },
      { x: b.x, y: b.y, z: gate.floorZ + gate.height - 16 },
      objectiveState.sprLgtning,
      4,
      6,
      { r: 160, g: 220, b: 255 },
      240,
      18,
      20
    );
  }
  reze.fx.dlight(
    { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: gate.floorZ + gate.height / 2 },
    40,
    { r: 255, g: 90, b: 40 },
    8,
    16
  );
}

function emitSparks(pos) {
  if (!(objectiveState.sprLgtning > 0)) return;
  const c = { r: 150, g: 215, b: 255 };
  const r = 10 + Math.random() * 10;
  for (let i = 0; i < 4; i++) {
    const ang = (i / 4) * Math.PI * 2 + Math.random() * 0.6;
    reze.fx.beamPoints(
      pos,
      {
        x: pos.x + Math.cos(ang) * r,
        y: pos.y + Math.sin(ang) * r,
        z: pos.z + 6 + Math.random() * 10,
      },
      objectiveState.sprLgtning,
      2,
      5,
      c,
      250,
      10,
      20
    );
  }
}

export function shatterBossGate(gate) {
  const a = gate.pointA;
  const b = gate.pointB;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const mid = {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    z: gate.floorZ + gate.height / 2,
  };
  if (objectiveState.sprShockwave > 0) {
    const opts = {
      lifeTenths: 14,
      width: 18,
      noise: 6,
      color: { r: 255, g: 120, b: 40 },
      brightness: 250,
      speed: 10,
    };
    reze.fx.beamCylinder(
      { x: a.x, y: a.y, z: gate.floorZ + gate.height / 2 },
      72,
      objectiveState.sprShockwave,
      opts
    );
    reze.fx.beamCylinder(
      { x: b.x, y: b.y, z: gate.floorZ + gate.height / 2 },
      72,
      objectiveState.sprShockwave,
      opts
    );
    reze.fx.beamCylinder({ x: mid.x, y: mid.y, z: mid.z }, Math.max(96, len / 2), objectiveState.sprShockwave, opts);
  }
  if (objectiveState.sprLgtning > 0) {
    const sparkColor = { r: 160, g: 220, b: 255 };
    reze.fx.beamPoints(
      mid,
      { x: a.x, y: a.y, z: gate.floorZ + 24 },
      objectiveState.sprLgtning,
      6,
      6,
      sparkColor,
      250,
      16,
      20
    );
    reze.fx.beamPoints(
      mid,
      { x: b.x, y: b.y, z: gate.floorZ + gate.height - 24 },
      objectiveState.sprLgtning,
      6,
      6,
      sparkColor,
      250,
      16,
      20
    );
    reze.fx.beamPoints(
      mid,
      { x: mid.x, y: mid.y, z: gate.floorZ + 8 },
      objectiveState.sprLgtning,
      6,
      8,
      sparkColor,
      250,
      16,
      20
    );
  }
  reze.fx.dlight(mid, 56, { r: 255, g: 140, b: 50 }, 24, 32);
  reze.sound.emitAt(mid, objectiveState.sndUnlock, 1.0, 1.0, 0, 120);
  broadcastDhud("BARRIER SHATTERED — PATH UNLOCKED!", { r: 90, g: 255, b: 130 }, 0.28, 3.0);
}

export function teleportPlayersToPoint(players, tpPoint, fadeColor) {
  const tp = normalizeTeleportPoint(tpPoint);
  if (!tp || !Array.isArray(players) || players.length === 0) return 0;
  const fz = probeFloor(tp);
  const base = { x: tp.x, y: tp.y, z: fz + 40 };

  const offsets = [{ x: 0, y: 0 }];
  const rings = [
    [6, 48],
    [10, 96],
    [12, 144],
  ];
  for (const [count, r] of rings) {
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2;
      offsets.push({ x: Math.cos(ang) * r, y: Math.sin(ang) * r });
    }
  }

  const fade = fadeColor || { r: 255, g: 255, b: 255, alpha: 110 };
  let teleported = 0;
  for (let idx = 0; idx < players.length; idx++) {
    const p = players[idx];
    if (!p || !p.connected || !p.alive) continue;
    if (typeof zoneEditor.isEditing === "function" && zoneEditor.isEditing(p.id)) continue;

    let chosen = null;
    const start = idx % offsets.length;
    for (let k = 0; k < offsets.length; k++) {
      const off = offsets[(start + k) % offsets.length];
      const cand = { x: base.x + off.x, y: base.y + off.y, z: base.z };
      if (reze.entities.isHullVacant(cand, false, p.id) === true) {
        chosen = cand;
        break;
      }
    }
    if (!chosen) chosen = base;

    p.origin = chosen;
    p.velocity = { x: 0, y: 0, z: 0 };
    if (!p.bot && !p.hltv) {
      p.screenFade({
        duration: 0.25,
        hold: 0.1,
        flags: 0,
        r: fade.r,
        g: fade.g,
        b: fade.b,
        alpha: fade.alpha,
      });
    }
    teleported++;
  }
  return teleported;
}

export function tickBossObjectives(now = reze.server.gameTime) {
  objectiveState.gateRenderCounter++;
  if (objectiveState.activeLocks.size === 0) return;
  const renderGate = objectiveState.gateRenderCounter % 3 === 0;

  for (const lock of objectiveState.activeLocks.values()) {
    if (renderGate) {
      if (lock.gate) {
        try {
          drawGateVisuals(lock.gate);
        } catch (err) {
          reze.server.error(`[ReZE BossObjectives] drawGateVisuals error: ${err}`);
        }
      }
      try {
        drawStructureVisuals(lock.structures);
      } catch (err) {
        reze.server.error(`[ReZE BossObjectives] drawStructureVisuals error: ${err}`);
      }
    }

    const gate = lock.gate;
    if (!gate) continue;

    const a = gate.pointA;
    const b = gate.pointB;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const nx = -dy / len;
    const ny = dx / len;
    const tx = dx / len;
    const ty = dy / len;

    for (const p of reze.players.alive()) {
      if (!p.connected) continue;
      if (zoneEditor.isEditing(p.id)) continue;

      if (p.origin.z + 36 < gate.floorZ - 12 || p.origin.z - 36 > gate.floorZ + gate.height + 16) continue;

      const vx = p.origin.x - a.x;
      const vy = p.origin.y - a.y;
      const proj = vx * tx + vy * ty;
      if (proj < -20 || proj > len + 20) {
        lock.playerSide.delete(p.id);
        continue;
      }
      const sd = vx * nx + vy * ny;

      if (Math.abs(sd) >= 46) {
        lock.playerSide.set(p.id, sd >= 0 ? 1 : -1);
        continue;
      }

      if (Math.abs(sd) < 44) {
        const pushSign = lock.playerSide.get(p.id) || (sd >= 0 ? 1 : -1);
        p.applyKnockback(
          { x: nx * pushSign * 380, y: ny * pushSign * 380, z: 90 },
          lock.entId,
          700,
          260
        );

        if (Math.abs(sd) < 28) {
          const cand = {
            x: p.origin.x + nx * pushSign * (34 - Math.abs(sd)),
            y: p.origin.y + ny * pushSign * (34 - Math.abs(sd)),
            z: p.origin.z,
          };
          if (reze.entities.isHullVacant(cand, false, p.id) === true) {
            p.origin = cand;
          }
        }

        const clamped = clamp(proj, 0, len);
        const onGate = { x: a.x + tx * clamped, y: a.y + ty * clamped, z: gate.floorZ + 28 };
        emitSparks(onGate);
        reze.sound.emitAt(p.origin, objectiveState.sndZap, 0.7, 0.9, 0, 90);
        if (!p.bot && !p.hltv) {
          p.screenFade({ duration: 0.2, hold: 0.05, flags: 0, r: 255, g: 40, b: 30, alpha: 90 });
          const lastWarn = lock.lastWarnAt.get(p.id) || -999;
          if (now - lastWarn >= 1.2) {
            lock.lastWarnAt.set(p.id, now);
            if (hud.isHudEnabled(p.id)) {
              p.dhud(
                {
                  r: 255,
                  g: 70,
                  b: 40,
                  x: -1.0,
                  y: 0.32,
                  holdTime: 1.0,
                  fadeIn: 0.05,
                  fadeOut: 0.2,
                },
                "BARRIER LOCKED — DEFEAT THE BOSS TO PASS!"
              );
            }
          }
        }
      }
    }
  }
}
