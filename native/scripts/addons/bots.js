/**
 * ReZE Native — Autonomous Zombie Escape Bot Planner facade.
 *
 * Bot behavior lives in the focused helpers under `addons/bots/`; this module
 * preserves the public import path and export surface used by the engine.
 */

export {
  addBot,
  evaluateRoundSkip,
  getBotMeta,
  getStatus,
  kickBots,
  setExternalControl,
  shouldDeferToExternalBots,
} from "./bots/lifecycle.js";
export { initBots } from "./bots/integration.js";
