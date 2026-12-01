import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as director from "../../modules/director.js";
import * as shop from "../../modules/shop.js";
import * as economy from "../../modules/economy.js";
import * as materia from "../materia.js";
import { requestGrenade } from "./combat.js";
import { applySubGoalToCommand, getCachedNavPlan, hasSight } from "./objectives.js";
import {
  CSW_SMOKEGRENADE,
  state,
} from "./runtime.js";

export function planEquipment(p, meta, snap, now, cmd) {
  const zombie = core.isZombie(p.id);
  const enemies = zombie ? snap.enemyHumans : snap.enemyZombies;
  const nearby = enemies.filter((e) => !e.remembered && reze.vec.distance(p.origin, e.origin) < 500);
  if (state.botCfg.shopEnabled && now >= meta.nextBuyAt && core.getState() === core.State.ACTIVE) {
    meta.nextBuyAt = now + state.botCfg.buyDelay + 4 + Math.random() * 4;
    const candidates = [];
    if (zombie) {
      if (p.health < p.maxHealth * 0.5) candidates.push("hp_surge");
      if (nearby.length >= 2) candidates.push("madness", "infect_bomb");
      if (nearby.length && meta.zombieArch !== "tank" && p.getBpAmmo(CSW_SMOKEGRENADE) === 0) candidates.push("jump_bomb");
    } else {
      if (nearby.length >= 2 && !p.hasItem("weapon_flashbang")) candidates.push("frost_grenade");
      if (nearby.length >= 2) candidates.push("kb_boost");
      if (nearby.length && !p.hasItem("weapon_hegrenade")) candidates.push("napalm_grenade");
      if (cmd.hasMoveGoal && !nearby.length && reze.vec.distance(p.origin, cmd.moveGoal) > 200) candidates.push("adrenaline");
    }
    for (const key of candidates) {
      const item = shop.findItem(key);
      if (!item?.enabled || item.adminOnly || item.adminFlags > 0 || item.cost > economy.getCredits(p.id) ||
          (!state.botCfg.globalItems && item.limitGlobalRound > 0)) continue;
      if (item.limitPerRound > 0 && shop.getPlayerPurchases(p.id, key) >= item.limitPerRound) continue;
      if (shop.buyItem(p.id, key)) break;
    }
  }
  if (zombie && nearby.length && meta.tier !== "casual" && !meta.grenade) {
    if (p.hasItem("weapon_hegrenade") && reze.vec.distance(p.origin, nearby[0].origin) > 150) {
      requestGrenade(p, meta, "weapon_hegrenade", nearby[0].origin, now);
    } else if (meta.zombieArch !== "tank" && p.hasItem("weapon_smokegrenade") &&
               cmd.hasMoveGoal && !cmd.crouch && reze.vec.distance(p.origin, nearby[0].origin) > 260) {
      const feet = { x: p.origin.x, y: p.origin.y, z: p.origin.z - 34 };
      requestGrenade(p, meta, "weapon_smokegrenade", feet, now);
    }
  }
  if (!state.botCfg.materiaEnabled || zombie || now < meta.nextMateriaAt || meta.grenade) return;
  const held = materia.getPlayerMateria(p.id);
  if (held) {
    meta.nextMateriaAt = now + 1;
    const allies = snap.aliveHumans.filter((h) => reze.vec.distance(p.origin, h.origin) < held.radius);
    let useful = false;
    if (held.materiaType === "heal") useful = allies.some((h) => h.health < h.maxHealth * 0.7);
    else if (held.materiaType === "ammo") useful = allies.some((h) =>
      h.activeWeaponId > 0 && h.activeWeaponId !== 29 && h.activeWeaponId !== 1 && h.getBpAmmo(h.activeWeaponId) < 15);
    else if (held.materiaType === "wall") {
      const yaw = p.viewAngles.y * Math.PI / 180;
      useful = nearby.length >= 2 && allies.every((h) => h.id === p.id ||
        (h.origin.x - p.origin.x) * Math.cos(yaw) + (h.origin.y - p.origin.y) * Math.sin(yaw) < -80);
    } else useful = nearby.filter((e) => reze.vec.distance(p.origin, e.origin) < held.radius * 0.8).length >= 2;
    if (useful) materia.castPlayerMateria(p.id);
    return;
  }
  if (nearby.length || cmd.mode === "ride_entity" || snap.defend?.active) return;
  for (const inst of materia.getActiveMateriaInstances()) {
    if (inst.state !== "world" || (inst.team !== "human" && inst.team !== "any") ||
        reze.vec.distance(p.origin, inst.origin) > 400) continue;
    if (snap.aliveHumans.some((h) => !h.bot && reze.vec.distance(h.origin, inst.origin) < state.botCfg.materiaYieldRadius)) continue;
    if (!hasSight(p, inst.origin, inst.boxEntId || 0)) continue;
    const path = getCachedNavPlan(meta, p.origin, inst.origin,
      { stage: director.getStage(), isZombie: false }, now, null);
    if (path?.valid && !path.partial) {
      applySubGoalToCommand(cmd, p, meta, path, inst.origin, false);
      meta.activeSubGoal = "collect_materia";
      break;
    }
  }
}
