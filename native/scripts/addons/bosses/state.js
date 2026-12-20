export function createBossState() {
  return {
    initialized: false,
    sprShockwave: 0,
    sprLaserbeam: 0,
    sprXenPortal: 0,
    sprXenFlare: 0,
    sprXenBeam: 0,
    sprLgtning: 0,
    presetSounds: {},
    activeBosses: new Map(),
    bossZones: [],
    firedZoneIds: new Set(),
    zoneTriggerBoxes: new Map(),
    pendingTriggerTimers: new Set(),
    tickCounter: 0,
    unfiredProxCount: 0,
    hasBspZones: false,
    unsubs: [],
    commandsRegistered: false,
  };
}
