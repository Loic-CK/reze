export const CREDIT_REASON_LABELS = {
  damage: "Damage",
  infect: "Infection",
  kill: "Kill",
  assist: "Assist",
  escape: "Escape",
  trigger: "Trigger",
  survive: "Survival",
  purchase: "Purchase",
  admin: "Admin",
  boss_kill: "Kill",
  api: "Bonus",
};

export function stripQuotes(s) {
  const t = (s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

export function isValidPersistAuthId(authId) {
  if (!authId) return false;
  const upper = authId.toUpperCase();
  if (
    upper === "STEAM_ID_PENDING" ||
    upper === "STEAM_ID_LAN" ||
    upper === "VALVE_ID_PENDING" ||
    upper === "BOT" ||
    upper === "HLTV"
  ) {
    return false;
  }
  return true;
}

export function cumulativeXpForLevel(targetLevel, baseLevelXp, levelXpStep) {
  if (targetLevel <= 1) return 0;
  let total = 0;
  for (let lvl = 1; lvl < targetLevel; lvl++) {
    total += baseLevelXp + (lvl - 1) * levelXpStep;
  }
  return total;
}

export function calcLevelFromXp(xp, baseLevelXp, levelXpStep) {
  const clampedXp = Math.max(0, Math.floor(xp));
  let level = 1;
  let needed = baseLevelXp;
  while (clampedXp >= needed && level < 1000) {
    level += 1;
    needed += baseLevelXp + (level - 1) * levelXpStep;
  }
  return level;
}

export function resolveSlotId(primary, fallback = 0) {
  const pick = (v) => {
    if (typeof v === "number") return Number.isInteger(v) ? v : 0;
    if (v && typeof v === "object" && typeof v.id === "number") {
      return Number.isInteger(v.id) ? v.id : 0;
    }
    return 0;
  };
  return pick(primary) || pick(fallback) || 0;
}
