function stripQuotes(s) {
  const t = (s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

export function createShopRuntime({
  state,
  findItemByKeyOrAlias,
  buyItem,
  openMainMenu,
  openShopMenu,
  openSkillsMenu,
  activateQuickSkill,
}) {
  function onRoundStart() {
    state.playerRoundBuys.clear();
    state.globalRoundBuys.clear();
  }

  function onMapStart() {
    state.nextUseTime.clear();
    state.playerRoundBuys.clear();
    state.playerMapBuys.clear();
    state.globalRoundBuys.clear();
  }

  function onOpenMainMenu(ev) {
    if (ev && ev.playerId) openMainMenu(ev.playerId);
  }

  function onPlayerDisconnect(ev) {
    const prefix = `slot:${ev.playerId}:`;
    for (const k of state.nextUseTime.keys()) {
      if (k.startsWith(prefix)) state.nextUseTime.delete(k);
    }
    for (const k of state.playerRoundBuys.keys()) {
      if (k.startsWith(prefix)) state.playerRoundBuys.delete(k);
    }
    for (const k of state.playerMapBuys.keys()) {
      if (k.startsWith(prefix)) state.playerMapBuys.delete(k);
    }
  }

  function onClientCommand(ev) {
    const cmd = (ev.command || "").toLowerCase();
    const pid = ev.player.id;

    if (cmd === "reze_menu") {
      openMainMenu(pid);
      ev.cancel();
      return;
    }
    if (cmd === "reze_shop") {
      openShopMenu(pid);
      ev.cancel();
      return;
    }
    if (cmd === "reze_skills") {
      openSkillsMenu(pid);
      ev.cancel();
      return;
    }
    if (cmd === "reze_skill") {
      activateQuickSkill(pid);
      ev.cancel();
      return;
    }

    if (cmd !== "say" && cmd !== "say_team") return;

    const text = stripQuotes(ev.args || "");
    if (!text.startsWith("/") && !text.startsWith("!")) return;

    const body = text.slice(1).trim();
    if (!body) return;

    const spaceIdx = body.indexOf(" ");
    const word = (spaceIdx === -1 ? body : body.slice(0, spaceIdx)).toLowerCase();
    const arg = spaceIdx === -1 ? "" : body.slice(spaceIdx + 1).trim();

    if (word === "ze" || word === "menu" || word === "main") {
      openMainMenu(pid);
      ev.cancel();
      return;
    }
    if (word === "shop" || word === "zshop" || word === "items") {
      openShopMenu(pid);
      ev.cancel();
      return;
    }
    if (word === "skills") {
      openSkillsMenu(pid);
      ev.cancel();
      return;
    }
    if (word === "skill") {
      if (arg) {
        const found = findItemByKeyOrAlias(arg);
        if (found) {
          buyItem(pid, found, false);
          ev.cancel();
          return;
        }
      }
      activateQuickSkill(pid);
      ev.cancel();
      return;
    }
    if (word === "buy") {
      if (!arg) {
        openShopMenu(pid);
      } else {
        const found = findItemByKeyOrAlias(arg);
        if (found) {
          buyItem(pid, found, false);
        } else {
          ev.player.chat(
            `^4[ReZE]^1 Unknown shop item: ^3${arg}^1. Type ^4/shop^1 to browse.`
          );
        }
      }
      ev.cancel();
      return;
    }

    if (!arg) {
      const direct = findItemByKeyOrAlias(word);
      if (direct) {
        buyItem(pid, direct, false);
        ev.cancel();
      }
    }
  }

  return {
    onRoundStart,
    onMapStart,
    onOpenMainMenu,
    onPlayerDisconnect,
    onClientCommand,
  };
}
