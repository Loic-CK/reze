import { isValidAuthId as isValidPersistAuthId, stripQuotes } from "../../core/utils.js";
export { isValidPersistAuthId, stripQuotes };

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
  quest: "Quest Reward",
  happy_hour: "Happy Hour",
  api: "Bonus",
};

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
