/**
 * ReZE Native v2 — Round Modes Addon (`addons/rounds.js`)
 *
 * 100% parity with `src/addons/reze_addon_rounds.sma`:
 * - Registers 4 Round Modes via `core.registerMode()`:
 *   1. `classic` (weight 100, default Classic Escape)
 *   2. `multi` (Multi-Infection — higher zombie ratio, farthest-spread selection)
 *   3. `nemesis` (Nemesis Chase — 1 high-HP Boss Zombie with modifiers + kill-on-hit)
 *   4. `lowgrav` (Low-Gravity Escape — global composable 0.55x gravity + 1.10x speed)
 * - Strictly respects `modes.special_enabled` (default `false` -> Classic-only unless enabled)
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as classes from "../modules/classes.js";
import * as director from "../modules/director.js";

const MOD_NEMESIS = "mode_nemesis";
const MOD_LOWGRAV = "mode_lowgrav";

let initialized = false;
let specialEnabled = false;
let nemesisId = 0;

function getStat(name) {
  const map = classes.Stat || {};
  return map[name.toUpperCase()] ?? name;
}

function getOp(name) {
  const map = classes.ModOp || {};
  return map[name.toUpperCase()] ?? name;
}

function pickFarthestSubset(players, count) {
  if (players.length <= count) return players.slice();
  const chosen = [];
  const pool = players.slice();

  // First pick random
  const firstIdx = Math.floor(Math.random() * pool.length);
  chosen.push(pool.splice(firstIdx, 1)[0]);

  while (chosen.length < count && pool.length > 0) {
    let bestIdx = 0;
    let bestMinDist = -1;
    for (let i = 0; i < pool.length; i++) {
      let minDist = Infinity;
      for (const c of chosen) {
        const d = reze.vec.distance(pool[i].origin, c.origin);
        if (d < minDist) minDist = d;
      }
      if (minDist > bestMinDist) {
        bestMinDist = minDist;
        bestIdx = i;
      }
    }
    chosen.push(pool.splice(bestIdx, 1)[0]);
  }
  return chosen;
}

function startMultiInfection() {
  const humans = reze.players.alive().filter((p) => core.isHuman(p.id));
  if (humans.length <= 1) return;

  const ratio = Number(cfg.get("modes.multi.ratio", 0.33));
  const count = Math.max(2, Math.min(humans.length - 1, Math.round(humans.length * ratio)));
  const picks = pickFarthestSubset(humans, count);

  for (const p of picks) {
    core.infect(p.id, 0, core.InfectReason.FIRST_ZOMBIE, true, false);
  }
  reze.hud.chat(0, `^4[ReZE]^1 ^3MULTI-INFECTION!^1 ${picks.length} zombies unleashed!`);
}

function startNemesisChase() {
  const humans = reze.players.alive().filter((p) => core.isHuman(p.id));
  if (humans.length <= 1) return;

  const pick = humans[Math.floor(Math.random() * humans.length)];
  if (!core.infect(pick.id, 0, core.InfectReason.FIRST_ZOMBIE, true, false)) return;

  nemesisId = pick.id;
  core.setRole(pick.id, core.Role.BOSS);

  const baseHp = Number(cfg.get("modes.nemesis.base_hp", 18000));
  const hpPerHuman = Number(cfg.get("modes.nemesis.hp_per_human", 2500));
  const totalHp = baseHp + Math.max(1, humans.length - 1) * hpPerHuman;

  pick.maxHealth = totalHp;
  pick.health = totalHp;

  classes.addModifier(pick.id, getStat("speed"), MOD_NEMESIS, getOp("mul"), 1.18, 0, 50);
  classes.addModifier(pick.id, getStat("knockback_taken"), MOD_NEMESIS, getOp("mul"), 0.55, 0, 50);
  classes.addModifier(pick.id, getStat("gravity"), MOD_NEMESIS, getOp("mul"), 0.78, 0, 50);

  director.setBoss(`NEMESIS (${pick.name})`, pick.id, totalHp, totalHp, 0);
  reze.hud.chat(0, `^4[ReZE]^1 ^3NEMESIS CHASE!^1 ^3${pick.name}^1 is the Nemesis (^4${Math.round(totalHp)} HP^1)!`);
}

function startLowGravityEscape() {
  const gravMul = Number(cfg.get("modes.lowgrav.gravity_mul", 0.55));
  const spdMul = Number(cfg.get("modes.lowgrav.speed_mul", 1.1));

  for (const p of reze.players.alive()) {
    classes.addModifier(p.id, getStat("gravity"), MOD_LOWGRAV, getOp("mul"), gravMul, 0, 15);
    classes.addModifier(p.id, getStat("speed"), MOD_LOWGRAV, getOp("mul"), spdMul, 0, 15);
  }
  reze.hud.chat(0, "^4[ReZE]^1 ^4LOW-GRAVITY ESCAPE!^1 Watch your jumps!");
}

function registerAllModes() {
  specialEnabled = Boolean(cfg.get("modes.special_enabled", false));

  core.registerMode({
    key: "classic",
    name: "Classic Escape",
    minPlayers: 2,
    weight: 100,
    allowRespawn: true,
    allowShop: true,
  });

  core.registerMode({
    key: "multi",
    name: "Multi-Infection",
    minPlayers: 4,
    weight: specialEnabled ? 35 : 0,
    allowRespawn: true,
    allowShop: true,
  });

  core.registerMode({
    key: "nemesis",
    name: "Nemesis Chase",
    minPlayers: 4,
    weight: specialEnabled ? 20 : 0,
    allowRespawn: false,
    allowShop: true,
  });

  core.registerMode({
    key: "lowgrav",
    name: "Low-Gravity Escape",
    minPlayers: 2,
    weight: specialEnabled ? 20 : 0,
    allowRespawn: true,
    allowShop: true,
  });
}

export function initRounds() {
  if (initialized) return;
  initialized = true;

  registerAllModes();
  cfg.onReload(registerAllModes);

  core.on("round_start", () => {
    nemesisId = 0;
    for (let id = 1; id <= 32; id++) {
      classes.clearModifiers(id, MOD_NEMESIS);
      classes.clearModifiers(id, MOD_LOWGRAV);
    }
  });

  core.on("mode_start", (ev) => {
    const key = ev.mode?.key;
    if (key === "multi") {
      startMultiInfection();
    } else if (key === "nemesis") {
      startNemesisChase();
    } else if (key === "lowgrav") {
      startLowGravityEscape();
    }
    // "classic" and "lowgrav" let core's built-in Classic First-Zombie selection pick First Zombies cleanly
  });

  // In Low-Gravity Escape, apply modifiers to any respawning players too
  core.on("player_spawn_post", (ev) => {
    const cur = core.getCurrentMode();
    if (cur && cur.key === "lowgrav") {
      const gravMul = Number(cfg.get("modes.lowgrav.gravity_mul", 0.55));
      const spdMul = Number(cfg.get("modes.lowgrav.speed_mul", 1.1));
      classes.addModifier(ev.id, getStat("gravity"), MOD_LOWGRAV, getOp("mul"), gravMul, 0, 15);
      classes.addModifier(ev.id, getStat("speed"), MOD_LOWGRAV, getOp("mul"), spdMul, 0, 15);
    }
  });

  // Nemesis kills humans instead of infecting them
  core.on("infect_pre", (ev) => {
    if (nemesisId > 0 && ev.attacker === nemesisId && ev.reason === core.InfectReason.CLAW) {
      ev.cancel();
    }
  });

  core.on("player_killed_post", (ev) => {
    if (nemesisId > 0 && ev.victim === nemesisId) {
      director.clearBoss(nemesisId);
      nemesisId = 0;
    }
  });
}
