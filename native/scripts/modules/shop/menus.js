import { flagsBitsToString } from "./player.js";

export function createShopMenus({
  reze,
  core,
  classes,
  director,
  econ,
  state,
  playerMatchesTeam,
  isPlayerAdmin,
  canChooseGuns,
  getPlayerLimitKey,
  getCooldownLeft,
  buyItem,
}) {
  function showPaginatedMenu(player, title, entries, onPick, _page = 0) {
    const menuItems = entries.map((e) => ({
      id: e.id,
      label: e.label,
      enabled: e.enabled !== false,
    }));

    player.showMenu(
      {
        title,
        items: menuItems,
        exitOption: true,
      },
      (_idx, itemId) => {
        if (itemId) onPick(itemId);
      }
    );
  }

  function passesAdminFlags(id, adminFlags) {
    const checker = state.adminFlagsCheckerProvider;
    // Fail closed: without a registered checker, flagged items stay unavailable
    return checker ? Boolean(checker(id, adminFlags)) : false;
  }

  function openMenu(id, category = "all") {
    const cat = String(category || "all").toLowerCase();
    if (cat === "skill" || cat === "skills") return openSkillsMenu(id);
    return openShopMenu(id);
  }

  function registerMainMenuAction(actionKey, handler) {
    state.menuActionHandlers.set(String(actionKey), handler);
  }

  function registerCustomMenuItem(targetList, spec) {
    if (!spec || typeof spec !== "object") {
      throw new TypeError("Menu item spec must be an object");
    }
    const id = String(spec.id || "").trim();
    const label = String(spec.label || "").trim();
    if (!id) throw new TypeError("Menu item spec requires a non-empty id");
    if (!label) throw new TypeError(`Menu item '${id}' requires a non-empty label`);
    if (typeof spec.onSelect !== "function") {
      throw new TypeError(`Menu item '${id}' requires an onSelect(playerId) function`);
    }

    const existingIdx = targetList.findIndex((item) => item.id === id);
    if (existingIdx >= 0) targetList.splice(existingIdx, 1);

    const entry = {
      id,
      label,
      order: Number.isFinite(Number(spec.order)) ? Number(spec.order) : 100,
      visible: spec.visible,
      enabled: spec.enabled,
      onSelect: spec.onSelect,
    };
    targetList.push(entry);
    targetList.sort((a, b) => a.order - b.order);

    return () => {
      const idx = targetList.indexOf(entry);
      if (idx >= 0) targetList.splice(idx, 1);
    };
  }

  function registerMainMenuItem(spec) {
    return registerCustomMenuItem(state.customMainMenuItems, spec);
  }

  function registerMoreMenuItem(spec) {
    return registerCustomMenuItem(state.customMoreMenuItems, spec);
  }

  function appendCustomMenuItems(menuItems, sourceList, playerId) {
    for (const entry of sourceList) {
      let isVisible = true;
      if (typeof entry.visible === "function") {
        try {
          isVisible = Boolean(entry.visible(playerId));
        } catch {
          isVisible = false;
        }
      } else if (entry.visible === false) {
        isVisible = false;
      }
      if (!isVisible) continue;

      let isEnabled = true;
      if (typeof entry.enabled === "function") {
        try {
          isEnabled = Boolean(entry.enabled(playerId));
        } catch {
          isEnabled = false;
        }
      } else if (entry.enabled === false) {
        isEnabled = false;
      }

      menuItems.push({
        id: `custom:${entry.id}`,
        label: entry.label,
        enabled: isEnabled,
      });
    }
  }

  function invokeCustomMenuItem(sourceList, rawAction, playerId) {
    if (!rawAction || !rawAction.startsWith("custom:")) return false;
    const itemId = rawAction.slice(7);
    const entry = sourceList.find((item) => item.id === itemId);
    if (!entry) return false;
    try {
      entry.onSelect(playerId);
    } catch (err) {
      reze.server.error(`[ReZE Shop] Custom menu item '${itemId}' error: ${err}`);
    }
    return true;
  }

  function openMoreMenu(id, includeUnstuck = false) {
    const p = reze.players.byId(id);
    if (!p || !p.connected || p.bot) return false;

    const menuItems = [];
    if (includeUnstuck) {
      menuItems.push({ id: "unstuck", label: "\\wUnstuck (/unstuck)", enabled: true });
    }
    menuItems.push({ id: "leader", label: "\\wVote Leader / Controls (/vl)", enabled: true });
    menuItems.push({ id: "prefs", label: "\\wPreferences & Visuals (/prefs)", enabled: true });
    menuItems.push({ id: "mapvote", label: "\\wRTV / Nominate Map (/rtv)", enabled: true });
    if (includeUnstuck) {
      menuItems.push({
        id: "bonustop",
        label: "\\wMy RPG Bonuses & Top (/bonuses)",
        enabled: true,
      });
    } else {
      menuItems.push({ id: "bonuses", label: "\\wMy RPG Bonuses (/bonuses)", enabled: true });
      menuItems.push({ id: "top", label: "\\wTop Players (/top)", enabled: true });
    }
    appendCustomMenuItems(menuItems, state.customMoreMenuItems, id);
    menuItems.push({ id: "help", label: "\\wHelp & Commands (/help)", enabled: true });
    menuItems.push({ id: "back", label: "\\w<- Back to Main Menu", enabled: true });

    p.showMenu(
      {
        title: "\\yReZE Team, Prefs & More",
        items: menuItems,
        exitOption: true,
      },
      (_idx, itemId) => {
        if (invokeCustomMenuItem(state.customMoreMenuItems, itemId, id)) return;
        switch (itemId) {
          case "unstuck":
            director.tryUnstuck(id);
            break;
          case "leader":
            core.emit("open_leader_menu", { playerId: id });
            break;
          case "prefs": {
            const fn = state.menuActionHandlers.get("hud");
            if (fn) fn(id);
            else core.emit("open_hud_menu", { playerId: id });
            break;
          }
          case "mapvote":
            core.emit("open_mapvote_menu", { playerId: id });
            break;
          case "bonuses":
            core.emit("show_rpg_bonuses", { playerId: id });
            break;
          case "top":
            core.emit("show_top_players", { playerId: id });
            break;
          case "bonustop":
            core.emit("show_rpg_bonuses", { playerId: id });
            core.emit("show_top_players", { playerId: id });
            break;
          case "help":
            core.emit("open_help_menu", { playerId: id });
            break;
          case "back":
            openMainMenu(id);
            break;
        }
      }
    );
    return true;
  }

  function openMainMenu(id) {
    const p = reze.players.byId(id);
    if (!p || !p.connected || p.bot) return false;

    const currency = econ.getCurrencyName();
    const balance = econ.getCredits(id);
    const level = econ.getLevel(id);
    const xp = econ.getXp(id);
    const nextXp = econ.getNextLevelXp(id);

    const title = `\\yReZE Main Menu\\n\\wLevel \\y${level} \\d(XP: ${xp}/${nextXp}) \\w| \\y${balance} ${currency}`;

    let gunsLabel;
    let gunsEnabled;
    if (!p.alive) {
      gunsLabel = "Buy Guns \\d(Dead)";
      gunsEnabled = false;
    } else if (!core.isHuman(id)) {
      gunsLabel = "Buy Guns \\d(Zombies Cannot Use)";
      gunsEnabled = false;
    } else if (canChooseGuns(id)) {
      gunsLabel = "\\wBuy Guns";
      gunsEnabled = true;
    } else {
      gunsLabel = "\\wBuy Guns \\d(Toggle Auto-Rebuy)";
      gunsEnabled = true;
    }

    const rpgSpProvider = state.rpgSpProvider;
    const sp = rpgSpProvider ? Math.max(0, Number(rpgSpProvider(id)) || 0) : 0;
    const rpgLabel =
      sp > 0 ? `\\yRPG Skill Tree \\y[${sp} SP]` : "\\yRPG Skill Tree & Profile";

    const admin = isPlayerAdmin(id);
    const menuItems = [
      { id: "guns", label: gunsLabel, enabled: gunsEnabled },
      { id: "shop", label: "\\wExtra Items (/shop)", enabled: true },
      { id: "skills", label: "\\wActive Skills (/skills)", enabled: true },
      { id: "classes", label: "\\wZombie Classes (/zclass)", enabled: true },
      { id: "rpg", label: rpgLabel, enabled: true },
    ];
    if (admin) {
      menuItems.push({ id: "more", label: "\\wTeam, Prefs & Unstuck", enabled: true });
      menuItems.push({ id: "admin", label: "\\yAdmin Panel (/zeadmin)", enabled: true });
    } else {
      menuItems.push({ id: "unstuck", label: "\\wUnstuck (/unstuck)", enabled: true });
      menuItems.push({ id: "more", label: "\\wTeam, Prefs & More", enabled: true });
    }
    appendCustomMenuItems(menuItems, state.customMainMenuItems, id);

    p.showMenu(
      {
        title,
        items: menuItems,
        exitOption: true,
      },
      (_idx, action) => {
        if (invokeCustomMenuItem(state.customMainMenuItems, action, id)) return;
        switch (action) {
          case "guns": {
            const fn = state.menuActionHandlers.get("guns");
            if (fn) fn(id);
            else core.emit("open_guns_menu", { playerId: id });
            break;
          }
          case "shop":
            openShopMenu(id);
            break;
          case "skills":
            openSkillsMenu(id);
            break;
          case "classes":
            classes.openClassMenu(id, core.Team.ZOMBIE);
            break;
          case "unstuck":
            director.tryUnstuck(id);
            break;
          case "more":
            openMoreMenu(id, admin);
            break;
          case "rpg":
            core.emit("open_rpg_menu", { playerId: id });
            break;
          case "admin": {
            const fn = state.menuActionHandlers.get("admin");
            if (fn) fn(id);
            else core.emit("open_admin_menu", { playerId: id });
            break;
          }
        }
      }
    );
    return true;
  }

  function openShopMenu(id, page = 0) {
    return openCatalogMenu(id, false, page);
  }

  function openSkillsMenu(id, page = 0) {
    return openCatalogMenu(id, true, page);
  }

  function openCatalogMenu(id, skillsOnly, page = 0) {
    const p = reze.players.byId(id);
    if (!p || !p.connected || p.bot) return false;

    if (!state.shopEnabled) {
      p.chat("^4[ReZE]^1 The shop is currently disabled.");
      return false;
    }
    if (!p.alive) {
      p.chat("^4[ReZE]^1 You must be alive to open the shop.");
      return false;
    }

    const currency = econ.getCurrencyName();
    const balance = econ.getCredits(id);
    const pool = state.items.filter((item) => {
      if (!item.enabled) return false;
      if (skillsOnly && item.category !== "skill") return false;
      if (!skillsOnly && item.category === "skill") return false;
      return playerMatchesTeam(id, item.team);
    });

    if (pool.length === 0) {
      p.chat(
        skillsOnly
          ? "^4[ReZE]^1 No active skills available for your team."
          : "^4[ReZE]^1 No shop items available for your team."
      );
      return false;
    }

    const entries = [];
    const playerLevel = econ.getLevel(id);
    for (const item of pool) {
      let extraText = "";
      let extUnavailable = false;
      if (typeof item.menuState === "function") {
        // Isolate addon callbacks: one faulty menuState must not break /shop for everyone
        let ms = null;
        try {
          ms = item.menuState(id);
        } catch (err) {
          reze.server.error(`[ReZE Shop] menuState('${item.key}') error: ${err}`);
        }
        if (ms && ms.status === "hidden") continue;
        if (ms && ms.status === "unavailable") extUnavailable = true;
        if (ms && typeof ms.extraText === "string" && ms.extraText) extraText = ` ${ms.extraText}`;
      }

      const pKey = `${getPlayerLimitKey(id)}:${item.key}`;
      const cd = getCooldownLeft(id, item.key);
      let status = "";
      let available = !extUnavailable;

      if (item.adminOnly && !isPlayerAdmin(id)) {
        status = "\\r[VIP]";
        available = false;
      } else if (item.adminFlags > 0 && !passesAdminFlags(id, item.adminFlags)) {
        const reqFlags = flagsBitsToString(item.adminFlags);
        status = reqFlags ? `\\r[Flags: ${reqFlags}]` : "\\r[VIP]";
        available = false;
      } else if (item.minLevel > 0 && playerLevel < item.minLevel) {
        status = `\\r[Lv.${item.minLevel}]`;
        available = false;
      } else if (
        item.limitGlobalRound > 0 &&
        (state.globalRoundBuys.get(item.key) || 0) >= item.limitGlobalRound
      ) {
        status = "\\d[SOLD OUT]";
        available = false;
      } else if (
        item.limitPerRound > 0 &&
        (state.playerRoundBuys.get(pKey) || 0) >= item.limitPerRound
      ) {
        status = "\\d[ROUND MAX]";
        available = false;
      } else if (
        item.limitPerMap > 0 &&
        (state.playerMapBuys.get(pKey) || 0) >= item.limitPerMap
      ) {
        status = "\\d[MAP MAX]";
        available = false;
      } else if (cd > 0) {
        status = `\\r[${Math.ceil(cd)}s]`;
        available = false;
      } else if (item.cost > 0 && balance < item.cost) {
        status = `\\r[${item.cost} ${currency}]`;
        available = false;
      } else if (item.cost > 0) {
        status = `\\y[${item.cost} ${currency}]`;
      } else {
        status = "\\y[FREE]";
      }

      if (available && item.adminFlags > 0) {
        const reqFlags = flagsBitsToString(item.adminFlags);
        if (reqFlags) status += ` \\y[Flags: ${reqFlags}]`;
      }

      const prefix = available ? "\\w" : "\\d";
      const descPart = item.desc ? ` \\d- ${item.desc}` : "";
      entries.push({
        id: item.key,
        label: `${prefix}${item.name} ${status}${extraText}${descPart}`,
        enabled: available,
      });
    }

    if (entries.length === 0) {
      p.chat(
        skillsOnly
          ? "^4[ReZE]^1 No active skills available for your team."
          : "^4[ReZE]^1 No shop items available for your team."
      );
      return false;
    }

    const title = skillsOnly
      ? `\\yReZE Active Skills \\w| \\y${balance} ${currency}`
      : `\\yReZE Shop \\w| \\y${balance} ${currency}`;

    showPaginatedMenu(
      p,
      title,
      entries,
      (pickedKey) => {
        buyItem(id, pickedKey, false);
      },
      page
    );
    return true;
  }

  function activateQuickSkill(id) {
    const p = reze.players.byId(id);
    if (!p || !p.alive) {
      if (p) p.chat("^4[ReZE]^1 You must be alive to use active skills.");
      return;
    }

    const eligible = state.items.filter(
      (item) => item.enabled && item.category === "skill" && playerMatchesTeam(id, item.team)
    );
    if (eligible.length === 0) {
      p.chat("^4[ReZE]^1 No active skills available for your team.");
    } else if (eligible.length === 1) {
      buyItem(id, eligible[0], false);
    } else {
      openSkillsMenu(id);
    }
  }

  return {
    openMenu,
    registerMainMenuAction,
    registerMainMenuItem,
    registerMoreMenuItem,
    openMainMenu,
    openShopMenu,
    openSkillsMenu,
    activateQuickSkill,
  };
}
