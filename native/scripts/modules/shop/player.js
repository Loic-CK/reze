export function flagsBitsToString(bits) {
  let s = "";
  for (let i = 0; i < 26; i++) {
    if (bits & (1 << i)) s += String.fromCharCode(97 + i);
  }
  return s;
}

export function createShopPlayerAccess({ reze, cfg, core, profiles, state }) {
  function playerMatchesTeam(id, teamMask) {
    if (teamMask === "all") return true;
    if (teamMask === "human") return core.isHuman(id);
    if (teamMask === "zombie") return core.isZombie(id);
    if (teamMask === "boss") return core.isBoss(id);
    if (teamMask === "first_zombie") return core.isFirstZombie(id);
    return false;
  }

  function isPlayerAdmin(id) {
    const adminChecker = state.adminCheckerProvider;
    if (adminChecker) {
      return Boolean(adminChecker(id));
    }
    const p = reze.players.byId(id);
    if (!p || !p.connected || p.bot) return false;
    const steamIds = cfg.get("admin.steamids", []);
    if (Array.isArray(steamIds) && steamIds.includes(p.authId)) {
      return true;
    }
    return false;
  }

  function getPlayerLimitKey(playerId) {
    const p = reze.players.byId(playerId);
    if (!p || p.bot || p.hltv) return `slot:${playerId}`;
    const prof = profiles.getProfile(playerId);
    if (prof && prof.profileId) return `profile:${prof.profileId}`;
    if (
      p.connected &&
      p.authId &&
      p.authId !== "BOT" &&
      p.authId !== "HLTV" &&
      p.authId !== "STEAM_ID_PENDING" &&
      p.authId !== "VALVE_ID_PENDING"
    ) {
      return p.authId;
    }
    return `slot:${playerId}`;
  }

  function getCooldownLeft(playerId, key) {
    const until = state.nextUseTime.get(`${getPlayerLimitKey(playerId)}:${key}`) || 0;
    return Math.max(0, until - reze.server.gameTime);
  }

  function canChooseGuns(id) {
    const p = reze.players.byId(id);
    if (!p || !p.alive || !core.isHuman(id)) return false;
    const canChooseGuns = state.canChooseGunsProvider;
    if (canChooseGuns) {
      return Boolean(canChooseGuns(id));
    }
    return false;
  }

  function setCanChooseGunsProvider(fn) {
    state.canChooseGunsProvider = typeof fn === "function" ? fn : null;
  }

  function setAdminChecker(fn) {
    state.adminCheckerProvider = typeof fn === "function" ? fn : null;
  }

  function setAdminFlagsChecker(fn) {
    state.adminFlagsCheckerProvider = typeof fn === "function" ? fn : null;
  }

  function setRpgSpProvider(fn) {
    state.rpgSpProvider = typeof fn === "function" ? fn : null;
  }

  return {
    playerMatchesTeam,
    isPlayerAdmin,
    getPlayerLimitKey,
    getCooldownLeft,
    canChooseGuns,
    setCanChooseGunsProvider,
    setAdminChecker,
    setAdminFlagsChecker,
    setRpgSpProvider,
  };
}
