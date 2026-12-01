// ============================================================================
// Frozen Contracts: FSM States & Archetype Tuning
// ============================================================================

export const AI_STATES = {
  SPAWN_INTRO: "spawn_intro",
  PATROL: "patrol",
  ENGAGE: "engage",
  MELEE_WINDUP: "melee_windup",
  MELEE_RECOVERY: "melee_recovery",
  ABILITY_CAST: "ability_cast",
  STAGGER: "stagger",
  DYING: "dying",
};

export const ARCHETYPES = {
  gargantua: {
    role: "bruiser",
    standoffDist: 68,
    meleeReach: 138,
    meleeConeHalfDeg: 78,
    meleeWindupSec: 0.25,
    meleeRecoverySec: 0.35,
    meleeCooldownSec: 1.25,
    meleeKnockback: 380,
    orbitDir: 0,
    preferredRange: 80,
    turnRateDeg: 300,
    staggerThresholdPct: 0.14,
  },
  controller: {
    role: "caster",
    standoffDist: 200,
    meleeReach: 118,
    meleeConeHalfDeg: 72,
    meleeWindupSec: 0.24,
    meleeRecoverySec: 0.35,
    meleeCooldownSec: 1.35,
    meleeKnockback: 360,
    orbitDir: 1,
    preferredRange: 220,
    backoffDist: 115,
    turnRateDeg: 360,
    staggerThresholdPct: 0.12,
  },
  agrunt: {
    role: "stalker",
    standoffDist: 62,
    meleeReach: 118,
    meleeConeHalfDeg: 78,
    meleeWindupSec: 0.20,
    meleeRecoverySec: 0.30,
    meleeCooldownSec: 1.10,
    meleeKnockback: 320,
    orbitDir: 1,
    flankAngleDeg: 24,
    preferredRange: 72,
    turnRateDeg: 360,
    staggerThresholdPct: 0.14,
  },
  gonarch: {
    role: "siege",
    standoffDist: 78,
    meleeReach: 148,
    meleeConeHalfDeg: 82,
    meleeWindupSec: 0.32,
    meleeRecoverySec: 0.45,
    meleeCooldownSec: 1.45,
    meleeKnockback: 440,
    orbitDir: 0,
    preferredRange: 90,
    turnRateDeg: 250,
    staggerThresholdPct: 0.18,
  },
};


/** Resolves the frozen archetype tuning object for a boss. */
export function getArch(boss) {
  return (boss && ARCHETYPES[boss.presetKey]) || ARCHETYPES.gargantua;
}
