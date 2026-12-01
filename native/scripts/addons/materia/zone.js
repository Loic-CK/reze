import * as reze from "reze";
import {
  MATERIA_TYPES,
  MATERIA_PRESETS,
  castMateriaEffect,
} from "../materia_effects.js";
import {
  materiaContext,
  PICKUP_MIN_RADIUS,
  PICKUP_MAX_RADIUS,
  TEAMS,
  ZONE_MIN_RADIUS,
  ZONE_MAX_RADIUS,
  clamp,
  numOrUndef,
  outPrint,
  presetOf,
  toVec3,
} from "./context.js";
import { giveMateriaToPlayer } from "./instance.js";

export function normalizeMateriaZone(raw, idx = 0) {
  const r = raw && typeof raw === "object" ? raw : {};
  const i = Number.isFinite(Number(idx)) ? Math.max(0, Math.floor(Number(idx))) : 0;

  const typeRaw = String(r.materiaType || r.type || "").toLowerCase();
  const materiaType = MATERIA_TYPES.includes(typeRaw) ? typeRaw : MATERIA_TYPES[i % MATERIA_TYPES.length];
  const preset = MATERIA_PRESETS[materiaType];

  const teamRaw = String(r.team || "").toLowerCase();
  const team = TEAMS.includes(teamRaw) ? teamRaw : preset.team;

  return {
    id: typeof r.id === "string" && r.id ? r.id : "materia_" + (i + 1),
    label: typeof r.label === "string" && r.label ? r.label : `${preset.name} Materia`,
    materiaType,
    team,
    origin: toVec3(r.origin) || { x: 0, y: 0, z: 0 },
    pickupRadius: clamp(numOrUndef(r.pickupRadius, 48) ?? 48, PICKUP_MIN_RADIUS, PICKUP_MAX_RADIUS),
    radius: clamp(numOrUndef(r.radius, preset.radius) ?? preset.radius, 32, 1024),
    cooldown: clamp(numOrUndef(r.cooldown, preset.cooldown) ?? preset.cooldown, 5, 300),
    duration: clamp(numOrUndef(r.duration, preset.duration) ?? preset.duration, 0, 120),
    maxUses: Math.max(0, Math.floor(numOrUndef(r.maxUses, preset.maxUses) ?? 0)),
    dropOnDeath: r.dropOnDeath !== false,
    enabled: r.enabled !== false,
  };
}

export function createMateriaZoneFromTwoPoints(posA, posB, opts = {}) {
  const a = toVec3(posA) || { x: 0, y: 0, z: 0 };
  const b = toVec3(posB) || a;
  const o = opts && typeof opts === "object" ? opts : {};
  const existingCount = Number.isFinite(Number(o.existingCount))
    ? Math.max(0, Math.floor(Number(o.existingCount)))
    : materiaContext.materiaSpawns.length;

  const materiaType = MATERIA_TYPES[existingCount % MATERIA_TYPES.length];
  const preset = MATERIA_PRESETS[materiaType];

  const dist = Math.hypot(b.x - a.x, b.y - a.y, (b.z - a.z) * 0.5);
  const radius = dist < 64 ? preset.radius : clamp(dist, ZONE_MIN_RADIUS, ZONE_MAX_RADIUS);

  return normalizeMateriaZone(
    {
      id: "materia_" + (existingCount + 1),
      materiaType,
      origin: { x: a.x, y: a.y, z: a.z },
      radius,
    },
    existingCount
  );
}

export function renderMateriaZoneWireframe(playerId, zone, sprBeam, selected, drawLine) {
  if (!zone || !reze.fx) return;
  const spr = sprBeam || 0;
  if (typeof drawLine !== "function" && (!(spr > 0) || typeof reze.fx.beamPointsTo !== "function")) return;
  const preset = presetOf(zone.materiaType) || MATERIA_PRESETS.heal;
  const color = preset.color;
  const bright = selected ? 240 : 140;
  const o = zone.origin;
  const beam = (a, b, width) => {
    if (typeof drawLine === "function") drawLine(a, b, color, width, bright);
    else reze.fx.beamPointsTo(playerId, a, b, spr, 3, width, color, bright, 0, 0);
  };

  if (!selected) {
    const d = [
      { x: o.x + 14, y: o.y, z: o.z + 4 },
      { x: o.x, y: o.y + 14, z: o.z + 4 },
      { x: o.x - 14, y: o.y, z: o.z + 4 },
      { x: o.x, y: o.y - 14, z: o.z + 4 },
    ];
    for (let i = 0; i < 4; i++) beam(d[i], d[(i + 1) % 4], 3);
    beam({ x: o.x, y: o.y, z: o.z }, { x: o.x, y: o.y, z: o.z + 64 }, 3);
    return;
  }

  const p = [
    { x: o.x - 12, y: o.y - 12, z: o.z + 4 },
    { x: o.x + 12, y: o.y - 12, z: o.z + 4 },
    { x: o.x + 12, y: o.y + 12, z: o.z + 4 },
    { x: o.x - 12, y: o.y + 12, z: o.z + 4 },
  ];
  for (let i = 0; i < 4; i++) beam(p[i], p[(i + 1) % 4], 3);

  const apex = { x: o.x, y: o.y, z: o.z + 64 };
  for (let i = 0; i < 4; i++) beam(p[i], apex, 3);

  const r = zone.radius || preset.radius;
  const N = 12;
  let prev = null;
  for (let i = 0; i <= N; i++) {
    const ang = (i / N) * Math.PI * 2;
    const pt = { x: o.x + Math.cos(ang) * r, y: o.y + Math.sin(ang) * r, z: o.z + 4 };
    if (prev) beam(prev, pt, 2);
    prev = pt;
  }
}

export function getMateriaZoneSummaryLines(z) {
  if (!z) return [];
  const preset = presetOf(z.materiaType) || MATERIA_PRESETS.heal;
  return [
    `${z.label} [${z.id}] ${preset.name} [${preset.code}] team=${z.team} enabled=${z.enabled}`,
    `origin=(${Math.round(z.origin.x)}, ${Math.round(z.origin.y)}, ${Math.round(z.origin.z)}) radius=${Math.round(z.radius)} pickup=${Math.round(z.pickupRadius)}`,
    `cooldown=${z.cooldown}s duration=${z.duration}s maxUses=${z.maxUses === 0 ? "unlimited" : z.maxUses} dropOnDeath=${z.dropOnDeath}`,
  ];
}

export function nudgeMateriaZone(z, field, delta, aimPos = null) {
  if (!z) return null;
  const d = Number(delta);
  const step = Number.isFinite(d) ? d : 1;
  switch (String(field)) {
    case "materiaType": {
      const cur = MATERIA_TYPES.indexOf(z.materiaType);
      const ni = (((cur < 0 ? 0 : cur) + Math.round(step)) % MATERIA_TYPES.length + MATERIA_TYPES.length) % MATERIA_TYPES.length;
      z.materiaType = MATERIA_TYPES[ni];
      const preset = MATERIA_PRESETS[z.materiaType];
      z.label = `${preset.name} Materia`;
      break;
    }
    case "team": {
      const cur = TEAMS.indexOf(z.team);
      const ni = (((cur < 0 ? 0 : cur) + Math.round(step)) % TEAMS.length + TEAMS.length) % TEAMS.length;
      z.team = TEAMS[ni];
      break;
    }
    case "radius":
      z.radius = clamp((z.radius || 160) + step * (Math.abs(step) === 16 ? 1 : 1) * (Number.isFinite(d) ? d : 16), 32, 1024);
      break;
    case "cooldown":
      z.cooldown = clamp((z.cooldown || 30) + (Number.isFinite(d) ? d : 5), 5, 300);
      break;
    case "duration":
      z.duration = clamp((z.duration || 0) + (Number.isFinite(d) ? d : 1), 0, 120);
      break;
    case "pickupRadius":
      z.pickupRadius = clamp((z.pickupRadius || 48) + (Number.isFinite(d) ? d : 8), PICKUP_MIN_RADIUS, PICKUP_MAX_RADIUS);
      break;
    case "maxUses":
      z.maxUses = Math.max(0, Math.floor((z.maxUses || 0) + (Number.isFinite(d) ? d : 1)));
      break;
    case "dropOnDeath":
      z.dropOnDeath = z.dropOnDeath === false ? true : false;
      break;
    case "enabled":
      z.enabled = z.enabled === false ? true : false;
      break;
    case "z":
      z.origin = { ...z.origin, z: z.origin.z + (Number.isFinite(d) ? d : 4) };
      break;
    default:
      return null;
  }
  return z;
}

export function getMateriaFineTuneItems(zone, session) {
  const preset = presetOf(zone.materiaType) || MATERIA_PRESETS.heal;
  return [
    { id: "type", label: `Cycle Materia Type (now: ${preset.name})`, field: "materiaType", delta: 1 },
    { id: "team", label: `Cycle Team (now: ${zone.team})`, field: "team", delta: 1 },
    { id: "radius+", label: `Effect Radius +16 (now ${Math.round(zone.radius)})`, field: "radius", delta: 16 },
    { id: "radius-", label: "Effect Radius -16", field: "radius", delta: -16 },
    { id: "pickup+", label: `Pickup Radius +8 (now ${Math.round(zone.pickupRadius)})`, field: "pickupRadius", delta: 8 },
    { id: "pickup-", label: "Pickup Radius -8", field: "pickupRadius", delta: -8 },
    { id: "z+", label: "Origin Z +4", field: "z", delta: 4 },
    { id: "z-", label: "Origin Z -4", field: "z", delta: -4 },
  ];
}

export function getMateriaSettingsItems(zone, session) {
  return [
    { id: "cd+", label: `Cooldown +5s (now ${zone.cooldown}s)`, field: "cooldown", delta: 5 },
    { id: "cd-", label: "Cooldown -5s", field: "cooldown", delta: -5 },
    { id: "dur+", label: `Duration +1s (now ${zone.duration}s)`, field: "duration", delta: 1 },
    { id: "dur-", label: "Duration -1s", field: "duration", delta: -1 },
    { id: "uses+", label: `Max Uses +1 (now ${zone.maxUses === 0 ? "unlimited" : zone.maxUses})`, field: "maxUses", delta: 1 },
    { id: "uses-", label: "Max Uses -1 (0 = unlimited)", field: "maxUses", delta: -1 },
    { id: "drop", label: `Drop On Death (now: ${zone.dropOnDeath ? "ON" : "OFF"})`, field: "dropOnDeath", delta: 1 },
    { id: "enabled", label: `Enabled (now: ${zone.enabled === false ? "OFF" : "ON"})`, field: "enabled", delta: 1 },
  ];
}

export function getMateriaCustomMenuItems(zone, session) {
  const preset = presetOf(zone.materiaType) || MATERIA_PRESETS.heal;
  return [
    { id: "move_spawn_here", label: "Move Spawn Here (Crosshair)", enabled: true },
    { id: "test_cast_here", label: `Test-Cast ${preset.name} Here`, enabled: true },
    { id: "give_self", label: `Give ${preset.name} Materia To Yourself`, enabled: true },
  ];
}

export function onMateriaCustomMenuAction(playerId, actionId, zone, session, aimPos) {
  const preset = presetOf(zone.materiaType) || MATERIA_PRESETS.heal;
  switch (String(actionId)) {
    case "move_spawn_here": {
      const pos = toVec3(aimPos) || zone.origin;
      zone.origin = { x: pos.x, y: pos.y, z: pos.z };
      const inst = materiaContext.activeInstances.find((i) => i.zoneId === zone.id && i.state === "world");
      if (inst) inst.origin = { x: pos.x, y: pos.y, z: pos.z };
      return { changed: true, message: `^4[ReZE]^1 Materia spawn #${zone.id} moved to crosshair (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)}).` };
    }
    case "test_cast_here": {
      const pos = toVec3(aimPos) || zone.origin;
      const res = castMateriaEffect(playerId, zone, pos);
      return {
        changed: false,
        message: `^4[ReZE]^1 Test-cast ${preset.name} [${preset.code}]: ${res.summary} (affected: ${res.affectedCount}).`,
      };
    }
    case "give_self": {
      const inst = giveMateriaToPlayer(playerId, zone.materiaType, { force: true, fromZone: zone });
      return {
        changed: false,
        message: inst
          ? `^4[ReZE]^1 Given ^3${preset.name} Materia^1 [${preset.code}] to yourself.`
          : `^4[ReZE]^1 Could not give materia (invalid type or player).`,
      };
    }
    default:
      return { changed: false, message: `^4[ReZE]^1 Unknown materia action '${actionId}'.` };
  }
}

export function onMateriaTestZone(playerId, zone, onDone) {
  const p = reze.players.byId(playerId);
  const preset = presetOf(zone.materiaType) || MATERIA_PRESETS.heal;
  if (p && p.connected && !p.bot && !p.hltv) {
    p.chat(`^4[ReZE]^1 Test-casting ^3${preset.name} Materia^1 [${preset.code}] at zone #${zone.id}...`);
  }
  const res = castMateriaEffect(playerId, zone, zone.origin);
  if (p && p.connected && !p.bot && !p.hltv) {
    p.chat(`^4[ReZE]^1 Result: ${res.summary} (affected: ${res.affectedCount})`);
  }
  outPrint(playerId, `[ReZE Materia] Test cast zone #${zone.id} (${zone.materiaType}): ${res.summary} affected=${res.affectedCount}`);
  const tid = reze.setTimeout(() => {
    if (typeof onDone === "function") onDone();
  }, 2500);
  return tid;
}
