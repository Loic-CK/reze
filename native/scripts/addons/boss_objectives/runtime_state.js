export const objectiveState = {
  initialized: false,

  sprLaserbeam: 0,
  sprLgtning: 0,
  sprShockwave: 0,
  sprGlow: 0,
  sndZap: "buttons/blip1.wav",
  sndUnlock: "buttons/blip1.wav",

  activeLocks: new Map(),
  pendingAutoWinTimers: new Set(),
  gateRenderCounter: 0,
  lastEscapeWarnAt: -999,

  heldTriggers: new Map(),
  heldEntityIds: new Set(),
  completedHoldZones: new Set(),
  holdZonesRegistry: [],
  lastHoldWarnAt: -999,
};
