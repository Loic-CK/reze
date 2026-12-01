import * as reze from "reze";
import * as zoneEditor from "../../modules/zone_editor.js";
import {
  DEFAULT_GATE_HEIGHT,
  DEFAULT_WALL_HEIGHT,
  MAX_GATE_HEIGHT,
  MAX_STRUCTURES,
  MAX_WAYPOINTS,
  MIN_GATE_HEIGHT,
  PATROL_MODES,
  clamp,
  normalizeGate,
  normalizePatrolMode,
  normalizeStructures,
  normalizeTeleportPoint,
  normalizeWaypoints,
} from "./schema.js";
import { probeFloor } from "./support.js";

function beamEmitter(playerId, sprBeam, drawLine) {
  return (a, b, color, width, brightness) =>
    typeof drawLine === "function"
      ? drawLine(a, b, color, width, brightness)
      : reze.fx.beamPointsTo(playerId, a, b, sprBeam, 5, width, color, brightness, 0, 1);
}

export function renderObjectivesWireframe(playerId, zone, sprBeam, selected, drawLine) {
  if (!selected) return;
  if (!zone || (typeof drawLine !== "function" && (!(sprBeam > 0) || typeof reze.fx.beamPointsTo !== "function"))) return;

  const emit = beamEmitter(playerId, sprBeam, drawLine);
  const cyan = selected ? { r: 130, g: 255, b: 255 } : { r: 90, g: 240, b: 255 };
  const wps = normalizeWaypoints(zone.waypoints);
  const mode = normalizePatrolMode(zone.patrolMode);
  const zoneFloor = Number.isFinite(Number(zone.floorZ)) ? Number(zone.floorZ) : 0;

  for (let i = 0; i < wps.length; i++) {
    const w = wps[i];
    const fz = Number.isFinite(w.z) ? w.z : zoneFloor;
    emit({ x: w.x, y: w.y, z: fz }, { x: w.x, y: w.y, z: fz + 68 }, cyan, 8, 220);
    let j = i + 1;
    if (j >= wps.length) {
      if (mode !== "patrol_loop") continue;
      j = 0;
    }
    if (j === i) continue;
    const n = wps[j];
    const nz = Number.isFinite(n.z) ? n.z : zoneFloor;
    emit({ x: w.x, y: w.y, z: fz + 24 }, { x: n.x, y: n.y, z: nz + 24 }, cyan, 5, 200);
  }

  const gate = normalizeGate(zone.gate);
  if (gate) {
    const gc = selected ? { r: 255, g: 130, b: 40 } : { r: 230, g: 70, b: 30 };
    const a = gate.pointA;
    const b = gate.pointB;
    emit({ x: a.x, y: a.y, z: gate.floorZ }, { x: a.x, y: a.y, z: gate.floorZ + gate.height }, gc, 10, 240);
    emit({ x: b.x, y: b.y, z: gate.floorZ }, { x: b.x, y: b.y, z: gate.floorZ + gate.height }, gc, 10, 240);
    const railZs = [gate.floorZ + 18, gate.floorZ + gate.height - 8];
    for (const z of railZs) {
      emit({ x: a.x, y: a.y, z }, { x: b.x, y: b.y, z }, gc, 6, 230);
    }
    emit(
      { x: a.x, y: a.y, z: gate.floorZ + 12 },
      { x: b.x, y: b.y, z: gate.floorZ + gate.height - 12 },
      { r: 255, g: 40, b: 20 },
      4,
      220
    );
  }

  const structs = normalizeStructures(zone.structures);
  for (const s of structs) {
    if (s.kind === "floor") {
      const fc = selected ? { r: 130, g: 255, b: 255 } : cyan;
      const corners = [
        { x: s.mins.x, y: s.mins.y, z: s.maxs.z },
        { x: s.maxs.x, y: s.mins.y, z: s.maxs.z },
        { x: s.maxs.x, y: s.maxs.y, z: s.maxs.z },
        { x: s.mins.x, y: s.maxs.y, z: s.maxs.z },
      ];
      for (let i = 0; i < 4; i++) {
        emit(corners[i], corners[(i + 1) % 4], fc, 8, 220);
      }
      emit(corners[0], corners[2], fc, 6, 200);
    } else if (s.kind === "wall") {
      const wc = selected ? { r: 255, g: 130, b: 40 } : { r: 230, g: 70, b: 30 };
      const a = s.pointA;
      const b = s.pointB;
      emit({ x: a.x, y: a.y, z: s.floorZ }, { x: a.x, y: a.y, z: s.floorZ + s.height }, wc, 10, 240);
      emit({ x: b.x, y: b.y, z: s.floorZ }, { x: b.x, y: b.y, z: s.floorZ + s.height }, wc, 10, 240);
      const railZs = [s.floorZ + 18, s.floorZ + s.height - 8];
      for (const z of railZs) {
        emit({ x: a.x, y: a.y, z }, { x: b.x, y: b.y, z }, wc, 6, 230);
      }
    }
  }

  const tpHuman = normalizeTeleportPoint(zone.humanTeleport);
  if (tpHuman) {
    const blue = { r: 80, g: 150, b: 255 };
    emit({ x: tpHuman.x, y: tpHuman.y, z: tpHuman.z }, { x: tpHuman.x, y: tpHuman.y, z: tpHuman.z + 96 }, blue, 10, 240);
    emit({ x: tpHuman.x - 24, y: tpHuman.y, z: tpHuman.z + 4 }, { x: tpHuman.x + 24, y: tpHuman.y, z: tpHuman.z + 4 }, blue, 6, 200);
    emit({ x: tpHuman.x, y: tpHuman.y - 24, z: tpHuman.z + 4 }, { x: tpHuman.x, y: tpHuman.y + 24, z: tpHuman.z + 4 }, blue, 6, 200);
  }
  const tpZombie = normalizeTeleportPoint(zone.zombieTeleport);
  if (tpZombie) {
    const green = { r: 90, g: 255, b: 120 };
    emit({ x: tpZombie.x, y: tpZombie.y, z: tpZombie.z }, { x: tpZombie.x, y: tpZombie.y, z: tpZombie.z + 96 }, green, 10, 240);
    emit({ x: tpZombie.x - 24, y: tpZombie.y, z: tpZombie.z + 4 }, { x: tpZombie.x + 24, y: tpZombie.y, z: tpZombie.z + 4 }, green, 6, 200);
    emit({ x: tpZombie.x, y: tpZombie.y - 24, z: tpZombie.z + 4 }, { x: tpZombie.x, y: tpZombie.y + 24, z: tpZombie.z + 4 }, green, 6, 200);
  }
  const tpExit = normalizeTeleportPoint(zone.humanExitTeleport);
  if (tpExit) {
    const mint = { r: 80, g: 255, b: 210 };
    emit({ x: tpExit.x, y: tpExit.y, z: tpExit.z }, { x: tpExit.x, y: tpExit.y, z: tpExit.z + 96 }, mint, 10, 240);
    emit({ x: tpExit.x - 24, y: tpExit.y, z: tpExit.z + 4 }, { x: tpExit.x + 24, y: tpExit.y, z: tpExit.z + 4 }, mint, 6, 200);
    emit({ x: tpExit.x, y: tpExit.y - 24, z: tpExit.z + 4 }, { x: tpExit.x, y: tpExit.y + 24, z: tpExit.z + 4 }, mint, 6, 200);
  }
}

export function renderObjectivesDraftOverlay(playerId, session, sprBeam, aimPos, drawLine) {
  if (!session || !aimPos) return;
  if (typeof drawLine !== "function" && (!(sprBeam > 0) || typeof reze.fx.beamPointsTo !== "function")) return;

  const emit = beamEmitter(playerId, sprBeam, drawLine);
  if (session.draftGateA) {
    const a = session.draftGateA;
    const orange = { r: 255, g: 150, b: 40 };
    emit({ x: a.x, y: a.y, z: a.z }, { x: a.x, y: a.y, z: a.z + 96 }, orange, 10, 240);
    emit({ x: a.x, y: a.y, z: a.z + 24 }, { x: aimPos.x, y: aimPos.y, z: aimPos.z }, orange, 6, 200);
  }

  if (session.draftFloorA) {
    const a = session.draftFloorA;
    const cyan = { r: 90, g: 240, b: 255 };
    emit({ x: a.x, y: a.y, z: a.z }, { x: a.x, y: a.y, z: a.z + 64 }, cyan, 10, 240);
    emit({ x: a.x, y: a.y, z: a.z + 8 }, { x: aimPos.x, y: aimPos.y, z: aimPos.z }, cyan, 6, 200);
  }

  if (session.draftWallA) {
    const a = session.draftWallA;
    const wallOrange = { r: 255, g: 110, b: 40 };
    emit({ x: a.x, y: a.y, z: a.z }, { x: a.x, y: a.y, z: a.z + DEFAULT_WALL_HEIGHT }, wallOrange, 10, 240);
    emit({ x: a.x, y: a.y, z: a.z + 24 }, { x: aimPos.x, y: aimPos.y, z: aimPos.z }, wallOrange, 6, 200);
  }
}

export function getBossObjectivesMenuItems(zone, session) {
  const wps = Array.isArray(zone.waypoints) ? zone.waypoints : [];
  const gate = normalizeGate(zone.gate);
  const hasDraftA = !!(session && session.draftGateA);
  const mode = normalizePatrolMode(zone.patrolMode);
  const structs = normalizeStructures(zone.structures);
  const hasDraftFloorA = !!(session && session.draftFloorA);
  const hasDraftWallA = !!(session && session.draftWallA);
  return [
    {
      id: "floor_a",
      label: `Add Boss Floor - Corner A${hasDraftFloorA ? " [SET]" : ""}`,
      enabled: structs.length < MAX_STRUCTURES,
    },
    { id: "floor_b", label: "Add Boss Floor - Corner B & Build", enabled: hasDraftFloorA },
    {
      id: "wall_a",
      label: `Add Boss Wall - Corner A${hasDraftWallA ? " [SET]" : ""}`,
      enabled: structs.length < MAX_STRUCTURES,
    },
    { id: "wall_b", label: "Add Boss Wall - Corner B & Build", enabled: hasDraftWallA },
    {
      id: "struct_pop",
      label: `Undo Last Wall/Floor (${structs.length}/${MAX_STRUCTURES})`,
      enabled: structs.length > 0,
    },
    { id: "struct_clear", label: "Clear All Walls/Floors", enabled: structs.length > 0 },
    {
      id: "tp_human",
      label: `Set Human Boss TP Here${zone.humanTeleport ? " [SET]" : ""}`,
      enabled: true,
    },
    {
      id: "tp_human_exit",
      label: `Set Human Exit TP (On Boss Death)${zone.humanExitTeleport ? " [SET]" : ""}`,
      enabled: true,
    },
    {
      id: "tp_zombie",
      label: `Set Zombie Cage TP Here${zone.zombieTeleport ? " [SET]" : ""}`,
      enabled: true,
    },
    {
      id: "tp_clear",
      label: "Clear Human & Zombie TPs",
      enabled: !!(zone.humanTeleport || zone.humanExitTeleport || zone.zombieTeleport),
    },
    {
      id: "wp_add",
      label: `Add Patrol Waypoint at Crosshair (${wps.length}/${MAX_WAYPOINTS})`,
      enabled: wps.length < MAX_WAYPOINTS,
    },
    { id: "wp_pop", label: "Remove Last Waypoint", enabled: wps.length > 0 },
    { id: "wp_clear", label: "Clear All Waypoints", enabled: wps.length > 0 },
    { id: "patrol_mode", label: `Cycle Path Mode (now: ${mode})`, enabled: true },
    { id: "gate_a", label: `Set Gate Point A at Crosshair${hasDraftA ? " [SET]" : ""}`, enabled: true },
    { id: "gate_b", label: "Set Gate Point B & Build Barrier", enabled: hasDraftA },
    {
      id: "gate_h+",
      label: `Gate Height +32 (now ${gate ? Math.round(gate.height) : DEFAULT_GATE_HEIGHT}u)`,
      enabled: !!gate,
    },
    { id: "gate_h-", label: "Gate Height -32", enabled: !!gate },
    { id: "gate_clear", label: "Clear Energy Gate", enabled: !!gate },
    {
      id: "lock_escape",
      label: `Toggle Lock Escape (now ${zone.lockEscape !== false ? "ON" : "OFF"})`,
      enabled: true,
    },
    {
      id: "auto_win",
      label: `Toggle Auto-Win on Kill (now ${zone.autoWinOnKill ? "ON" : "OFF"})`,
      enabled: true,
    },
  ];
}

export function handleBossObjectivesMenuAction(playerId, actionId, zone, session, aimPos) {
  if (!zone) return { changed: false, message: "^4[ReZE]^1 No boss zone selected." };
  const pos = aimPos || zoneEditor.getAimOrFeetPos(playerId);

  switch (actionId) {
    case "floor_a": {
      const fz = probeFloor(pos);
      if (session) session.draftFloorA = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(fz) };
      return {
        changed: false,
        message: `^4[ReZE]^1 Floor Corner A set at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(fz)}) — aim at the opposite corner and pick ^3Add Boss Floor - Corner B & Build^1.`,
      };
    }
    case "floor_b": {
      if (!session || !session.draftFloorA) {
        return { changed: false, message: "^4[ReZE]^1 Set Floor Corner A first." };
      }
      if (!Array.isArray(zone.structures)) zone.structures = [];
      if (normalizeStructures(zone.structures).length >= MAX_STRUCTURES) {
        return { changed: false, message: `^4[ReZE]^1 Structure limit reached (${MAX_STRUCTURES}).` };
      }
      const a = session.draftFloorA;
      const b = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(probeFloor(pos)) };
      const built = normalizeStructures([{ kind: "floor", mins: a, maxs: b }])[0];
      if (!built) {
        return { changed: false, message: "^4[ReZE]^1 Floor too small — corners must span at least 16u on both X and Y." };
      }
      zone.structures.push(built);
      session.draftFloorA = null;
      return {
        changed: true,
        message: `^4[ReZE]^1 Boss floor built — ${Math.round(built.maxs.x - built.mins.x)} x ${Math.round(built.maxs.y - built.mins.y)}u (${zone.structures.length}/${MAX_STRUCTURES}).`,
      };
    }
    case "wall_a": {
      const fz = probeFloor(pos);
      if (session) session.draftWallA = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(fz) };
      return {
        changed: false,
        message: `^4[ReZE]^1 Wall Corner A set at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(fz)}) — aim at the far end and pick ^3Add Boss Wall - Corner B & Build^1.`,
      };
    }
    case "wall_b": {
      if (!session || !session.draftWallA) {
        return { changed: false, message: "^4[ReZE]^1 Set Wall Corner A first." };
      }
      if (!Array.isArray(zone.structures)) zone.structures = [];
      if (normalizeStructures(zone.structures).length >= MAX_STRUCTURES) {
        return { changed: false, message: `^4[ReZE]^1 Structure limit reached (${MAX_STRUCTURES}).` };
      }
      const a = session.draftWallA;
      const b = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(probeFloor(pos)) };
      const built = normalizeStructures([{ kind: "wall", pointA: a, pointB: b }])[0];
      if (!built) {
        return { changed: false, message: "^4[ReZE]^1 Wall points too close (<16u) — aim further apart." };
      }
      zone.structures.push(built);
      session.draftWallA = null;
      return {
        changed: true,
        message: `^4[ReZE]^1 Boss wall built — ${Math.round(Math.hypot(b.x - a.x, b.y - a.y))}u long, ${built.height}u tall, ${built.thickness}u thick (${zone.structures.length}/${MAX_STRUCTURES}).`,
      };
    }
    case "struct_pop": {
      if (!Array.isArray(zone.structures) || zone.structures.length === 0) {
        return { changed: false, message: "^4[ReZE]^1 No walls/floors to remove." };
      }
      zone.structures.pop();
      return {
        changed: true,
        message: `^4[ReZE]^1 Removed last wall/floor — ${zone.structures.length}/${MAX_STRUCTURES} left.`,
      };
    }
    case "struct_clear": {
      if (normalizeStructures(zone.structures).length === 0) {
        return { changed: false, message: "^4[ReZE]^1 No walls/floors to clear." };
      }
      zone.structures = [];
      return { changed: true, message: "^4[ReZE]^1 All walls/floors cleared." };
    }
    case "tp_human": {
      zone.humanTeleport = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) };
      return {
        changed: true,
        message: `^4[ReZE]^1 Human boss TP set at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)}).`,
      };
    }
    case "tp_human_exit": {
      zone.humanExitTeleport = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) };
      return {
        changed: true,
        message: `^4[ReZE]^1 Human exit TP set at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)}).`,
      };
    }
    case "tp_zombie": {
      zone.zombieTeleport = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) };
      return {
        changed: true,
        message: `^4[ReZE]^1 Zombie cage TP set at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)}).`,
      };
    }
    case "tp_clear": {
      if (!zone.humanTeleport && !zone.humanExitTeleport && !zone.zombieTeleport) {
        return { changed: false, message: "^4[ReZE]^1 No teleports set." };
      }
      zone.humanTeleport = null;
      zone.humanExitTeleport = null;
      zone.zombieTeleport = null;
      return { changed: true, message: "^4[ReZE]^1 Human & zombie TPs cleared." };
    }
    case "wp_add": {
      if (!Array.isArray(zone.waypoints)) zone.waypoints = [];
      if (zone.waypoints.length >= MAX_WAYPOINTS) {
        return { changed: false, message: `^4[ReZE]^1 Waypoint limit reached (${MAX_WAYPOINTS}).` };
      }
      const fz = probeFloor(pos);
      zone.waypoints.push({ x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(fz) });
      if (normalizePatrolMode(zone.patrolMode) === "arena") zone.patrolMode = "patrol_pingpong";
      return {
        changed: true,
        message: `^4[ReZE]^1 Waypoint ${zone.waypoints.length}/${MAX_WAYPOINTS} added at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(fz)}). Path mode -> ^3${zone.patrolMode}^1.`,
      };
    }
    case "wp_pop": {
      const wps = Array.isArray(zone.waypoints) ? zone.waypoints : [];
      if (wps.length === 0) return { changed: false, message: "^4[ReZE]^1 No waypoints to remove." };
      const removed = wps.pop();
      if (wps.length === 0 && normalizePatrolMode(zone.patrolMode) !== "arena") zone.patrolMode = "arena";
      return {
        changed: true,
        message: `^4[ReZE]^1 Removed waypoint (${Math.round(removed.x)}, ${Math.round(removed.y)}, ${Math.round(removed.z)}) — ${wps.length} left.`,
      };
    }
    case "wp_clear": {
      const wps = Array.isArray(zone.waypoints) ? zone.waypoints : [];
      if (wps.length === 0) return { changed: false, message: "^4[ReZE]^1 No waypoints to clear." };
      zone.waypoints = [];
      zone.patrolMode = "arena";
      zone.wpIndex = 0;
      zone.wpDir = 1;
      return { changed: true, message: "^4[ReZE]^1 All waypoints cleared — path mode reset to ^3arena^1." };
    }
    case "patrol_mode": {
      const cur = normalizePatrolMode(zone.patrolMode);
      zone.patrolMode = PATROL_MODES[(PATROL_MODES.indexOf(cur) + 1) % PATROL_MODES.length];
      return { changed: true, message: `^4[ReZE]^1 Path mode -> ^3${zone.patrolMode}^1.` };
    }
    case "gate_a": {
      const fz = probeFloor(pos);
      if (session) session.draftGateA = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(fz) };
      return {
        changed: false,
        message: `^4[ReZE]^1 Gate Point A set at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(fz)}) — now aim at the far side and pick ^3Set Gate Point B & Build Barrier^1.`,
      };
    }
    case "gate_b": {
      if (!session || !session.draftGateA) {
        return { changed: false, message: "^4[ReZE]^1 Set Gate Point A first." };
      }
      const a = session.draftGateA;
      const b = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(probeFloor(pos)) };
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      if (dist < 16) {
        return { changed: false, message: "^4[ReZE]^1 Gate points too close (<16u) — aim further apart." };
      }
      zone.gate = normalizeGate({
        pointA: a,
        pointB: b,
        floorZ: Math.min(a.z, b.z),
        height: DEFAULT_GATE_HEIGHT,
      });
      session.draftGateA = null;
      return {
        changed: true,
        message: `^4[ReZE]^1 Energy barrier built — ${Math.round(dist)}u wide, ${DEFAULT_GATE_HEIGHT}u tall.`,
      };
    }
    case "gate_h+":
    case "gate_h-": {
      const gate = normalizeGate(zone.gate);
      if (!gate) return { changed: false, message: "^4[ReZE]^1 No energy gate built yet." };
      gate.height = clamp(gate.height + (actionId === "gate_h+" ? 32 : -32), MIN_GATE_HEIGHT, MAX_GATE_HEIGHT);
      zone.gate = gate;
      return { changed: true, message: `^4[ReZE]^1 Gate height -> ^3${Math.round(gate.height)}u^1.` };
    }
    case "gate_clear": {
      if (!normalizeGate(zone.gate)) return { changed: false, message: "^4[ReZE]^1 No energy gate built yet." };
      zone.gate = null;
      if (session) session.draftGateA = null;
      return { changed: true, message: "^4[ReZE]^1 Energy gate cleared." };
    }
    case "lock_escape": {
      zone.lockEscape = zone.lockEscape === false ? true : false;
      return {
        changed: true,
        message: `^4[ReZE]^1 Lock escape on boss spawn: ${zone.lockEscape ? "^3ON" : "OFF"}^1 (default ON).`,
      };
    }
    case "auto_win": {
      zone.autoWinOnKill = !zone.autoWinOnKill;
      return {
        changed: true,
        message: `^4[ReZE]^1 Auto-win (escape) on boss kill: ${zone.autoWinOnKill ? "^3ON" : "OFF"}^1.`,
      };
    }
    default:
      return { changed: false, message: `^4[ReZE]^1 Unknown objective action '${actionId}'.` };
  }
}

export const bossZoneAdapterHooks = {
  customMenuLabel: "Objectives & Path",
  getCustomMenuItems: getBossObjectivesMenuItems,
  onCustomMenuAction: handleBossObjectivesMenuAction,
  renderDraftOverlay: renderObjectivesDraftOverlay,
};
