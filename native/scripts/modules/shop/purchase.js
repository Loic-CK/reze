export function createShopPurchase({
  reze,
  core,
  i18n = null,
  econ,
  state,
  findItemByKeyOrAlias,
  playerMatchesTeam,
  isPlayerAdmin,
  getPlayerLimitKey,
  getCooldownLeft,
}) {
  const tr = (target, key, vars) => (i18n ? i18n.t(target, key, vars) : key);

  function buyItem(playerId, keyOrItem, free = false) {
    const p = reze.players.byId(playerId);
    if (!p || !p.connected) return false;

    const item = typeof keyOrItem === "string" ? findItemByKeyOrAlias(keyOrItem) : keyOrItem;
    if (!item || !item.enabled) {
      p.chat(tr(playerId, "shop.item_unavailable"));
      return false;
    }

    if (!state.shopEnabled) {
      p.chat(tr(playerId, "shop.disabled"));
      return false;
    }

    if (!free) {
      const currentState = core.getState();
      if (currentState === core.State.ROUND_END || currentState === core.State.WAITING) {
        p.chat(tr(playerId, "shop.unavailable_now"));
        return false;
      }
      if (currentState === core.State.COUNTDOWN && !state.allowCountdown) {
        p.chat(tr(playerId, "shop.disabled_countdown"));
        return false;
      }
      if (currentState === core.State.ACTIVE && !state.allowActive) {
        p.chat(tr(playerId, "shop.disabled_active"));
        return false;
      }
      const mode = core.getCurrentMode();
      if (mode && !core.isModeShopAllowed(mode.id)) {
        p.chat(tr(playerId, "shop.disabled_mode"));
        return false;
      }
    }

    if (!p.alive) {
      p.chat(tr(playerId, "shop.alive_use_required"));
      return false;
    }

    if (!playerMatchesTeam(playerId, item.team)) {
      p.chat(tr(playerId, "shop.wrong_team", { item: item.name }));
      return false;
    }

    if (item.adminOnly && !isPlayerAdmin(playerId)) {
      p.chat(tr(playerId, "shop.requires_vip", { item: item.name }));
      return false;
    }
    const adminFlagsChecker = state.adminFlagsCheckerProvider;
    // Fail closed: flagged items are unbuyable without a registered checker
    if (item.adminFlags > 0 && (!adminFlagsChecker || !adminFlagsChecker(playerId, item.adminFlags))) {
      p.chat(tr(playerId, "shop.requires_vip", { item: item.name }));
      return false;
    }

    if (item.minLevel > 0 && econ.getLevel(playerId) < item.minLevel) {
      p.chat(
        tr(playerId, "shop.requires_level", {
          item: item.name,
          reqLevel: item.minLevel,
          level: econ.getLevel(playerId),
        })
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
      p.chat(tr(playerId, "shop.sold_out_chat", { item: item.name }));
      return false;
    }
    if (
      item.limitPerRound > 0 &&
      (state.playerRoundBuys.get(pKey) || 0) >= item.limitPerRound
    ) {
      p.chat(tr(playerId, "shop.round_limit_chat", { item: item.name }));
      return false;
    }
    if (
      item.limitPerMap > 0 &&
      (state.playerMapBuys.get(pKey) || 0) >= item.limitPerMap
    ) {
      p.chat(tr(playerId, "shop.map_limit_chat", { item: item.name }));
      return false;
    }

    const cdLeft = getCooldownLeft(playerId, gKey);
    if (cdLeft > 0) {
      p.chat(
        tr(playerId, "shop.cooldown_chat", { item: item.name, seconds: Math.ceil(cdLeft) })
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
      p.chat(tr(playerId, "shop.mispriced", { item: item.name }));
      return false;
    }
    const finalCost = Math.max(0, Math.floor(rawCost));
    if (finalCost > 0 && !econ.canAfford(playerId, finalCost)) {
      p.chat(
        tr(playerId, "shop.not_enough_credits", {
          currency: econ.getCurrencyName(),
          cost: finalCost,
          balance: econ.getCredits(playerId),
        })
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
