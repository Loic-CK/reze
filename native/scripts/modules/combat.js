/**
 * ReZE Native — Knockback, Infection, Damage/Assists & Custom Grenades.
 *
 * Compatibility facade for consumers of `modules/combat.js`. Implementation
 * details live in focused modules under `modules/combat/`.
 */

export { onPlayerBlind } from "./combat/damage.js";
export {
  getWeaponKb,
  setWeaponKb,
  applyKnockback,
} from "./combat/knockback.js";
export {
  getRoundDamage,
  getDamageTo,
  getTopDamager,
  getAssister,
  hasGrace,
  setGrace,
} from "./combat/damage.js";
export {
  registerGrenade,
  findGrenade,
  setPlayerGrenade,
  getPlayerGrenade,
  giveGrenade,
  getEntityGrenade,
  trackImpactGrenade,
  isImpactGrenadeTracked,
} from "./combat/grenades.js";
export {
  cleanupCombat,
  initCombat,
  snapshotCombatLifecycle,
  restoreCombatLifecycle,
} from "./combat/lifecycle.js";
