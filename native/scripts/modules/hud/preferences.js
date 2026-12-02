export const HudPreset = Object.freeze({
  STANDARD: "standard",
  MINIMAL: "minimal",
  OFF: "off",
});

export function normalizePreset(value) {
  const v = String(value || "").toLowerCase();
  if (v === HudPreset.MINIMAL || v === HudPreset.OFF) return v;
  return HudPreset.STANDARD;
}

export function createDefaultPrefs() {
  return {
    preset: HudPreset.STANDARD,
    lastActivePreset: HudPreset.STANDARD,
    speed: false, // Opt-in: OFF by default to avoid screen clutter
    entwatch: true,
    banners: true,
    boss3d: true,
  };
}

export function createSlotPrefsTable(maxSlots) {
  const arr = new Array(maxSlots + 1);
  for (let i = 0; i <= maxSlots; i++) {
    arr[i] = createDefaultPrefs();
  }
  return arr;
}

export function shouldEnableWorldUi(pref) {
  return Boolean(pref && pref.preset !== HudPreset.OFF && pref.boss3d !== false);
}

export function syncWorldUiForSlot(reze, id, pref) {
  if (reze && reze.worldUi && typeof reze.worldUi.setPlayerEnabled === "function") {
    reze.worldUi.setPlayerEnabled(id, shouldEnableWorldUi(pref));
  }
}

export function recomputeSpeedCount(maxSlots, slotPrefs) {
  let count = 0;
  for (let i = 1; i <= maxSlots; i++) {
    const p = slotPrefs[i];
    if (p && p.speed && p.preset !== HudPreset.OFF) count++;
  }
  return count;
}

export function savePreferencesToState(reze, maxSlots, slotPrefs) {
  const prefs = {};
  for (let i = 1; i <= maxSlots; i++) {
    const p = slotPrefs[i];
    prefs[i] = {
      pr: p.preset,
      lap: p.lastActivePreset,
      spd: Boolean(p.speed),
      ew: Boolean(p.entwatch),
      bnr: Boolean(p.banners),
      b3d: Boolean(p.boss3d),
    };
  }
  reze.state.set("hud.prefs", prefs);
}

export function restorePreferencesFromState(reze, maxSlots, slotPrefs) {
  const saved = reze.state.get("hud.prefs");
  if (!saved || typeof saved !== "object") {
    for (let i = 1; i <= maxSlots; i++) {
      syncWorldUiForSlot(reze, i, slotPrefs[i]);
    }
    return recomputeSpeedCount(maxSlots, slotPrefs);
  }

  for (let i = 1; i <= maxSlots; i++) {
    const rec = saved[i];
    const p = slotPrefs[i];
    if (rec && typeof rec === "object") {
      if (typeof rec.pr === "string") p.preset = normalizePreset(rec.pr);
      if (typeof rec.lap === "string") {
        const lap = normalizePreset(rec.lap);
        p.lastActivePreset = lap === HudPreset.OFF ? HudPreset.STANDARD : lap;
      }
      if (typeof rec.spd === "boolean") p.speed = rec.spd;
      if (typeof rec.ew === "boolean") p.entwatch = rec.ew;
      if (typeof rec.bnr === "boolean") p.banners = rec.bnr;
      if (typeof rec.b3d === "boolean") p.boss3d = rec.b3d;
    }
    syncWorldUiForSlot(reze, i, p);
  }

  return recomputeSpeedCount(maxSlots, slotPrefs);
}
