import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as i18n from "../../core/i18n.js";
import * as admin from "../../modules/admin.js";
import * as hud from "../../modules/hud.js";
import * as zoneEditor from "../../modules/zone_editor.js";
import {
  MATERIA_TYPES,
  clearPlayerEffectState,
  getActiveEffectCounts,
  getActiveWallCount,
} from "../materia_effects.js";
import {
  materiaContext,
  MATERIA_WEAPON_CLASS,
  MATERIA_WEAPON_ID,
  outPrint,
  presetOf,
  stripQuotes,
} from "./context.js";
import {
  castPlayerMateria,
  dropPlayerMateria,
  getPlayerMateria,
  giveMateriaToPlayer,
  removeInstance,
  spawnMateriaAt,
  stripMateriaPistol,
} from "./instance.js";
import { clearRoundMateria } from "./lifecycle.js";
import {
  formatEntWatchLines,
  isEntWatchEnabledFor,
  onEntityTouch,
  onEntityUse,
  onTick1Hz,
  onTick10Hz,
  setEntWatchEnabledFor,
} from "./pickup.js";

function resolveTargetPlayer(actorId, arg) {
  const q = stripQuotes(arg);
  if (!q) return null;
  const all = reze.players.all().filter((p) => p.connected && !p.hltv);
  let match = null;
  if (q.startsWith("#")) {
    const uid = Number(q.slice(1));
    if (Number.isFinite(uid)) match = all.find((p) => p.userId === uid) || null;
  }
  if (!match && /^\d+$/.test(q)) {
    const slot = Number(q);
    match = all.find((p) => p.id === slot) || all.find((p) => p.userId === slot) || null;
  }
  if (!match) {
    const lower = q.toLowerCase();
    match = all.find((p) => p.name.toLowerCase() === lower) || null;
    if (!match) {
      const partial = all.filter((p) => p.name.toLowerCase().includes(lower));
      if (partial.length === 1) match = partial[0];
      else if (partial.length > 1) {
        outPrint(actorId, `[ReZE Materia] Multiple players match '${q}'. Be more specific or use #userid.`);
        return null;
      }
    }
  }
  if (!match) outPrint(actorId, `[ReZE Materia] No player matching '${q}' found.`);
  return match;
}

function printStatus(actorId) {
  const lines = [];
  lines.push("===== ReZE Materia Status =====");
  lines.push(
    `Map: ${reze.server.mapName || "?"} | State: ${core.getState()} | Zones: ${materiaContext.materiaSpawns.length}`
  );
  for (const z of materiaContext.materiaSpawns) {
    const preset = presetOf(z.materiaType) || { name: z.materiaType };
    lines.push(
      `  zone #${z.id} ${preset.name} [${preset.code}] team=${z.team} enabled=${z.enabled !== false} radius=${Math.round(z.radius)} cd=${z.cooldown}s dur=${z.duration}s uses=${z.maxUses === 0 ? "inf" : z.maxUses}`
    );
  }
  lines.push(
    `Active instances: ${materiaContext.activeInstances.length} (walls: ${getActiveWallCount()})`
  );
  for (const line of formatEntWatchLines()) lines.push(`  ${line}`);
  const counts = getActiveEffectCounts();
  lines.push(
    `Effects: walls=${counts.walls} vortices=${counts.vortices} auras=${counts.auras} burns=${counts.burns} freezes=${counts.freezes}`
  );
  lines.push("===============================");
  for (const line of lines) outPrint(actorId, line);
  const p = actorId > 0 ? reze.players.byId(actorId) : null;
  if (p && p.connected) {
    p.chat(
      `^4[ReZE]^1 Materia: ${materiaContext.activeInstances.length} active instance(s), ${materiaContext.materiaSpawns.length} zone(s) — see console.`
    );
  }
}

function handleChatMateria(p, args) {
  const sub = String((args && args[0]) || "status").toLowerCase();
  if (sub === "status") {
    printStatus(p.id);
    return;
  }
  if (!admin.isAdmin(p.id)) {
    p.chat(i18n.t(p.id, "events.no_access"));
    return;
  }
  switch (sub) {
    case "edit": {
      const ok = zoneEditor.enterEditor(p.id, "materia");
      p.chat(ok ? "^4[ReZE]^1 Materia zone editor opened." : "^4[ReZE]^1 Could not enter the zone editor.");
      return;
    }
    case "give": {
      const target = resolveTargetPlayer(p.id, args[1]);
      const type = String(args[2] || "").toLowerCase();
      if (!target || !presetOf(type)) {
        p.chat(`^4[ReZE]^1 Usage: /materia give <player|#id> <${MATERIA_TYPES.join("|")}>`);
        return;
      }
      const inst = giveMateriaToPlayer(target.id, type, { force: true });
      p.chat(inst ? `^4[ReZE]^1 Gave ${presetOf(type).name} materia to ^3${target.name}^1.` : "^4[ReZE]^1 Give failed.");
      return;
    }
    case "spawn": {
      const type = String(args[1] || "").toLowerCase();
      if (!presetOf(type)) {
        p.chat(`^4[ReZE]^1 Usage: /materia spawn <${MATERIA_TYPES.join("|")}>`);
        return;
      }
      const yawRad = ((p.viewAngles ? p.viewAngles.y : 0) * Math.PI) / 180;
      const fwdX = Math.cos(yawRad);
      const fwdY = Math.sin(yawRad);
      const eyePos = {
        x: p.origin.x,
        y: p.origin.y,
        z: p.origin.z + (p.viewOfs && Number.isFinite(p.viewOfs.z) ? p.viewOfs.z : 18),
      };
      const targetPos = { x: eyePos.x + fwdX * 96, y: eyePos.y + fwdY * 96, z: eyePos.z };
      const tr = reze.entities.traceLine(eyePos, targetPos, p.id, true);
      let pos;
      if (tr && tr.fraction < 1.0) {
        pos = { x: tr.endPos.x - fwdX * 20, y: tr.endPos.y - fwdY * 20, z: tr.endPos.z };
      } else {
        pos = { x: targetPos.x, y: targetPos.y, z: targetPos.z };
      }
      let spawnZ = p.origin.z - 20;
      const floorTr = reze.entities.traceLine(
        { x: pos.x, y: pos.y, z: pos.z + 32 },
        { x: pos.x, y: pos.y, z: pos.z - 256 },
        p.id,
        true
      );
      if (floorTr && !floorTr.allSolid && floorTr.fraction < 1.0) {
        spawnZ = floorTr.endPos.z + 12;
      }
      const inst = spawnMateriaAt(type, { x: pos.x, y: pos.y, z: spawnZ });
      p.chat(inst ? `^4[ReZE]^1 Spawned ${presetOf(type).name} materia in front of you.` : "^4[ReZE]^1 Spawn failed.");
      return;
    }
    case "clear": {
      clearRoundMateria();
      i18n.broadcastChat("events.materia_admin_cleared");
      p.chat(i18n.t(p.id, "events.materia_cleared_self"));
      return;
    }
    default:
      printStatus(p.id);
  }
}

function onClientCommand(ev) {
  const p = ev.player;
  if (!p || !p.connected) return;
  const cmd = String(ev.command || "").toLowerCase();

  if (cmd === "say" || cmd === "say_team") {
    const text = stripQuotes(ev.args || "");
    const lower = text.toLowerCase();
    if (lower === "/use" || lower === "!use" || lower === "/cast" || lower === "!cast") {
      ev.cancel();
      if (!p.bot && !p.hltv) castPlayerMateria(p.id);
      return;
    }
    if (lower === "/dropmateria" || lower === "!dropmateria") {
      ev.cancel();
      if (!p.bot && !p.hltv) dropPlayerMateria(p.id);
      return;
    }
    if (lower === "/entwatch" || lower === "!entwatch" || lower === "/ew" || lower === "!ew") {
      ev.cancel();
      if (!p.bot && !p.hltv) {
        const nowOn = setEntWatchEnabledFor(p.id, !isEntWatchEnabledFor(p.id));
        p.chat(i18n.t(p.id, nowOn ? "events.entwatch_on" : "events.entwatch_off"));
      }
      return;
    }
    if (lower === "/materia" || lower === "!materia" || lower.startsWith("/materia ") || lower.startsWith("!materia ")) {
      ev.cancel();
      if (p.bot) return;
      const args = lower.includes(" ") ? text.slice(text.indexOf(" ") + 1).trim().split(/\s+/) : [];
      handleChatMateria(p, args);
      return;
    }
    return;
  }

  switch (cmd) {
    case "drop": {
      if (!p.alive || !core.isHuman(p.id)) return;
      if (p.activeWeaponId !== MATERIA_WEAPON_ID) return;
      if (getPlayerMateria(p.id) === null) return;
      ev.cancel();
      if (!p.bot && !p.hltv) dropPlayerMateria(p.id, { thrown: true });
      return;
    }
    case "reze_materia": {
      ev.cancel();
      if (!p.bot && !p.hltv) castPlayerMateria(p.id);
      return;
    }
    case "reze_materia_drop": {
      ev.cancel();
      if (!p.bot && !p.hltv) dropPlayerMateria(p.id);
      return;
    }
    case "reze_entwatch": {
      ev.cancel();
      if (!p.bot && !p.hltv) {
        const nowOn = setEntWatchEnabledFor(p.id, !isEntWatchEnabledFor(p.id));
        p.chat(i18n.t(p.id, nowOn ? "events.entwatch_on" : "events.entwatch_off"));
      }
      return;
    }
  }
}

function onPlayerKilledPost(ev) {
  if (!ev) return;
  const victim = Number(ev.victim) || 0;
  if (victim >= 1) {
    const inst = getPlayerMateria(victim);
    if (inst) {
      if (inst.dropOnDeath) dropPlayerMateria(victim);
      else removeInstance(inst);
    }
    const vp = reze.players.byId(victim);
    if (vp) stripMateriaPistol(vp);
    try {
      clearPlayerEffectState(victim);
    } catch (err) {
      reze.server.error(`[ReZE Materia] clearPlayerEffectState error: ${err}`);
    }
  }
}

function onInfectPost(ev) {
  if (!ev) return;
  const victim = Number(ev.victim ?? ev.id) || 0;
  if (victim < 1) return;
  const inst = getPlayerMateria(victim);
  if (inst) {
    if (inst.team === "human" || inst.team === "any") dropPlayerMateria(victim);
    else removeInstance(inst);
  }
  const vp = reze.players.byId(victim);
  if (vp) stripMateriaPistol(vp);
  try {
    clearPlayerEffectState(victim);
  } catch (err) {
    reze.server.error(`[ReZE Materia] clearPlayerEffectState error: ${err}`);
  }
}

function onPlayerDisconnect(ev) {
  if (!ev) return;
  const id = Number(ev.playerId) || 0;
  if (id < 1) return;
  const inst = getPlayerMateria(id);
  if (inst) {
    // dropOnDeath materia stays in the world at the carrier's last origin
    const dropped = inst.dropOnDeath && dropPlayerMateria(id);
    if (!dropped) removeInstance(inst);
  }
  const p = reze.players.byId(id);
  if (p) stripMateriaPistol(p);
  try {
    clearPlayerEffectState(id);
  } catch (_err) {
    // ignore
  }
  materiaContext.lastButtons.delete(id);
  materiaContext.lastEntityUseAt.delete(id);
  materiaContext.prevAttackHeld.delete(id);
  materiaContext.grantingWeapon.delete(id);
}

function onCanHavePlayerItem(ev) {
  if (!ev || ev.itemId !== MATERIA_WEAPON_ID) return;
  ev.canHave = Boolean(
    ev.player &&
      core.isHuman(ev.player.id) &&
      (materiaContext.grantingWeapon.has(ev.player.id) ||
        (getPlayerMateria(ev.player.id) !== null &&
          !ev.player.hasItem(MATERIA_WEAPON_CLASS)))
  );
  ev.cancel();
}

function onWeaponDeploy(ev) {
  if (!ev || ev.weaponId !== MATERIA_WEAPON_ID || !ev.player) return;
  const p = ev.player;
  if (ev.weaponEnt > 0) reze.entities.setWeaponClip(ev.weaponEnt, 0);
  else if (p.activeWeaponEnt > 0) reze.entities.setWeaponClip(p.activeWeaponEnt, 0);
  p.setBpAmmo(MATERIA_WEAPON_ID, 0);
  p.nextAttack = 0.6;
  const inst = getPlayerMateria(p.id);
  if (inst) {
    const cdLeft = (inst.lastEffectiveCooldown ?? inst.cooldown) - (reze.server.gameTime - inst.lastCastAt);
    const status =
      inst.maxUses > 0 && inst.usesLeft <= 0
        ? "EMPTY"
        : cdLeft > 0
          ? `${Math.ceil(cdLeft)}s cooldown`
          : "READY";
    hud.showToast(
      p.id,
      `${inst.label} Materia [${inst.code}] — ${status} (LMB/E: Cast | G: Throw)`,
      3.0
    );
  }
}

function cmdServerGive(args) {
  if (!args || args.length < 2) {
    reze.server.print(`[ReZE Materia] Usage: reze_materia_give <player|#id> <${MATERIA_TYPES.join("|")}>`);
    return;
  }
  const target = resolveTargetPlayer(0, args[0]);
  const type = String(args[1]).toLowerCase();
  if (!target) return;
  if (!presetOf(type)) {
    reze.server.print(`[ReZE Materia] Unknown materia type '${type}'. Types: ${MATERIA_TYPES.join(", ")}`);
    return;
  }
  const inst = giveMateriaToPlayer(target.id, type, { force: true });
  reze.server.print(inst ? `[ReZE Materia] Gave ${type} materia to ${target.name}.` : "[ReZE Materia] Give failed.");
}

function cmdServerSpawn(args) {
  const type = String((args && args[0]) || "").toLowerCase();
  if (!presetOf(type)) {
    reze.server.print(`[ReZE Materia] Usage: reze_materia_spawn <${MATERIA_TYPES.join("|")}> [x y z]`);
    return;
  }
  let origin = null;
  if (args && args.length >= 4) {
    const x = Number(args[1]);
    const y = Number(args[2]);
    const z = Number(args[3]);
    if ([x, y, z].every((n) => Number.isFinite(n))) origin = { x, y, z };
  }
  if (!origin) {
    const anyAlive = reze.players.alive()[0];
    origin = anyAlive
      ? { x: anyAlive.origin.x, y: anyAlive.origin.y, z: anyAlive.origin.z + 16 }
      : { x: 0, y: 0, z: 64 };
  }
  const inst = spawnMateriaAt(type, origin);
  reze.server.print(
    inst
      ? `[ReZE Materia] Spawned ${type} materia @ (${Math.round(origin.x)}, ${Math.round(origin.y)}, ${Math.round(origin.z)})`
      : "[ReZE Materia] Spawn failed."
  );
}

function cmdServerClear() {
  clearRoundMateria();
  reze.server.print("[ReZE Materia] All materia instances, radar slots and effects cleared.");
}

export function registerMateriaCommandsAndEvents() {
  core.on("player_killed_post", onPlayerKilledPost);
  core.on("infect_post", onInfectPost);

  reze.on("player_disconnect", onPlayerDisconnect);
  reze.on("entity_use", onEntityUse);
  reze.on("can_have_player_item", onCanHavePlayerItem);
  reze.on("weapon_deploy", onWeaponDeploy);
  reze.on("entity_touch", onEntityTouch);

  reze.on("tick_10hz", onTick10Hz);
  reze.on("tick_1hz", onTick1Hz);
  reze.on("client_command", onClientCommand);

  reze.registerCommand("reze_materia_give", (args) => cmdServerGive(args));
  reze.registerCommand("reze_materia_spawn", (args) => cmdServerSpawn(args));
  reze.registerCommand("reze_materia_clear", () => cmdServerClear());
  reze.registerCommand("reze_materia_status", () => printStatus(0));
}
