import * as reze from "reze";
import {
  SND_BEAM,
  WALL_AHEAD,
  WALL_HEIGHT,
  WALL_THICK,
  WALL_WIDTH,
} from "./definitions.js";
import { effectState } from "./state.js";
import { cylinderFx, dlightFx, soundAt } from "./shared.js";

function drawWallWireframe(wall) {
  const sprLaser = effectState.spriteIds.laser;
  if (!(sprLaser > 0) || typeof reze.fx.beamPoints !== "function") return;
  const mn = wall.mins;
  const mx = wall.maxs;
  const corners = [
    { x: mn.x, y: mn.y, z: mn.z },
    { x: mx.x, y: mn.y, z: mn.z },
    { x: mn.x, y: mx.y, z: mn.z },
    { x: mx.x, y: mx.y, z: mn.z },
    { x: mn.x, y: mn.y, z: mx.z },
    { x: mx.x, y: mn.y, z: mx.z },
    { x: mn.x, y: mx.y, z: mx.z },
    { x: mx.x, y: mx.y, z: mx.z },
  ];
  const edges = [
    [0, 1], [2, 3], [4, 5], [6, 7],
    [0, 2], [1, 3], [4, 6], [5, 7],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  for (const [a, b] of edges) {
    reze.fx.beamPoints(corners[a], corners[b], sprLaser, 2, 3, wall.color, 220, 0, 1);
  }
}

function shatterWall(wall) {
  if (typeof reze.fx.sparks === "function") reze.fx.sparks(wall.center);
  soundAt(wall.center, SND_BEAM, 120);
  const ent = reze.entities.byId(wall.entId);
  if (ent && ent.valid) ent.remove();
}

export function castWall(casterId, spec, origin, duration) {
  const now = reze.server.gameTime;
  const p = casterId >= 1 ? reze.players.byId(casterId) : null;
  const yawDeg = p && p.viewAngles ? Number(p.viewAngles.y) || 0 : 0;
  const snappedDeg = Math.round(yawDeg / 90) * 90;
  const rad = (snappedDeg * Math.PI) / 180;
  const fwd = { x: Math.cos(rad), y: Math.sin(rad), z: 0 };
  const center = { x: origin.x + fwd.x * WALL_AHEAD, y: origin.y + fwd.y * WALL_AHEAD, z: origin.z };

  const tr = reze.entities.traceLine(
    { x: center.x, y: center.y, z: center.z + 64 },
    { x: center.x, y: center.y, z: center.z - 512 },
    casterId >= 1 ? casterId : 0,
    true
  );
  const floorZ = tr && !tr.allSolid && tr.fraction < 1.0 ? tr.endPos.z : center.z - 36;

  const halfW = WALL_WIDTH / 2;
  const halfT = WALL_THICK / 2;
  let mins;
  let maxs;
  if (((snappedDeg % 180) + 180) % 180 === 0) {
    mins = { x: center.x - halfT, y: center.y - halfW, z: floorZ };
    maxs = { x: center.x + halfT, y: center.y + halfW, z: floorZ + WALL_HEIGHT };
  } else {
    mins = { x: center.x - halfW, y: center.y - halfT, z: floorZ };
    maxs = { x: center.x + halfW, y: center.y + halfT, z: floorZ + WALL_HEIGHT };
  }

  const ent = reze.entities.createSolidBox(mins, maxs, "", "reze_materia_wall");
  if (!ent) {
    return { ok: false, summary: "Earth Wall spawn failed (no solid box)", affectedCount: 0 };
  }
  const wall = {
    ent,
    entId: ent.id,
    mins,
    maxs,
    center: { x: center.x, y: center.y, z: floorZ + WALL_HEIGHT / 2 },
    until: now + duration,
    casterId,
    color: spec.color,
  };
  effectState.activeWalls.push(wall);
  cylinderFx(wall.center, 60, spec.color, 8, 10);
  dlightFx(wall.center, 34, spec.color, 20);
  soundAt(wall.center, SND_BEAM, 100);
  return {
    ok: true,
    summary: `Earth Wall raised ${WALL_AHEAD}u ahead (${WALL_WIDTH}x${WALL_THICK}x${WALL_HEIGHT}) for ${duration.toFixed(1)}s`,
    affectedCount: 1,
  };
}

export function tickWalls(now) {
  for (let i = effectState.activeWalls.length - 1; i >= 0; i--) {
    const wall = effectState.activeWalls[i];
    if (now >= wall.until) {
      shatterWall(wall);
      effectState.activeWalls.splice(i, 1);
      continue;
    }
    drawWallWireframe(wall);
  }
}

export function clearAllWalls() {
  for (const wall of effectState.activeWalls) {
    shatterWall(wall);
  }
  effectState.activeWalls.length = 0;
}
