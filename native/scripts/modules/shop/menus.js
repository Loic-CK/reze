import { flagsBitsToString } from "./player.js";

export function createShopMenus({
  reze,
  core,
  i18n = null,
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
  const tr = (target, key, vars) => (i18n ? i18n.t(target, key, vars) : key);
  const trOpt = (target, key, fallback) => {
    if (!i18n) return fallback;
    const v = i18n.t(target, key);
    return v === key ? fallback : v;
  };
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
    const key = String(actionKey);
    state.menuActionHandlers.set(key, handler);
    return () => {
      if (state.menuActionHandlers.get(key) === handler) state.menuActionHandlers.delete(key);
    };
  }

  function registerCustomMenuItem(targetList, spec) {
    if (!spec || typeof spec !== "object") {
      throw new TypeError("Menu item spec must be an object");
    }
    const id = String(spec.id || "").trim();
    const label = typeof spec.label === "function" ? spec.label : String(spec.label || "").trim();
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

      const resolvedLabel =
        typeof entry.label === "function" ? String(entry.label(playerId) || "") : entry.label;
      menuItems.push({
        id: `custom:${entry.id}`,
        label: resolvedLabel,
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
      menuItems.push({ id: "unstuck", label: tr(id, "shop.item_unstuck"), enabled: true });
    }
    menuItems.push({ id: "leader", label: tr(id, "shop.more_leader"), enabled: true });
    menuItems.push({ id: "prefs", label: tr(id, "shop.more_prefs"), enabled: true });
    if (!i18n || i18n.isPlayerOverrideAllowed()) {
      menuItems.push({ id: "lang", label: tr(id, "shop.more_lang"), enabled: true });
    }
    menuItems.push({ id: "mapvote", label: tr(id, "shop.more_mapvote"), enabled: true });
    if (includeUnstuck) {
      menuItems.push({
        id: "bonustop",
        label: tr(id, "shop.more_bonustop"),
        enabled: true,
      });
    } else {
      menuItems.push({ id: "bonuses", label: tr(id, "shop.more_bonuses"), enabled: true });
      menuItems.push({ id: "top", label: tr(id, "shop.more_top"), enabled: true });
    }
    appendCustomMenuItems(menuItems, state.customMoreMenuItems, id);
    menuItems.push({ id: "help", label: tr(id, "shop.more_help"), enabled: true });
    menuItems.push({ id: "back", label: tr(id, "shop.more_back"), enabled: true });

    p.showMenu(
      {
        title: tr(id, "shop.more_title"),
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
          case "lang":
            if (i18n) i18n.openLangMenu(id);
            else core.emit("open_lang_menu", { playerId: id });
            break;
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

    const title = tr(id, "shop.main_title", { level, xp, nextXp, balance, currency });

    let gunsLabel;
    let gunsEnabled;
    if (!p.alive) {
      gunsLabel = tr(id, "shop.guns_dead");
      gunsEnabled = false;
    } else if (!core.isHuman(id)) {
      gunsLabel = tr(id, "shop.guns_zombie");
      gunsEnabled = false;
    } else if (canChooseGuns(id)) {
      gunsLabel = tr(id, "shop.guns_buy");
      gunsEnabled = true;
    } else {
      gunsLabel = tr(id, "shop.guns_rebuy");
      gunsEnabled = true;
    }

    const rpgSpProvider = state.rpgSpProvider;
    const sp = rpgSpProvider ? Math.max(0, Number(rpgSpProvider(id)) || 0) : 0;
    const rpgLabel =
      sp > 0 ? tr(id, "shop.rpg_with_sp", { sp }) : tr(id, "shop.rpg_default");

    const admin = isPlayerAdmin(id);
    const menuItems = [
      { id: "guns", label: gunsLabel, enabled: gunsEnabled },
      { id: "shop", label: tr(id, "shop.item_shop"), enabled: true },
      { id: "skills", label: tr(id, "shop.item_skills"), enabled: true },
      { id: "classes", label: tr(id, "shop.item_classes"), enabled: true },
      { id: "rpg", label: rpgLabel, enabled: true },
    ];
    if (admin) {
      menuItems.push({ id: "more", label: tr(id, "shop.item_more_admin"), enabled: true });
      menuItems.push({ id: "admin", label: tr(id, "shop.item_admin"), enabled: true });
    } else {
      menuItems.push({ id: "unstuck", label: tr(id, "shop.item_unstuck"), enabled: true });
      menuItems.push({ id: "more", label: tr(id, "shop.item_more"), enabled: true });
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
      p.chat(tr(id, "shop.disabled"));
      return false;
    }
    if (!p.alive) {
      p.chat(tr(id, "shop.alive_required"));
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
      p.chat(tr(id, skillsOnly ? "shop.no_skills" : "shop.no_items"));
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
        status = tr(id, "shop.tag_vip");
        available = false;
      } else if (item.adminFlags > 0 && !passesAdminFlags(id, item.adminFlags)) {
        const reqFlags = flagsBitsToString(item.adminFlags);
        status = reqFlags ? tr(id, "shop.tag_flags", { flags: reqFlags }) : tr(id, "shop.tag_vip");
        available = false;
      } else if (item.minLevel > 0 && playerLevel < item.minLevel) {
        status = tr(id, "shop.tag_level", { level: item.minLevel });
        available = false;
      } else if (
        item.limitGlobalRound > 0 &&
        (state.globalRoundBuys.get(item.key) || 0) >= item.limitGlobalRound
      ) {
        status = tr(id, "shop.tag_sold_out");
        available = false;
      } else if (
        item.limitPerRound > 0 &&
        (state.playerRoundBuys.get(pKey) || 0) >= item.limitPerRound
      ) {
        status = tr(id, "shop.tag_round_max");
        available = false;
      } else if (
        item.limitPerMap > 0 &&
        (state.playerMapBuys.get(pKey) || 0) >= item.limitPerMap
      ) {
        status = tr(id, "shop.tag_map_max");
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
        status = tr(id, "shop.tag_free");
      }

      if (available && item.adminFlags > 0) {
        const reqFlags = flagsBitsToString(item.adminFlags);
        if (reqFlags) status += ` ${tr(id, "shop.tag_flags_ok", { flags: reqFlags })}`;
      }

      // SendMenuPage already prefixes enabled items with \rN. \w and disabled
      // items with \dN. , so omit redundant leading color codes and verbose
      // descriptions to keep paginated ShowMenu payloads well under 512 bytes.
      const locName = trOpt(id, `shop_items.${item.key}_name`, item.name);
      entries.push({
        id: item.key,
        label: `${locName} ${status}${extraText}`,
        enabled: available,
      });
    }

    if (entries.length === 0) {
      p.chat(tr(id, skillsOnly ? "shop.no_skills" : "shop.no_items"));
      return false;
    }

    const title = tr(id, skillsOnly ? "shop.title_skills" : "shop.title_shop", { balance, currency });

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
      if (p) p.chat(tr(id, "shop.alive_skills_required"));
      return;
    }

    const eligible = state.items.filter(
      (item) => item.enabled && item.category === "skill" && playerMatchesTeam(id, item.team)
    );
    if (eligible.length === 0) {
      p.chat(tr(id, "shop.no_skills"));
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
