/** Mutable admin state with a single module owner. */

// Slots with god mode enabled (damage + infection immunity).
// Cleared on disconnect and round end so it can never leak across rounds.
export const godModeSlots = new Set();
