/**
 * ReZE Native — Synthetic Gameplay Stress Driver (`reze_stress_storm`, `reze_stress_status`)
 *
 * Drives a realistic synthetic gameplay storm for hot-path profiling with
 * `reze_perf`: full HUD/DHUD rendering for every connected bot (simulated
 * humans), continuous zombie-vs-human combat, a director defend countdown,
 * rotating RPG web snapshots, and optionally a live boss + laser gauntlet +
 * materia casts.
 *
 * ZERO runtime overhead when not invoked: `initStressDriver()` only registers
 * the two server console commands and a `before_reload` cleanup hook — no
 * timers, listeners on ticks, or state writes happen until `reze_stress_storm`
 * is used.
 *
 * Commands:
 *   reze_stress_storm human_hud on|off   toggle reze.stress.simulateHumanBots
 *   reze_stress_storm combat             500ms driver: respawns, infections,
 *                                        defend bar, RPG snapshots, bot HUDs
 *   reze_stress_storm mayhem             combat + boss + gauntlet + materia
 *   reze_stress_storm stop               clear timers, despawn boss/gauntlet/
 *                                        materia, disable simulated bots
 *   reze_stress_status                   print current storm state
 *
 * Every subsystem call is guarded so the driver can never crash the VM or
 * raise an unhandled [ReZE-JS ERROR].
 *
 * Combat/mayhem world mutations (infections, respawns, teleports, damage,
 * boss/gauntlet/materia spawns) are gated on `core.getState() === State.ACTIVE`
 * so nothing fires during WARMUP/COUNTDOWN/ROUND_END — infecting the last
 * human mid-warmup would trigger Round_End + a Game_Commencing reset in the
 * middle of the storm. Zombie infections never drop the alive human pool
 * below MIN_ALIVE_HUMANS_FLOOR for the same reason.
 */
import * as reze from "reze";
import * as core from "../core/engine.js";
import * as director from "../modules/director.js";
import * as bosses from "../addons/bosses.js";
import * as lasers from "../addons/lasers.js";
import * as materia from "../addons/materia.js";
import * as rpg from "../addons/rpg.js";

const SIM_STATE_KEY = "reze.stress.simulateHumanBots";
const STORM_INTERVAL_MS = 500;
const MIN_ZOMBIES = 3;
const MIN_ALIVE_CTS_FOR_INFECTION = 6;
// Never let infections drop the alive CT pool to/below this floor: wiping
// every human triggers Round_End + CS Game_Commencing mid-storm.
const MIN_ALIVE_HUMANS_FLOOR = 8;
const MAX_INFECTIONS_PER_PASS = 4;
const ALIVE_RATIO = 0.6;
const CAST_PERIOD_S = 1.5;
const BOSS_HIT_PERIOD_S = 2.5;

// First five materia types (fire, frost, wind, heal, gravity, ...)
const MATERIA_ROTATION = (() => {
  const types = Array.isArray(materia.MATERIA_TYPES)
    ? materia.MATERIA_TYPES
    : materia.MATERIA_PRESETS
      ? Object.keys(materia.MATERIA_PRESETS)
      : ["fire", "frost", "wind", "heal", "gravity"];
  return types.slice(0, 5);
})();

let initialized = false;
let stormTimerId = 0; // reze.setInterval handle (0 = no active driver)
let stormMode = "off"; // "off" | "combat" | "mayhem"
let stormTick = 0;
let snapCursor = 0;
let lastCastAt = -1000;
let lastBossHitAt = -1000;
let announcedActiveForKey = ""; // "<stormMode>:<roundNum>" already announced

function warn(err) {
  try {
    reze.server.print("[ReZE-STRESS] warn: " + err);
  } catch (_err) {
    // never let the warn path itself throw
  }
}

function simHumanBots() {
  try {
    return reze.state.get(SIM_STATE_KEY) === true;
  } catch (err) {
    warn(err);
    return false;
  }
}

function setSimHumanBots(on) {
  try {
    reze.state.set(SIM_STATE_KEY, on === true);
  } catch (err) {
    warn(err);
  }
}

function connectedPlayers() {
  try {
    return reze.players.all().filter((p) => p && p.connected && !p.hltv);
  } catch (err) {
    warn(err);
    return [];
  }
}

function alivePlayers() {
  try {
    return reze.players.alive();
  } catch (err) {
    warn(err);
    return [];
  }
}

function aliveZombieCount() {
  try {
    return alivePlayers().filter((p) => core.isZombie(p.id)).length;
  } catch (err) {
    warn(err);
    return 0;
  }
}

function aliveCtCount() {
  try {
    return alivePlayers().filter((p) => p.team === reze.CsTeam.CT).length;
  } catch (err) {
    warn(err);
    return 0;
  }
}

// True only while the round is genuinely live — world mutations must never
// run during WARMUP/COUNTDOWN/ROUND_END.
function isRoundActive() {
  try {
    return core.getState() === core.State.ACTIVE;
  } catch (err) {
    warn(err);
    return false;
  }
}

// Eye position of a player: origin + viewOfs.
function eyeOf(p) {
  const vo = p.viewOfs || { x: 0, y: 0, z: 0 };
  return {
    x: p.origin.x + vo.x,
    y: p.origin.y + vo.y,
    z: p.origin.z + vo.z,
  };
}

// CS-style view angles (x=pitch, y=yaw, z=roll) that aim `from` at `to`.
function aimAnglesAt(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const hyp = Math.sqrt(dx * dx + dy * dy);
  return {
    x: (Math.atan2(-dz, hyp) * 180) / Math.PI,
    y: (Math.atan2(dy, dx) * 180) / Math.PI,
    z: 0,
  };
}

// Infect up to `max` alive CT bots so zombies keep fighting humans, but never
// below MIN_ALIVE_HUMANS_FLOOR alive CTs (see constant above).
function infectUpTo(max) {
  try {
    const targets = alivePlayers().filter(
      (p) => p.bot && p.team === reze.CsTeam.CT && core.isHuman(p.id)
    );
    let done = 0;
    for (const p of targets) {
      if (done >= max) break;
      if (aliveCtCount() <= MIN_ALIVE_HUMANS_FLOOR) break;
      try {
        if (core.infect(p.id, 0, core.InfectReason.API, false, true)) done++;
      } catch (err) {
        warn(err);
      }
    }
    return done;
  } catch (err) {
    warn(err);
    return 0;
  }
}

// Synthetic combat exchange: pair up to 2 alive (human, zombie) couples within
// 350u with clear LOS and land real engine radiusDamage hits on each side
// (human rifle -> zombie, zombie claw -> human while h.health > 40). This
// exercises player_take_damage + knockback impulse + HUD health updates
// realistically, alongside the YaPB bots' own gunfire.
function simulateCombatExchange() {
  try {
    if (!isRoundActive()) return;
    const alive = alivePlayers();
    const humans = alive.filter((p) => core.isHuman(p.id) && p.team === reze.CsTeam.CT);
    const zombies = alive.filter((p) => core.isZombie(p.id));
    let pairs = 0;
    for (const h of humans) {
      if (pairs >= 2) break;
      const hEye = eyeOf(h);
      for (const z of zombies) {
        if (pairs >= 2) break;
        const dx = z.origin.x - h.origin.x;
        const dy = z.origin.y - h.origin.y;
        const dz = z.origin.z - h.origin.z;
        if (dx * dx + dy * dy + dz * dz > 350 * 350) continue;
        const zEye = eyeOf(z);
        const tr = reze.entities.traceLine(hEye, zEye, h.id, true);
        if (!tr || tr.fraction !== 1.0) continue;
        try {
          reze.server.radiusDamage(z.origin, 0, h.id, 18, 48, 0);
        } catch (err) {
          warn(err);
        }
        if (h.health > 40) {
          try {
            reze.server.radiusDamage(h.origin, 0, z.id, 12, 48, 0);
          } catch (err) {
            warn(err);
          }
        }
        pairs++;
        break;
      }
    }
  } catch (err) {
    warn(err);
  }
}

// Combat stress: keep at least MIN_ZOMBIES zombies alive while enough CTs
// remain above the humans floor, arm CTs with primary rifles, relocate EVERY
// alive zombie bot onto a vacant hull spot with clear LOS in a ~140-180u ring
// around an alive CT (8 compass directions), and run synthetic damage.
function ensureFighting() {
  try {
    if (aliveZombieCount() < MIN_ZOMBIES && aliveCtCount() > MIN_ALIVE_HUMANS_FLOOR) {
      infectUpTo(MAX_INFECTIONS_PER_PASS);
    }
    const alive = alivePlayers();
    const humans = alive.filter((p) => core.isHuman(p.id) && p.team === reze.CsTeam.CT);
    const zombies = alive.filter((p) => core.isZombie(p.id));
    for (const h of humans) {
      if (h.bot && typeof h.hasItem === "function" && !h.hasItem("weapon_m4a1")) {
        h.giveItem("weapon_m4a1");
        h.setBpAmmo(22, 90);
      }
    }
    if (humans.length > 0 && zombies.length > 0) {
      const compass = [];
      for (let k = 0; k < 8; k++) {
        const ang = (k * Math.PI) / 4;
        compass.push({ x: Math.cos(ang), y: Math.sin(ang) });
      }
      for (let zi = 0; zi < zombies.length; zi++) {
        const z = zombies[zi];
        if (!z.bot) continue;
        const anchor = humans[(zi + stormTick) % humans.length];
        const anchorEye = eyeOf(anchor);
        for (let k = 0; k < compass.length; k++) {
          const radius = 140 + ((k * 37) % 41); // ~140u..180u ring
          const cand = {
            x: anchor.origin.x + compass[k].x * radius,
            y: anchor.origin.y + compass[k].y * radius,
            z: anchor.origin.z + 16,
          };
          if (!reze.entities.isHullVacant(cand, false, z.id)) continue;
          const candEye = { x: cand.x, y: cand.y, z: cand.z + 32 };
          const tr = reze.entities.traceLine(anchorEye, candEye, z.id, true);
          if (!tr || tr.fraction !== 1.0) continue;
          z.origin = cand;
          z.viewAngles = aimAnglesAt(candEye, anchorEye);
          break;
        }
      }
    }
    simulateCombatExchange();
  } catch (err) {
    warn(err);
  }
}

// Respawn dead connected bots on CT/T when the alive pool drops too low,
// and re-seed zombies when the server is populated enough to fight.
function ensurePopulation() {
  try {
    const connected = connectedPlayers();
    if (connected.length === 0) return;
    const alive = connected.filter((p) => p.alive);
    if (alive.length < Math.floor(connected.length * ALIVE_RATIO)) {
      for (const p of connected) {
        if (p.alive || !p.bot) continue;
        if (p.team === reze.CsTeam.CT || p.team === reze.CsTeam.Terrorist) {
          try {
            core.respawn(p.id, p.team === reze.CsTeam.Terrorist);
          } catch (err) {
            warn(err);
          }
        }
      }
    }
    if (
      connected.length >= MIN_ALIVE_CTS_FOR_INFECTION &&
      aliveCtCount() > MIN_ALIVE_HUMANS_FLOOR &&
      aliveZombieCount() < MIN_ZOMBIES
    ) {
      infectUpTo(MIN_ZOMBIES);
    }
  } catch (err) {
    warn(err);
  }
}

// Keep a director defend countdown running so stagehud defend bars render.
function ensureDefend() {
  try {
    const def = director.getDefendState();
    if (!def || !def.active) {
      director.startDefend("STRESS HOLD", 15, 0);
    }
  } catch (err) {
    warn(err);
  }
}

// Build RPG web snapshots for up to 2 rotating connected players per pass.
function rotateRpgSnapshots() {
  try {
    const connected = connectedPlayers();
    if (connected.length === 0) return;
    const count = Math.min(2, connected.length);
    for (let i = 0; i < count; i++) {
      const p = connected[(snapCursor + i) % connected.length];
      if (!p) continue;
      const tok = reze.perf.begin("stress.rpg_snapshot");
      try {
        rpg.buildWebSnapshot(p.id);
      } catch (err) {
        warn(err);
      } finally {
        reze.perf.end(tok);
      }
    }
    snapCursor = (snapCursor + 1) % Math.max(1, connected.length);
  } catch (err) {
    warn(err);
  }
}

// Mayhem: spawn a live gargantua at a connected alive CT player.
function ensureBoss() {
  try {
    if (bosses.isAnyBossActive()) return null;
    const cts = alivePlayers().filter((p) => p.team === reze.CsTeam.CT && !p.hltv);
    const any = alivePlayers();
    const p = cts[0] || any[0];
    if (!p) return null;
    return bosses.spawnBossAtPlayer(p.id, { preset: "gargantua", baseHp: 250000, hpPerHuman: 0 });
  } catch (err) {
    warn(err);
    return null;
  }
}

// Mayhem: start a Laser Gauntlet at a connected alive CT player.
// startGauntletAtPlayer sets manual:true, so durationSec is clamped [3,35]s.
function ensureGauntlet() {
  try {
    if (lasers.isGauntletActive()) return;
    const cts = alivePlayers().filter((p) => p.team === reze.CsTeam.CT && !p.hltv);
    const any = alivePlayers();
    const p = cts[0] || any[0];
    if (!p) return;
    lasers.startGauntletAtPlayer(p.id, { waveCount: 8, durationSec: 25, intensity: "normal" });
  } catch (err) {
    warn(err);
  }
}

// Mayhem: give up to 5 alive humans different materia.
function ensureMateria(force = false) {
  try {
    const humans = alivePlayers().filter((p) => core.isHuman(p.id) && !p.hltv);
    const picks = humans.slice(0, 5);
    for (let i = 0; i < picks.length; i++) {
      const type = MATERIA_ROTATION[i % MATERIA_ROTATION.length];
      try {
        materia.giveMateriaToPlayer(picks[i].id, type, { force });
      } catch (err) {
        warn(err);
      }
    }
  } catch (err) {
    warn(err);
  }
}

// Mayhem tick actions: periodic materia casts + synthetic boss damage/ability.
function mayhemTickActions(now) {
  if (now - lastCastAt >= CAST_PERIOD_S) {
    lastCastAt = now;
    try {
      const holders = alivePlayers().filter((p) => {
        try {
          return Boolean(materia.getPlayerMateria(p.id));
        } catch (err) {
          warn(err);
          return false;
        }
      });
      if (holders.length > 0) {
        const p = holders[stormTick % holders.length];
        try {
          materia.castPlayerMateria(p.id);
        } catch (err) {
          warn(err);
        }
      }
    } catch (err) {
      warn(err);
    }
  }

  if (now - lastBossHitAt >= BOSS_HIT_PERIOD_S) {
    lastBossHitAt = now;
    try {
      const list = bosses.getActiveBosses();
      if (list.length > 0) {
        const boss = list[0];
        let attackerId = 0;
        try {
          const humans = alivePlayers().filter((p) => core.isHuman(p.id));
          if (humans.length > 0) attackerId = humans[0].id;
        } catch (err) {
          warn(err);
        }
        try {
          bosses.damageBoss(boss.entId, attackerId, 250);
        } catch (err) {
          warn(err);
        }
        try {
          bosses.triggerBossAbility(boss.entId, "slam");
        } catch (err) {
          warn(err);
        }
      }
    } catch (err) {
      warn(err);
    }
  }
}

function stormIntervalTick() {
  stormTick++;
  let now = 0;
  try {
    now = reze.server.gameTime;
  } catch (err) {
    warn(err);
  }
  // State-agnostic upkeep: the defend HUD bar and RPG web snapshots render in
  // any state, so keep them running even during WARMUP/COUNTDOWN.
  ensureDefend();
  rotateRpgSnapshots();
  if (!isRoundActive()) return;
  // Announce once per (mode, round) that the combat mayhem is truly live.
  let roundNum = 0;
  try {
    roundNum = core.getRoundNumber();
  } catch (err) {
    warn(err);
  }
  const activeKey = `${stormMode}:${roundNum}`;
  if (announcedActiveForKey !== activeKey) {
    announcedActiveForKey = activeKey;
    reze.server.print(`[ReZE-STRESS] state=ACTIVE mode=${stormMode} round=${roundNum}`);
  }
  // World mutations ONLY while the round is ACTIVE — never during
  // WARMUP/COUNTDOWN/ROUND_END (see header note).
  ensurePopulation();
  ensureFighting();
  if (stormMode === "mayhem") {
    // Re-spawn the boss / restart the gauntlet if they ended during the storm
    ensureBoss();
    ensureGauntlet();
    mayhemTickActions(now);
  }
}

function stopStormTimers() {
  if (stormTimerId) {
    try {
      reze.clearTimer(stormTimerId);
    } catch (err) {
      warn(err);
    }
    stormTimerId = 0;
  }
}

function startStorm(mode) {
  stopStormTimers();
  stormMode = mode;
  stormTick = 0;
  snapCursor = 0;
  lastCastAt = -1000;
  lastBossHitAt = -1000;
  // Combat and above simulate human bots (can be turned off afterwards via
  // `reze_stress_storm human_hud off`).
  setSimHumanBots(true);
  // Run the initial spawns/setup right away only if the round is already
  // ACTIVE; during WARMUP/COUNTDOWN defer boss/gauntlet/materia/fighting to
  // stormIntervalTick(), which picks them up once State.ACTIVE is first seen
  // (nothing is wasted or triggers a mid-freeze Round_End).
  if (isRoundActive()) {
    if (mode === "mayhem") {
      ensureBoss();
      ensureGauntlet();
      ensureMateria(true);
    }
    ensureFighting();
  }
  try {
    stormTimerId = reze.setInterval(() => {
      try {
        stormIntervalTick();
      } catch (err) {
        warn(err);
      }
    }, STORM_INTERVAL_MS);
  } catch (err) {
    warn(err);
    stormTimerId = 0;
  }
  reze.server.print(
    `[ReZE-STRESS] Storm '${mode}' started (${STORM_INTERVAL_MS}ms driver, simulateHumanBots=ON).`
  );
}

function stopStorm() {
  stopStormTimers();
  stormMode = "off";
  announcedActiveForKey = "";
  setSimHumanBots(false);
  try {
    lasers.stopGauntlet(false);
  } catch (err) {
    warn(err);
  }
  try {
    bosses.despawnAllBosses();
  } catch (err) {
    warn(err);
  }
  try {
    materia.clearRoundMateria();
  } catch (err) {
    warn(err);
  }
  reze.server.print("[ReZE-STRESS] Stopped cleanly.");
}

function printStatus() {
  let counts = {};
  try {
    counts = core.getCounts();
  } catch (err) {
    warn(err);
  }
  let bossActive = false;
  let gauntletActive = false;
  let bossCount = 0;
  try {
    bossActive = bosses.isAnyBossActive();
    bossCount = bosses.getActiveBosses().length;
  } catch (err) {
    warn(err);
  }
  try {
    gauntletActive = lasers.isGauntletActive();
  } catch (err) {
    warn(err);
  }
  reze.server.print("===== ReZE Stress Driver Status =====");
  reze.server.print(
    `mode=${stormMode} | timer=${stormTimerId ? "active" : "none"} | simulateHumanBots=${simHumanBots()}`
  );
  reze.server.print(
    `alive: humans=${counts.aliveHumans ?? "?"} zombies=${counts.aliveZombies ?? "?"} | boss=${bossActive ? `active x${bossCount}` : "none"} | gauntlet=${gauntletActive ? "active" : "none"}`
  );
  reze.server.print("=====================================");
}

function handleStormCommand(args) {
  const action = String((args && args[0]) || "").trim().toLowerCase();
  const arg2 = String((args && args[1]) || "").trim().toLowerCase();
  switch (action) {
    case "human_hud":
      if (arg2 === "on") {
        setSimHumanBots(true);
        reze.server.print("[ReZE-STRESS] simulateHumanBots=ON — connected bots are treated as HUD recipients.");
      } else if (arg2 === "off") {
        setSimHumanBots(false);
        reze.server.print("[ReZE-STRESS] simulateHumanBots=OFF — bots are excluded from HUD/radar paths again.");
      } else {
        reze.server.print("[ReZE-STRESS] usage: reze_stress_storm human_hud on|off");
      }
      return;
    case "combat":
    case "mayhem":
      startStorm(action);
      return;
    case "stop":
      stopStorm();
      return;
    default:
      reze.server.print(
        "[ReZE-STRESS] usage: reze_stress_storm <human_hud on|off | combat | mayhem | stop>"
      );
  }
}

export function initStressDriver() {
  if (initialized) return;
  initialized = true;

  // Only command registrations + a reload cleanup hook — zero timers until
  // `reze_stress_storm combat|mayhem` is invoked.
  reze.registerCommand("reze_stress_storm", (args) => {
    try {
      handleStormCommand(args);
    } catch (err) {
      warn(err);
    }
  });
  reze.registerCommand("reze_stress_status", () => {
    try {
      printStatus();
    } catch (err) {
      warn(err);
    }
  });

  reze.on("before_reload", () => {
    stopStormTimers();
  });

  reze.server.log("[ReZE-STRESS] Stress driver registered (reze_stress_storm, reze_stress_status).");
}
