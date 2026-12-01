/**
 * ReZE Native — Independent Game-Tier Boss AI Brain (Layer 2) (`addons/boss_ai.js`)
 *
 * Public facade for the boss AI modules. The existing import surface and object
 * identities remain owned here, while lifecycle state, geometry, selection,
 * melee, and FSM decisions live in cohesive helper modules under `boss_ai/`.
 */

export { AI_STATES, ARCHETYPES } from "./boss_ai/contracts.js";
export { computeBossBodyRadius, extractArenaWalls, raycastArenaWalls2D } from "./boss_ai/geometry.js";
export {
  initBossAiState,
  cleanupBossAiState,
  cleanupAllBossAiStates,
  onBossDamagedAi,
  onBossDyingAi,
  canHurtPlayer,
  markPlayerHurt,
  getBossAiSnapshot,
} from "./boss_ai/state.js";
export { selectBestAbility } from "./boss_ai/ability_selection.js";
export { tickBossAi } from "./boss_ai/fsm.js";
