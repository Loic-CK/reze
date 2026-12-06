/**
 * ReZE Native — Core engine facade.
 *
 * All callers continue importing `core/engine.js`; cohesive responsibilities
 * are implemented under `core/engine/`.
 */

export {
  State,
  Team,
  Role,
  InfectReason,
  HumanReason,
  WinReason,
  on,
  emit,
} from "./engine/state.js";

export {
  getState,
  getStateTimeLeft,
  getRoundNumber,
  getRoundElapsed,
  getTeam,
  getRole,
  setRole,
  isZombie,
  isHuman,
  isFirstZombie,
  isBoss,
  isHero,
  isCountdownHold,
  isFirstZombieFrozen,
  isPendingRespawn,
  getCounts,
  setOpenMainMenuHandler,
  infect,
  humanize,
  respawn,
  setSpectator,
  registerMode,
  getModes,
  findMode,
  getModeCount,
  getModeKey,
  getModeName,
  isModeRespawnAllowed,
  isModeShopAllowed,
  getCurrentMode,
  getNextMode,
  setNextMode,
  endRound,
} from "./engine/gameplay.js";

export {
  initCore,
  snapshotCoreLifecycle,
  restoreCoreLifecycle,
} from "./engine/runtime.js";
