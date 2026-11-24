/**
 * ReZE Native v2 — Round Modes Addon (`addons/rounds.js`)
 *
 * 100% parity with `legacy/amxx/addons/reze_addon_rounds.sma`:
 * - Registers 4 Round Modes via `core.registerMode()`:
 *   1. `classic` (weight 100, default Classic Escape — first-zombie selection by core)
 *   2. `multi` (Multi-Infection — ceil ratio, min/max clamps, farthest-spread + fresh-candidate selection)
 *   3. `nemesis` (Nemesis Chase — 1 boss zombie, config-driven HP/mods, red glow, 9999 kill-on-hit)
 *   4. `lowgrav` (Low-Gravity Escape — global composable gravity/speed modifiers incl. on infect)
 * - Strictly respects `modes.special_enabled` (default `false` -> Classic-only unless enabled)
 * - Config keys match AMXX exactly: modes.multi.first_zombie_ratio/min_first/max_first,
 *   modes.nemesis.{base_hp,hp_per_human,speed_mul,gravity_mul,kb_mul},
 *   modes.lowgrav.{gravity_scale,speed_mul}
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as classes from "../modules/classes.js";
import * as director from "../modules/director.js";

const MOD_NEMESIS = "mode_nemesis";
const MOD_LOWGRAV = "mode_lowgrav";
const RENDER_FX_GLOWSHELL = 19;
const RENDER_NORMAL = 0;

let initialized = false;
let specialEnabled = false;
let nemesisId = 0;
const lastFirstRound = new Int32Array(33); // local fresh-candidate tracker (AMXX g_iLastFirstRound)

function getStat(name) {
  const map = classes.Stat || {};
  return map[name.toUpperCase()] ?? name;
}

function getOp(name) {
  const map = classes.ModOp || {};
  return map[name.toUpperCase()] ?? name;
}

// AMXX SelectFreshCandidates (reze_addon_rounds.sma): prefer players who were NOT first zombie last round
function pickFreshSubset(players, count) {
  if (players.length <= count) return players.slice();
  const round = core.getRoundNumber();
  const fresh = players.filter((p) => lastFirstRound[p.id] < round - 1 || lastFirstRound[p.id] === 0);
  const fallback = players.filter((p) => !fresh.includes(p));
  const chosen = [];
  const pool = fresh.length > 0 ? fresh : fallback;
  while (chosen.length < count && pool.length > 0) {
    const idx = Math.floor(Math.random() * pool.length);
    chosen.push(pool.splice(idx, 1)[0]);
  }
  // Fill from fallback if fresh pool exhausted
  const rest = fallback.filter((p) => !chosen.includes(p));
  while (chosen.length < count && rest.length > 0) {
    const idx = Math.floor(Math.random() * rest.length);
    chosen.push(rest.splice(idx, 1)[0]);
  }
  return chosen;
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

  // AMXX (reze_addon_rounds.sma:352-355): ceil ratio clamped to [min_first, max_first]
  const ratio = Number(cfg.get("modes.multi.first_zombie_ratio", 0.32));
  const minFirst = Math.max(2, Math.floor(Number(cfg.get("modes.multi.min_first", 2))));
  let maxFirst = Math.floor(Number(cfg.get("modes.multi.max_first", 10)));
  maxFirst = Math.max(minFirst, maxFirst);
  let want = Math.ceil(humans.length * ratio);
  want = Math.max(minFirst, Math.min(want, maxFirst));
  if (want >= humans.length) want = Math.max(1, humans.length - 1);

  // Fresh-candidate first pick, then farthest-spread among the rest (AMXX behavior)
  const freshPicks = pickFreshSubset(humans, Math.min(want, humans.length));
  const picks = pickFarthestSubset(freshPicks.length > 0 ? freshPicks : humans, want);

  for (const p of picks) {
    if (core.infect(p.id, 0, core.InfectReason.FIRST_ZOMBIE, true, false)) {
      lastFirstRound[p.id] = core.getRoundNumber();
    }
  }
  reze.hud.chat(0, `^4[ReZE]^1 ^3MULTI-INFECTION!^1 ${picks.length} zombies unleashed!`);
}

function clearNemesis(id) {
  // AMXX ClearNemesis (reze_addon_rounds.sma:447-466)
  if (id > 0) {
    director.clearBoss(id);
    classes.clearModifiers(id, MOD_NEMESIS);
    const p = reze.players.byId(id);
    if (p && p.connected) {
      p.setRendering(0, { r: 255, g: 255, b: 255 }, RENDER_NORMAL, 0);
    }
  }
  nemesisId = 0;
}

function startNemesisChase() {
  const humans = reze.players.alive().filter((p) => core.isHuman(p.id));
  if (humans.length <= 1) return;

  // AMXX StartNemesisMode: fresh-candidate single pick (reze_addon_rounds.sma:428)
  const picks = pickFreshSubset(humans, 1);
  const pick = picks[0] || humans[Math.floor(Math.random() * humans.length)];
  if (!core.infect(pick.id, 0, core.InfectReason.FIRST_ZOMBIE, true, false)) return;

  nemesisId = pick.id;
  lastFirstRound[pick.id] = core.getRoundNumber();
  core.setRole(pick.id, core.Role.BOSS);

  const bossClassKey = String(cfg.get("classes.default_boss", "zm_nemesis") || "zm_nemesis");
  classes.setPlayerClass(pick.id, bossClassKey, true);

  // AMXX config defaults (reze_addon_rounds.sma:110-114)
  const baseHp = Number(cfg.get("modes.nemesis.base_hp", 3500));
  const hpPerHuman = Number(cfg.get("modes.nemesis.hp_per_human", 650));
  const speedMul = Number(cfg.get("modes.nemesis.speed_mul", 1.22));
  const gravityMul = Number(cfg.get("modes.nemesis.gravity_mul", 0.82));
  const kbMul = Number(cfg.get("modes.nemesis.kb_mul", 0.55));

  const aliveHumans = Math.max(1, core.getCounts().aliveHumans);
  const totalHp = baseHp + aliveHumans * hpPerHuman;

  // MAX_HEALTH OVERRIDE modifier (priority 100) + speed/gravity/KB mods (AMXX :455-466)
  classes.addModifier(pick.id, getStat("max_health"), MOD_NEMESIS, getOp("override"), totalHp, 0, 100);
  classes.addModifier(pick.id, getStat("speed"), MOD_NEMESIS, getOp("mul"), speedMul, 0, 50);
  classes.addModifier(pick.id, getStat("gravity"), MOD_NEMESIS, getOp("mul"), gravityMul, 0, 50);
  classes.addModifier(pick.id, getStat("knockback_taken"), MOD_NEMESIS, getOp("mul"), kbMul, 0, 50);

  pick.maxHealth = totalHp;
  pick.health = totalHp;

  // Red boss aura glow (AMXX :470-474)
  pick.setRendering(RENDER_FX_GLOWSHELL, { r: 255, g: 25, b: 25 }, RENDER_NORMAL, 28);

  director.registerBoss(pick.id, `Nemesis (${pick.name})`, baseHp, hpPerHuman);
  reze.hud.chat(
    0,
    `^4[ReZE]^1 ^3NEMESIS CHASE!^1 ^3${pick.name}^1 is the ^4NEMESIS^1 (^4${Math.round(totalHp)} HP^1, instant kill-on-hit)!`
  );
}

function applyLowGravModifiers(id) {
  // AMXX modes.lowgrav.gravity_scale (native accepts gravity_mul alias too)
  const gravMul = Number(cfg.get("modes.lowgrav.gravity_scale", cfg.get("modes.lowgrav.gravity_mul", 0.55)));
  const spdMul = Number(cfg.get("modes.lowgrav.speed_mul", 1.08));
  classes.addModifier(id, getStat("gravity"), MOD_LOWGRAV, getOp("mul"), gravMul, 0, 15);
  classes.addModifier(id, getStat("speed"), MOD_LOWGRAV, getOp("mul"), spdMul, 0, 15);
}

function startLowGravityEscape() {
  for (const p of reze.players.alive()) {
    applyLowGravModifiers(p.id);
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

  // AMXX SyncSpecialModeWeights (reze_addon_rounds.sma:119-127)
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
    minPlayers: 3, // AMXX uses 3
    weight: specialEnabled ? 20 : 0,
    allowRespawn: false,
    allowShop: true,
  });

  core.registerMode({
    key: "lowgrav",
    name: "Low-Gravity Escape",
    minPlayers: 2,
    weight: specialEnabled ? 25 : 0, // AMXX uses 25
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
    clearNemesis(nemesisId);
    for (let id = 1; id <= 32; id++) {
      classes.clearModifiers(id, MOD_LOWGRAV);
    }
  });

  // Anti-repeat first-zombie history persists across rounds; reset only on map change
  reze.on("map_start", () => { lastFirstRound.fill(0); });

  // AMXX cleans mode modifiers on round_end too (reze_addon_rounds.sma:141-160)
  core.on("round_end", () => {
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
    // "classic" lets core's built-in Classic First-Zombie selection pick First Zombies cleanly
  });

  // Nemesis 9999 kill-on-hit is applied in damage_pre, before combat.js scales/tracks damage
  core.on("damage_pre", (ev) => {
    if (nemesisId <= 0) return;
    const mode = core.getCurrentMode();
    if (!mode || mode.key !== "nemesis") return;
    if (!ev || ev.attackerId !== nemesisId || ev.victimId === nemesisId) return;
    if (!core.isHuman(ev.victimId)) return;
    ev.damage = 9999.0;
    ev.rawOverride = true;
  });

  // Nemesis melee = 9999 lethal damage (AMXX HC_PlayerTakeDamage_Pre, reze_addon_rounds.sma:285-309)
  reze.on("player_take_damage", (ev) => {
    if (nemesisId <= 0) return;
    const mode = core.getCurrentMode();
    if (!mode || mode.key !== "nemesis") return;
    if (!ev.attacker || ev.attacker.id !== nemesisId) return;
    if (ev.victim.id === nemesisId) return;
    if (!core.isHuman(ev.victim.id)) return;
    // AMXX applies 9999 to ANY nemesis -> human damage (nemesis only has the claw anyway)
    if (ev.damage < 9999.0) ev.damage = 9999.0;
  });

  // Low-gravity modifiers also apply to newly infected zombies (AMXX reze_fw_infect_post:237-244)
  core.on("infect_post", (ev) => {
    const mode = core.getCurrentMode();
    if (mode && mode.key === "lowgrav") {
      applyLowGravModifiers(ev.victim ?? ev.victimId ?? 0);
    }
  });

  // Re-apply lowgrav on respawn too
  core.on("player_spawn_post", (ev) => {
    const cur = core.getCurrentMode();
    if (cur && cur.key === "lowgrav") {
      applyLowGravModifiers(ev.id);
    }
  });

  // Nemesis claw infect is superceded by the 9999 kill-on-hit (AMXX :276-284)
  core.on("infect_pre", (ev) => {
    if (nemesisId > 0 && ev.attacker === nemesisId && ev.reason === core.InfectReason.CLAW) {
      ev.cancel();
    }
  });

  core.on("player_killed_post", (ev) => {
    if (nemesisId > 0 && ev.victim === nemesisId) {
      clearNemesis(nemesisId);
    }
  });

  // Nemesis disconnect cleanup (AMXX :77-83)
  reze.on("player_disconnect", (ev) => {
    if (nemesisId > 0 && ev.playerId === nemesisId) {
      clearNemesis(nemesisId);
    }
    lastFirstRound[ev.playerId] = 0;
  });
}
