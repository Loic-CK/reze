import { MAX_SLOTS, MAX_WEAPONS } from "./shared.js";

export const state = {
  initialized: false,
  kbEnabled: true,
  kbBaseScale: 140.0,
  kbRefDamage: 25.0,
  kbDuckMult: 0.75,
  kbAirMult: 1.2,
  kbFalloffMin: 200.0,
  kbFalloffMax: 1400.0,
  kbFalloffMinMul: 0.35,
  kbZBoost: 18.0,
  kbMaxVelocity: 900.0,
  kbMaxZVel: 420.0,
  kbPainShock: 0.85,
  hitgroupMult: new Float32Array([1.0, 1.35, 1.0, 1.0, 0.85, 0.85, 0.75, 0.75, 0.5]),
  weaponKb: new Float32Array(MAX_WEAPONS),
  blockFriendlyFire: true,
  blockPreActiveDmg: true,
  armorProtects: true,
  armorDrainMult: 1.0,
  armorDrainFixed: 0,
  blockHumanFlash: true,
  bossKillsHuman: true,
  lastHumanKill: false,
  spawnGraceSec: 0.0,
  humanizeGraceSec: 3.0,
  assistMinRatio: 0.15,
  lastTrace: Array.from({ length: MAX_SLOTS }, () => ({
    dir: { x: 0, y: 0, z: 0 },
    time: 0,
    attackerId: 0,
  })),
  roundDamage: new Float64Array(MAX_SLOTS),
  damageTo: Array.from({ length: MAX_SLOTS }, () => new Float64Array(MAX_SLOTS)),
  infectGraceUntil: new Float64Array(MAX_SLOTS),
  grenades: [],
  grenadeKeyToId: new Map(),
  playerGrenades: Array.from({ length: MAX_SLOTS }, () => [-1, -1, -1]),
  impactGrenadeEnts: new Set(),
  trailSpriteIndex: 0,
  hasArmorSound: false,
};

export function clearPlayerGrenades(id) {
  if (id < 1 || id >= MAX_SLOTS) return;
  state.playerGrenades[id][0] = -1;
  state.playerGrenades[id][1] = -1;
  state.playerGrenades[id][2] = -1;
}

export function resetPlayerCombatState(id, shouldClearGrenades = true) {
  if (id < 1 || id >= MAX_SLOTS) return;
  state.lastTrace[id].dir.x = 0;
  state.lastTrace[id].dir.y = 0;
  state.lastTrace[id].dir.z = 0;
  state.lastTrace[id].time = 0;
  state.lastTrace[id].attackerId = 0;
  state.roundDamage[id] = 0.0;
  state.infectGraceUntil[id] = 0.0;
  state.damageTo[id].fill(0.0);

  if (shouldClearGrenades) {
    clearPlayerGrenades(id);
  }
}
