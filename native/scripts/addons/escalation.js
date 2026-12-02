/**
 * ReZE Native — Multi-Stage "Escalation Campaign" Auto-Synthesizer (`addons/escalation.js`)
 *
 * Compatibility facade over `./escalation/` submodules.
 */

export { Stage, getEscalationState, getStageMeta, isEnabled } from "./escalation/state.js";
export { applyStageLighting } from "./escalation/effects.js";
export { advanceStage, isFinalHoldDefend, recordRoundResult, setEscalationStage } from "./escalation/campaign.js";
export { initEscalation } from "./escalation/runtime.js";
