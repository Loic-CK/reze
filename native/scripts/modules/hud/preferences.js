export function savePreferencesToState(
  reze,
  maxSlots,
  playerHudOn,
  playerSpeedometer,
  playerHudCompact
) {
  const prefs = {};
  for (let i = 1; i <= maxSlots; i++) {
    prefs[i] = {
      on: playerHudOn[i],
      spd: playerSpeedometer[i],
      cmp: playerHudCompact[i],
    };
  }
  reze.state.set("hud.prefs", prefs);
}

export function restorePreferencesFromState(
  reze,
  maxSlots,
  playerHudOn,
  playerSpeedometer,
  playerHudCompact
) {
  const saved = reze.state.get("hud.prefs");
  let speedometerEnabledCount = maxSlots;
  if (!saved || typeof saved !== "object") return speedometerEnabledCount;

  for (let i = 1; i <= maxSlots; i++) {
    const rec = saved[i];
    if (rec && typeof rec === "object") {
      if (typeof rec.on === "boolean") playerHudOn[i] = rec.on;
      if (typeof rec.spd === "boolean") playerSpeedometer[i] = rec.spd;
      if (typeof rec.cmp === "boolean") playerHudCompact[i] = rec.cmp;
    }
  }

  speedometerEnabledCount = 0;
  for (let i = 1; i <= maxSlots; i++) {
    if (playerSpeedometer[i]) speedometerEnabledCount++;
  }
  return speedometerEnabledCount;
}

export function setSpeedometerPreference(
  id,
  on,
  maxSlots,
  playerSpeedometer,
  speedometerEnabledCount,
  lastSpeedSent,
  speedFreshTicks
) {
  if (id < 1 || id > maxSlots) return speedometerEnabledCount;
  const was = Boolean(playerSpeedometer[id]);
  const val = Boolean(on);
  playerSpeedometer[id] = val;
  if (was !== val) {
    speedometerEnabledCount += val ? 1 : -1;
    if (speedometerEnabledCount < 0) speedometerEnabledCount = 0;
  }
  lastSpeedSent[id] = -1;
  speedFreshTicks[id] = 0;
  return speedometerEnabledCount;
}
