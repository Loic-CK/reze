/**
 * ReZE Native — Classes, Composable Stat Modifiers & Movement Engine.
 *
 * Compatibility facade for consumers of `modules/classes.js`. Implementation
 * details live in focused modules under `modules/classes/`.
 */

export { Stat, ModOp } from "./classes/shared.js";
export {
  setClassFlagChecker,
  onCanHavePlayerItem,
  canPlayerUseClass,
  registerClass,
  findClass,
  getClasses,
  getPlayerClass,
} from "./classes/registry.js";
export {
  enqueueModelSet,
  enqueueModelReset,
  getAppliedModel,
} from "./classes/models.js";
export {
  recomputeStats,
  addModifier,
  removeModifier,
  clearModifiers,
  hasModifier,
  getStat,
} from "./classes/stats.js";
export {
  setPlayerClass,
  getNextClass,
  setNextClass,
  applyClass,
  openClassMenu,
} from "./classes/selection.js";
export { cleanupClasses, initClasses, snapshotClasses, restoreClasses } from "./classes/lifecycle.js";
