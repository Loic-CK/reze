export function createShopPurchase({
  reze,
  core,
  econ,
  state,
  findItemByKeyOrAlias,
  playerMatchesTeam,
  isPlayerAdmin,
  getPlayerLimitKey,
  getCooldownLeft,
}) {
  function buyItem(playerId, keyOrItem, free = false) {
    const p = reze.players.byId(playerId);
    if (!p || !p.connected) return false;

    const item = typeof keyOrItem === "string" ? findItemByKeyOrAlias(keyOrItem) : keyOrItem;
    if (!item || !item.enabled) {
      p.chat("^4[ReZE]^1 That item is currently unavailable.");
      return false;
    }

    if (!state.shopEnabled) {
      p.chat("^4[ReZE]^1 The shop is currently disabled.");
      return false;
    }

    if (!free) {
      const currentState = core.getState();
      if (currentState === core.State.ROUND_END || currentState === core.State.WAITING) {
        p.chat("^4[ReZE]^1 Shop is unavailable right now.");
        return false;
      }
      if (currentState === core.State.COUNTDOWN && !state.allowCountdown) {
        p.chat("^4[ReZE]^1 Shop purchases are disabled during countdown.");
        return false;
      }
      if (currentState === core.State.ACTIVE && !state.allowActive) {
        p.chat("^4[ReZE]^1 Shop purchases are disabled during active round.");
        return false;
      }
      const mode = core.getCurrentMode();
      if (mode && !core.isModeShopAllowed(mode.id)) {
        p.chat("^4[ReZE]^1 Shop is disabled during this round mode.");
        return false;
      }
    }

    if (!p.alive) {
      p.chat("^4[ReZE]^1 You must be alive to use shop items or skills.");
      return false;
    }

    if (!playerMatchesTeam(playerId, item.team)) {
      p.chat(`^4[ReZE]^1 ^3${item.name}^1 is not available for your team.`);
      return false;
    }

    if (item.adminOnly && !isPlayerAdmin(playerId)) {
      p.chat(`^4[ReZE]^1 ^3${item.name}^1 requires VIP/Admin access.`);
      return false;
    }
    const adminFlagsChecker = state.adminFlagsCheckerProvider;
    // Fail closed: flagged items are unbuyable without a registered checker
    if (item.adminFlags > 0 && (!adminFlagsChecker || !adminFlagsChecker(playerId, item.adminFlags))) {
      p.chat(`^4[ReZE]^1 ^3${item.name}^1 requires VIP/Admin access.`);
      return false;
    }

    if (item.minLevel > 0 && econ.getLevel(playerId) < item.minLevel) {
      p.chat(
        `^4[ReZE]^1 ^3${item.name}^1 requires ^4Level ${item.minLevel}^1 (you are Level ${econ.getLevel(playerId)}).`
      );
      return false;
    }

    const gKey = item.key;
    const ownerKey = getPlayerLimitKey(playerId);
    const pKey = `${ownerKey}:${gKey}`;

    if (
      item.limitGlobalRound > 0 &&
      (state.globalRoundBuys.get(gKey) || 0) >= item.limitGlobalRound
    ) {
      p.chat(`^4[ReZE]^1 ^3${item.name}^1 is sold out for this round.`);
      return false;
    }
    if (
      item.limitPerRound > 0 &&
      (state.playerRoundBuys.get(pKey) || 0) >= item.limitPerRound
    ) {
      p.chat(`^4[ReZE]^1 You reached the per-round limit for ^3${item.name}^1.`);
      return false;
    }
    if (
      item.limitPerMap > 0 &&
      (state.playerMapBuys.get(pKey) || 0) >= item.limitPerMap
    ) {
      p.chat(`^4[ReZE]^1 You reached the per-map limit for ^3${item.name}^1.`);
      return false;
    }

    const cdLeft = getCooldownLeft(playerId, gKey);
    if (cdLeft > 0) {
      p.chat(
        `^4[ReZE]^1 ^3${item.name}^1 is on cooldown (^3${Math.ceil(cdLeft)}s^1 remaining).`
      );
      return false;
    }

    const preEv = {
      playerId,
      item,
      key: item.key,
      cost: free ? 0 : item.cost,
      cancelled: false,
      cancel() {
        this.cancelled = true;
      },
    };

    if (typeof item.canBuy === "function" && item.canBuy(playerId, preEv) === false) {
      return false;
    }
    core.emit("shop_buy_pre", preEv);
    if (preEv.cancelled) {
      return false;
    }

    // Guard against a shop_buy_pre listener producing a non-finite cost
    // (NaN/Infinity would otherwise skip both checks and hand out free items)
    const rawCost = Number(preEv.cost);
    if (!Number.isFinite(rawCost)) {
      p.chat(`^4[ReZE]^1 ^3${item.name}^1 is mispriced and cannot be purchased right now.`);
      return false;
    }
    const finalCost = Math.max(0, Math.floor(rawCost));
    if (finalCost > 0 && !econ.canAfford(playerId, finalCost)) {
      p.chat(
        `^4[ReZE]^1 Not enough ^3${econ.getCurrencyName()}^1 (need ^3${finalCost}^1, have ^4${econ.getCredits(
          playerId
        )}^1).`
      );
      return false;
    }

    if (finalCost > 0 && !econ.takeCredits(playerId, finalCost, `shop:${item.key}`)) {
      return false;
    }

    if (item.cooldown > 0) {
      state.nextUseTime.set(pKey, reze.server.gameTime + item.cooldown);
    }
    state.playerRoundBuys.set(pKey, (state.playerRoundBuys.get(pKey) || 0) + 1);
    state.playerMapBuys.set(pKey, (state.playerMapBuys.get(pKey) || 0) + 1);
    state.globalRoundBuys.set(gKey, (state.globalRoundBuys.get(gKey) || 0) + 1);

    if (typeof item.onBuy === "function") {
      item.onBuy(playerId, finalCost);
    }
    core.emit("shop_buy_post", { playerId, item, key: item.key, cost: finalCost });
    return true;
  }

  function getPlayerPurchases(playerId, keyOrItem, perMap = false) {
    const item = typeof keyOrItem === "string" ? findItemByKeyOrAlias(keyOrItem) : keyOrItem;
    if (!item) return 0;
    const map = perMap ? state.playerMapBuys : state.playerRoundBuys;
    return map.get(`${getPlayerLimitKey(playerId)}:${item.key}`) || 0;
  }

  return { buyItem, getPlayerPurchases };
}
