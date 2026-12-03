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

function addPurchaseCandidate(candidates, key, utility) {
  if (Number.isFinite(utility) && utility > 0) candidates.push({ key, utility });
}

function wantsBreach(meta, cmd) {
  return cmd.mode === "hold" ||
    meta.activeSubGoal === "await_route" ||
    String(meta.activeSubGoal || "").includes("break:");
}

export function planEquipment(p, meta, snap, now, cmd) {
  const zombie = core.isZombie(p.id);
  const enemies = zombie ? snap.enemyHumans : snap.enemyZombies;
  const nearby = enemies.filter((e) => !e.remembered && reze.vec.distance(p.origin, e.origin) < 500);
  if (state.botCfg.shopEnabled && now >= meta.nextBuyAt && core.getState() === core.State.ACTIVE) {
    meta.nextBuyAt = now + state.botCfg.buyDelay + 4 + Math.random() * 4;
    const candidates = [];
    if (zombie) {
      if (p.health < p.maxHealth * 0.6) {
        addPurchaseCandidate(candidates, "hp_surge", 180 * (1 - p.health / p.maxHealth));
      }
      if (nearby.length >= 2) {
        addPurchaseCandidate(candidates, "madness", 85 + nearby.length * 12);
        addPurchaseCandidate(candidates, "infect_bomb", 55 + nearby.length * 10);
      }
      if (nearby.length && meta.zombieArch !== "tank" &&
          p.getBpAmmo(CSW_SMOKEGRENADE) === 0) {
        addPurchaseCandidate(candidates, "jump_bomb", 72 + (wantsBreach(meta, cmd) ? 30 : 0));
      }
    } else {
      const armor = Number.isFinite(p.armor) ? p.armor : 0;
      if (armor < 75) addPurchaseCandidate(candidates, "anti_armor", 150 - armor);
      if (nearby.length >= 2 && !p.hasItem("weapon_flashbang")) {
        addPurchaseCandidate(candidates, "frost_grenade", 95 + nearby.length * 10);
      }
      if (nearby.length || snap.activeBossList.length) {
        addPurchaseCandidate(candidates, "kb_boost",
          (snap.activeBossList.length ? 120 : 55) + nearby.length * 12);
      }
      if (nearby.length && !p.hasItem("weapon_hegrenade")) {
        addPurchaseCandidate(candidates, "napalm_grenade", 75 + nearby.length * 8);
      }
      if (!p.hasItem("weapon_hegrenade") && !p.hasItem("weapon_flashbang")) {
        addPurchaseCandidate(candidates, "nade_pack", 60 + nearby.length * 12);
      }
      if (cmd.hasMoveGoal && !nearby.length &&
          reze.vec.distance(p.origin, cmd.moveGoal) > 200) {
        addPurchaseCandidate(candidates, "adrenaline", 55);
      }
    }
    candidates.sort((a, b) => b.utility - a.utility);
    for (const candidate of candidates) {
      const item = shop.findItem(candidate.key);
      if (!item?.enabled || item.adminOnly || item.adminFlags > 0 || item.cost > economy.getCredits(p.id) ||
          (!state.botCfg.globalItems && item.limitGlobalRound > 0)) continue;
      if (item.limitPerRound > 0 &&
          shop.getPlayerPurchases(p.id, candidate.key) >= item.limitPerRound) continue;
      if (shop.buyItem(p.id, candidate.key)) break;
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
    const withinRadius = nearby.filter((e) => reze.vec.distance(p.origin, e.origin) <= held.radius);
    let useful = false;
    if (held.materiaType === "heal") {
      useful = allies.some((h) => h.health <= h.maxHealth * 0.65);
    } else if (held.materiaType === "ammo") {
      useful = allies.some((h) =>
        h.activeWeaponId > 0 && h.activeWeaponId !== 29 && h.activeWeaponId !== 1 &&
        h.getBpAmmo(h.activeWeaponId) < 15);
    } else if (held.materiaType === "wall" || held.materiaType === "wind") {
      const yaw = p.viewAngles.y * Math.PI / 180;
      const forward = { x: Math.cos(yaw), y: Math.sin(yaw), z: 0 };
      const enemiesAhead = withinRadius.some((e) =>
        reze.vec.dot(reze.vec.sub(e.origin, p.origin), forward) > 0);
      const alliesBehind = allies.every((h) => h.id === p.id ||
        reze.vec.dot(reze.vec.sub(h.origin, p.origin), forward) <= 0);
      useful = enemiesAhead && alliesBehind;
    } else {
      useful = withinRadius.length > 0;
    }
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
      {
        stage: director.getStage(),
        isZombie: false,
        targetKey: `materia:${inst.id || inst.entId || ""}`,
      }, now, null);
    if (path?.valid && !path.partial) {
      applySubGoalToCommand(cmd, p, meta, path, inst.origin, false);
      meta.activeSubGoal = "collect_materia";
      break;
    }
  }
}
