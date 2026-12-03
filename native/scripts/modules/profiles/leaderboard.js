const LEADERBOARD_METRICS = {
  level: "level",
  xp: "xp",
  escapes: "escapes",
  infects: "infects",
  bosses: "bossKills",
  bossKills: "bossKills",
  damage: "totalDamage",
};

export function createLeaderboardStore({
  listProfileIds,
  loadProfile,
  ttlMs = 15000,
  nowMs = () => Date.now(),
}) {
  const entries = new Map();
  const cache = new Map();

  function invalidate() {
    cache.clear();
  }

  function index(profile) {
    if (!profile || !profile.profileId) return;
    entries.set(profile.profileId, {
      profileId: profile.profileId,
      name: profile.lastName || profile.profileId,
      level: Number(profile.economy && profile.economy.level) || 1,
      xp: Number(profile.economy && profile.economy.xp) || 0,
      escapes: Number(profile.career && profile.career.escapes) || 0,
      infects: Number(profile.career && profile.career.infects) || 0,
      bossKills: Number(profile.career && profile.career.bossKills) || 0,
      totalDamage: Number(profile.career && profile.career.totalDamage) || 0,
    });
    invalidate();
  }

  function remove(profileId) {
    entries.delete(profileId);
    invalidate();
  }

  function clear() {
    entries.clear();
    invalidate();
  }

  function query(metric = "level", limit = 10) {
    const key = LEADERBOARD_METRICS[String(metric || "").toLowerCase()] || "level";
    const rowLimit = Math.max(1, Math.floor(Number(limit) || 10));
    const cacheKey = `${key}:${rowLimit}`;
    const currentTime = nowMs();
    const cached = cache.get(cacheKey);
    if (cached && currentTime - cached.at < ttlMs) {
      return cached.result;
    }

    if (entries.size === 0) {
      for (const profileId of listProfileIds()) {
        if (!entries.has(profileId)) loadProfile(profileId);
      }
    }

    const result = [];
    for (const entry of entries.values()) result.push({ ...entry });
    result.sort(
      (a, b) =>
        (b[key] || 0) - (a[key] || 0) ||
        b.xp - a.xp ||
        a.name.localeCompare(b.name)
    );
    const limited = result.slice(0, rowLimit);
    cache.set(cacheKey, { at: currentTime, result: limited });
    return limited;
  }

  return { clear, index, query, remove };
}
