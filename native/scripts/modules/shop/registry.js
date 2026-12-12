import { parseFlagsString } from "../../core/utils.js";

export function normalizeTeamMask(team) {
  if (!team || team === "all" || team === "any") return "all";
  const t = String(team).toLowerCase();
  if (t === "human" || t === "humans") return "human";
  if (t === "zombie" || t === "zombies" || t === "any_zombie") return "zombie";
  if (t === "boss") return "boss";
  if (t === "first_zombie") return "first_zombie";
  return "all";
}

export function createShopRegistry({ cfg, state }) {
  function applyOverrideToItem(item) {
    item.name = item.defName;
    item.desc = item.defDesc;
    item.cost = item.defCost;
    item.cooldown = item.defCooldown;
    item.limitPerRound = item.defLimitPerRound;
    item.limitPerMap = item.defLimitPerMap;
    item.limitGlobalRound = item.defLimitGlobalRound;
    item.minLevel = item.defMinLevel || 0;
    item.enabled = item.defEnabled;
    item.aliases = [...item.defAliases];

    const ov = state.overrides[item.key];
    if (!ov) return;

    if (typeof ov.name === "string" && ov.name) item.name = ov.name;
    if (typeof ov.desc === "string") item.desc = ov.desc;
    if (typeof ov.cost === "number" && Number.isFinite(ov.cost)) item.cost = Math.max(0, Math.floor(ov.cost));
    else if (typeof ov.price === "number" && Number.isFinite(ov.price)) item.cost = Math.max(0, Math.floor(ov.price));
    if (typeof ov.cooldown === "number") item.cooldown = Math.max(0, ov.cooldown);
    if (typeof ov.limit_per_round === "number") item.limitPerRound = Math.max(0, Math.floor(ov.limit_per_round));
    if (typeof ov.limit_per_map === "number") item.limitPerMap = Math.max(0, Math.floor(ov.limit_per_map));
    if (typeof ov.limit_global_round === "number") {
      item.limitGlobalRound = Math.max(0, Math.floor(ov.limit_global_round));
    }
    if (typeof ov.enabled === "boolean") item.enabled = ov.enabled;
    if (typeof ov.alias === "string" && ov.alias.trim()) {
      const a = ov.alias.trim().toLowerCase().replace(/^[/!]/, "");
      if (a && !item.aliases.includes(a)) item.aliases.push(a);
    }
  }

  function rebuildAliasIndex() {
    state.byAlias.clear();
    for (const item of state.items) {
      for (const alias of item.aliases) {
        state.byAlias.set(alias.toLowerCase(), item);
      }
    }
  }

  function loadShopConfigAndOverrides() {
    state.shopEnabled = Boolean(cfg.get("shop.enabled", true));
    state.allowCountdown = Boolean(cfg.get("shop.allow_during_countdown", true));
    state.allowActive = Boolean(cfg.get("shop.allow_during_active", true));

    state.overrides = {};
    const ingest = (container) => {
      if (!container || typeof container !== "object") return;
      let src =
        container.overrides && typeof container.overrides === "object"
          ? container.overrides
          : container.items && typeof container.items === "object"
          ? container.items
          : container;
      if (Array.isArray(src)) {
        const asMap = {};
        for (const entry of src) {
          if (entry && typeof entry === "object" && entry.key) {
            asMap[String(entry.key).toLowerCase()] = entry;
          }
        }
        src = asMap;
      }
      for (const [k, v] of Object.entries(src)) {
        if (v && typeof v === "object") {
          state.overrides[k.toLowerCase()] = {
            ...(state.overrides[k.toLowerCase()] || {}),
            ...v,
          };
        }
      }
    };

    ingest(cfg.getDomain("items"));
    ingest(cfg.get("shop.items", null));
    ingest(cfg.get("shop.overrides", null));
    ingest(cfg.get("items", null));

    for (const item of state.items) {
      applyOverrideToItem(item);
    }
    rebuildAliasIndex();
  }

  function findItemByKeyOrAlias(query) {
    const q = String(query || "").trim().toLowerCase().replace(/^[/!]/, "");
    if (!q) return null;
    return state.byKey.get(q) || state.byAlias.get(q) || null;
  }

  function registerItem(spec) {
    if (!spec || !spec.key) {
      throw new Error("shop.registerItem requires a non-empty `key`");
    }
    const key = String(spec.key).trim().toLowerCase();
    const defAliases = [];
    if (typeof spec.alias === "string" && spec.alias.trim()) {
      defAliases.push(spec.alias.trim().toLowerCase().replace(/^[/!]/, ""));
    }
    if (Array.isArray(spec.aliases)) {
      for (const a of spec.aliases) {
        const clean = String(a).trim().toLowerCase().replace(/^[/!]/, "");
        if (clean && !defAliases.includes(clean)) defAliases.push(clean);
      }
    }

    const rawCost = Number(spec.cost ?? 0);
    const entry = {
      key,
      category: spec.category === "skill" ? "skill" : String(spec.category || "item"),
      team: normalizeTeamMask(spec.team),
      adminOnly: Boolean(spec.adminOnly),
      // Accept BOTH a numeric bitmask and a flag string (e.g. "t") so modders
      // following reze-sdk.d.ts do not silently bypass VIP/admin gating
      adminFlags: parseFlagsString(spec.adminFlags),
      defName: String(spec.name || key),
      defDesc: String(spec.desc || ""),
      defCost: Number.isFinite(rawCost) ? Math.max(0, Math.floor(rawCost)) : 0,
      defCooldown: Math.max(0, Number(spec.cooldown ?? 0)),
      defLimitPerRound: Math.max(
        0,
        Math.floor(Number(spec.limitPerRound ?? spec.limit_per_round ?? 0))
      ),
      defLimitPerMap: Math.max(
        0,
        Math.floor(Number(spec.limitPerMap ?? spec.limit_per_map ?? 0))
      ),
      defLimitGlobalRound: Math.max(
        0,
        Math.floor(Number(spec.limitGlobalRound ?? spec.limit_global_round ?? 0))
      ),
      defMinLevel: Math.max(0, Math.floor(Number(spec.minLevel ?? spec.min_level ?? 0))),
      defEnabled: spec.enabled !== false,
      defAliases,
      canBuy: typeof spec.canBuy === "function" ? spec.canBuy : null,
      onBuy: typeof spec.onBuy === "function" ? spec.onBuy : null,
      menuState: typeof spec.menuState === "function" ? spec.menuState : null,
      name: "",
      desc: "",
      cost: 0,
      cooldown: 0,
      limitPerRound: 0,
      limitPerMap: 0,
      limitGlobalRound: 0,
      minLevel: 0,
      enabled: true,
      aliases: [],
    };

    applyOverrideToItem(entry);

    const existing = state.byKey.get(key);
    if (existing) {
      const idx = state.items.indexOf(existing);
      if (idx !== -1) state.items[idx] = entry;
    } else {
      state.items.push(entry);
    }
    state.byKey.set(key, entry);
    rebuildAliasIndex();
    return entry;
  }

  function registerSkill(spec) {
    return registerItem({ ...spec, category: "skill" });
  }

  function getItems() {
    return state.items.filter((i) => i.category !== "skill");
  }

  function getSkills() {
    return state.items.filter((i) => i.category === "skill");
  }

  function findItem(query) {
    return findItemByKeyOrAlias(query);
  }

  function getItemCount() {
    return state.items.length;
  }

  function getItemKey(itemIndex) {
    return itemIndex >= 0 && itemIndex < state.items.length ? state.items[itemIndex].key : "";
  }

  function getItemName(itemIndex) {
    return itemIndex >= 0 && itemIndex < state.items.length ? state.items[itemIndex].name : "";
  }

  function getItemCost(itemIndex) {
    return itemIndex >= 0 && itemIndex < state.items.length ? state.items[itemIndex].cost : 0;
  }

  function setItemCost(itemIndex, newCost) {
    if (itemIndex < 0 || itemIndex >= state.items.length) return false;
    state.items[itemIndex].cost = Math.max(0, Math.floor(Number(newCost) || 0));
    return true;
  }

  function setItemEnabled(itemIndex, enabled) {
    if (itemIndex < 0 || itemIndex >= state.items.length) return false;
    state.items[itemIndex].enabled = Boolean(enabled);
    return true;
  }

  function isItemEnabled(itemIndex) {
    return itemIndex >= 0 && itemIndex < state.items.length
      ? state.items[itemIndex].enabled
      : false;
  }

  function updateItemMeta(key, patch) {
    const item = state.byKey.get(String(key || "").trim().toLowerCase());
    if (!item || !patch || typeof patch !== "object") return false;
    if (typeof patch.name === "string" && patch.name) {
      item.defName = patch.name;
      item.name = patch.name;
    }
    if (typeof patch.cost === "number" && Number.isFinite(patch.cost)) {
      item.defCost = Math.max(0, Math.floor(patch.cost));
      item.cost = item.defCost;
    }
    if (typeof patch.limitPerRound === "number" && Number.isFinite(patch.limitPerRound)) {
      item.defLimitPerRound = Math.max(0, Math.floor(patch.limitPerRound));
      item.limitPerRound = item.defLimitPerRound;
    }
    if (typeof patch.limitGlobalRound === "number" && Number.isFinite(patch.limitGlobalRound)) {
      item.defLimitGlobalRound = Math.max(0, Math.floor(patch.limitGlobalRound));
      item.limitGlobalRound = item.defLimitGlobalRound;
    }
    if (typeof patch.minLevel === "number" && Number.isFinite(patch.minLevel)) {
      item.defMinLevel = Math.max(0, Math.floor(patch.minLevel));
      item.minLevel = item.defMinLevel;
    }
    if (typeof patch.adminFlags === "number" && Number.isFinite(patch.adminFlags)) {
      item.adminFlags = patch.adminFlags >>> 0;
    }
    return true;
  }

  return {
    loadShopConfigAndOverrides,
    findItemByKeyOrAlias,
    registerItem,
    registerSkill,
    getItems,
    getSkills,
    findItem,
    getItemCount,
    getItemKey,
    getItemName,
    getItemCost,
    setItemCost,
    setItemEnabled,
    isItemEnabled,
    updateItemMeta,
  };
}
