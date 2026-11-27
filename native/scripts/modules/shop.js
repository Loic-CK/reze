/**
 * ReZE Native — Extra Items Shop, Active Skills & Unified `M` Main Menu (`modules/shop.js`)
 *
 * Native implementation:
 *  - Unified `M` Main Menu (`reze_menu`, `/ze`, `/menu`, `/main`) showing Level, XP & Ammo Points
 *    with dynamic "Buy Guns" availability, Extra Items, Active Skills, Classes, Unstuck, HUD & Admin
 *  - Modular Extra Items & Active Skills registry with cascading JSON overrides (`items.json`)
 *  - Team/Role masks, cooldowns, per-player round/map caps, global round caps, atomic AP deduction
 *  - Paginated GoldSrc menus via `player.showMenu(...)` + chat shortcuts (`/buy <key>`, `/skill`, `/<alias>`)
 */
import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as classes from "./classes.js";
import * as director from "./director.js";
import * as econ from "./economy.js";
import * as profiles from "./profiles.js";

let initialized = false;

// Cached shop config
let shopEnabled = true;
let allowCountdown = true;
let allowActive = true;

// Registry
const items = []; // normalized item/skill specs
const byKey = new Map(); // lower key -> item
const byAlias = new Map(); // lower alias -> item
let overrides = {}; // lower key -> override object from items.json / core.json

// Usage & cooldown tracking
const nextUseTime = new Map(); // `${limitKey}:${key}` -> gameTime (limitKey = SteamID or `slot:<id>`)
const playerRoundBuys = new Map(); // `${limitKey}:${key}` -> count
const playerMapBuys = new Map(); // `${limitKey}:${key}` -> count
const globalRoundBuys = new Map(); // key -> count

// Optional providers wired by Phase B2 modules (`weapons.js`, `hud.js`, `admin.js`)
let canChooseGunsProvider = null;
let adminCheckerProvider = null;
let adminFlagsCheckerProvider = null; // (id, flagsBits) => bool — per-item admin flag gating
let rpgSpProvider = null; // (id) => available RPG SP — wired by the RPG addon (no circular import)
const menuActionHandlers = new Map(); // actionKey -> (playerId) => void

function stripQuotes(s) {
  const t = (s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function loadShopConfigAndOverrides() {
  shopEnabled = Boolean(cfg.get("shop.enabled", true));
  allowCountdown = Boolean(cfg.get("shop.allow_during_countdown", true));
  allowActive = Boolean(cfg.get("shop.allow_during_active", true));

  overrides = {};
  const ingest = (container) => {
    if (!container || typeof container !== "object") return;
    let src =
      container.overrides && typeof container.overrides === "object"
        ? container.overrides
        : container.items && typeof container.items === "object"
        ? container.items
        : container;
    // AMXX ParseOverridesFromJson (reze_shop.sma:313-348) also accepts ARRAY form with `key` field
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
        overrides[k.toLowerCase()] = { ...(overrides[k.toLowerCase()] || {}), ...v };
      }
    }
  };

  ingest(cfg.getDomain("items"));
  ingest(cfg.get("shop.items", null));
  ingest(cfg.get("shop.overrides", null));
  ingest(cfg.get("items", null));

  for (const item of items) {
    applyOverrideToItem(item);
  }
  rebuildAliasIndex();
}

function applyOverrideToItem(item) {
  item.name = item.defName;
  item.desc = item.defDesc;
  item.cost = item.defCost;
  item.cooldown = item.defCooldown;
  item.limitPerRound = item.defLimitPerRound;
  item.limitPerMap = item.defLimitPerMap;
  item.limitGlobalRound = item.defLimitGlobalRound;
  item.enabled = item.defEnabled;
  item.aliases = [...item.defAliases];

  const ov = overrides[item.key];
  if (!ov) return;

  if (typeof ov.name === "string" && ov.name) item.name = ov.name;
  if (typeof ov.desc === "string") item.desc = ov.desc;
  // AMXX accepts both `cost` and `price` (reze_shop.sma:377-383)
  if (typeof ov.cost === "number") item.cost = Math.max(0, Math.floor(ov.cost));
  else if (typeof ov.price === "number") item.cost = Math.max(0, Math.floor(ov.price));
  if (typeof ov.cooldown === "number") item.cooldown = Math.max(0, ov.cooldown);
  if (typeof ov.limit_per_round === "number") item.limitPerRound = Math.max(0, Math.floor(ov.limit_per_round));
  if (typeof ov.limit_per_map === "number") item.limitPerMap = Math.max(0, Math.floor(ov.limit_per_map));
  if (typeof ov.limit_global_round === "number") item.limitGlobalRound = Math.max(0, Math.floor(ov.limit_global_round));
  if (typeof ov.enabled === "boolean") item.enabled = ov.enabled;
  if (typeof ov.alias === "string" && ov.alias.trim()) {
    const a = ov.alias.trim().toLowerCase().replace(/^[/!]/, "");
    if (a && !item.aliases.includes(a)) item.aliases.push(a);
  }
}

function rebuildAliasIndex() {
  byAlias.clear();
  for (const item of items) {
    for (const alias of item.aliases) {
      byAlias.set(alias.toLowerCase(), item);
    }
  }
}

function normalizeTeamMask(team) {
  if (!team || team === "all" || team === "any") return "all";
  const t = String(team).toLowerCase();
  if (t === "human" || t === "humans") return "human";
  if (t === "zombie" || t === "zombies" || t === "any_zombie") return "zombie";
  if (t === "boss") return "boss";
  if (t === "first_zombie") return "first_zombie";
  return "all";
}

function playerMatchesTeam(id, teamMask) {
  if (teamMask === "all") return true;
  if (teamMask === "human") return core.isHuman(id);
  if (teamMask === "zombie") return core.isZombie(id);
  if (teamMask === "boss") return core.isBoss(id);
  if (teamMask === "first_zombie") return core.isFirstZombie(id);
  return false;
}

function isPlayerAdmin(id) {
  if (adminCheckerProvider) {
    return Boolean(adminCheckerProvider(id));
  }
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return false;
  const steamIds = cfg.get("admin.steamids", []);
  if (Array.isArray(steamIds) && steamIds.includes(p.authId)) {
    return true;
  }
  return false;
}

function flagsBitsToString(bits) {
  let s = "";
  for (let i = 0; i < 26; i++) {
    if (bits & (1 << i)) s += String.fromCharCode(97 + i);
  }
  return s;
}

function findItemByKeyOrAlias(query) {
  const q = String(query || "").trim().toLowerCase().replace(/^[/!]/, "");
  if (!q) return null;
  return byKey.get(q) || byAlias.get(q) || null;
}

// Cooldowns/limits are keyed by the persistent profile id when one is bound so
// they survive reconnects (including LAN players whose authId is STEAM_ID_LAN);
// otherwise by SteamID; bots/HLTV or not-yet-authorized players fall back to the
// entity slot.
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
  const until = nextUseTime.get(`${getPlayerLimitKey(playerId)}:${key}`) || 0;
  return Math.max(0, until - reze.server.gameTime);
}

function canChooseGuns(id) {
  const p = reze.players.byId(id);
  if (!p || !p.alive || !core.isHuman(id)) return false;
  if (canChooseGunsProvider) {
    return Boolean(canChooseGunsProvider(id));
  }
  return false;
}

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

// ============================================================================
// Purchase / Activation Engine
// ============================================================================

export function buyItem(playerId, keyOrItem, free = false) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return false;

  const item = typeof keyOrItem === "string" ? findItemByKeyOrAlias(keyOrItem) : keyOrItem;
  if (!item || !item.enabled) {
    p.chat("^4[ReZE]^1 That item is currently unavailable.");
    return false;
  }

  if (!shopEnabled) {
    p.chat("^4[ReZE]^1 The shop is currently disabled.");
    return false;
  }

  // AMXX BuyItemInternal (reze_shop.sma:972-1002): bFree=true skips ALL game-state
  // validation, including the per-mode shop gate (reze_is_mode_shop_allowed)
  if (!free) {
    const state = core.getState();
    if (state === core.State.ROUND_END || state === core.State.WAITING) {
      p.chat("^4[ReZE]^1 Shop is unavailable right now.");
      return false;
    }
    if (state === core.State.COUNTDOWN && !allowCountdown) {
      p.chat("^4[ReZE]^1 Shop purchases are disabled during countdown.");
      return false;
    }
    if (state === core.State.ACTIVE && !allowActive) {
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
  // AMXX per-item admin flag bitmask (reze_shop.sma:1017-1022)
  if (item.adminFlags > 0 && adminFlagsCheckerProvider) {
    if (!adminFlagsCheckerProvider(playerId, item.adminFlags)) {
      p.chat(`^4[ReZE]^1 ^3${item.name}^1 requires VIP/Admin access.`);
      return false;
    }
  }

  const gKey = item.key;
  const ownerKey = getPlayerLimitKey(playerId);
  const pKey = `${ownerKey}:${gKey}`;

  if (item.limitGlobalRound > 0 && (globalRoundBuys.get(gKey) || 0) >= item.limitGlobalRound) {
    p.chat(`^4[ReZE]^1 ^3${item.name}^1 is sold out for this round.`);
    return false;
  }
  if (item.limitPerRound > 0 && (playerRoundBuys.get(pKey) || 0) >= item.limitPerRound) {
    p.chat(`^4[ReZE]^1 You reached the per-round limit for ^3${item.name}^1.`);
    return false;
  }
  if (item.limitPerMap > 0 && (playerMapBuys.get(pKey) || 0) >= item.limitPerMap) {
    p.chat(`^4[ReZE]^1 You reached the per-map limit for ^3${item.name}^1.`);
    return false;
  }

  const cdLeft = getCooldownLeft(playerId, gKey);
  if (cdLeft > 0) {
    p.chat(`^4[ReZE]^1 ^3${item.name}^1 is on cooldown (^3${Math.ceil(cdLeft)}s^1 remaining).`);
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

  const finalCost = Math.max(0, Math.floor(preEv.cost));
  if (finalCost > 0 && !econ.canAfford(playerId, finalCost)) {
    p.chat(
      `^4[ReZE]^1 Not enough ^3${econ.getCurrencyName()}^1 (need ^3${finalCost}^1, have ^4${econ.getCredits(playerId)}^1).`
    );
    return false;
  }

  if (finalCost > 0 && !econ.takeCredits(playerId, finalCost, `shop:${item.key}`)) {
    return false;
  }

  if (item.cooldown > 0) {
    nextUseTime.set(pKey, reze.server.gameTime + item.cooldown);
  }
  playerRoundBuys.set(pKey, (playerRoundBuys.get(pKey) || 0) + 1);
  playerMapBuys.set(pKey, (playerMapBuys.get(pKey) || 0) + 1);
  globalRoundBuys.set(gKey, (globalRoundBuys.get(gKey) || 0) + 1);

  if (typeof item.onBuy === "function") {
    item.onBuy(playerId, finalCost);
  }
  core.emit("shop_buy_post", { playerId, item, key: item.key, cost: finalCost });
  return true;
}

// ============================================================================
// Public Registry & Menu Exports
// ============================================================================

export function registerItem(spec) {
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

  const entry = {
    key,
    category: spec.category === "skill" ? "skill" : String(spec.category || "item"),
    team: normalizeTeamMask(spec.team),
    adminOnly: Boolean(spec.adminOnly),
    adminFlags: typeof spec.adminFlags === "number" && Number.isFinite(spec.adminFlags) ? spec.adminFlags >>> 0 : 0,
    defName: String(spec.name || key),
    defDesc: String(spec.desc || ""),
    defCost: Math.max(0, Math.floor(Number(spec.cost ?? 0))),
    defCooldown: Math.max(0, Number(spec.cooldown ?? 0)),
    defLimitPerRound: Math.max(0, Math.floor(Number(spec.limitPerRound ?? spec.limit_per_round ?? 0))),
    defLimitPerMap: Math.max(0, Math.floor(Number(spec.limitPerMap ?? spec.limit_per_map ?? 0))),
    defLimitGlobalRound: Math.max(0, Math.floor(Number(spec.limitGlobalRound ?? spec.limit_global_round ?? 0))),
    defEnabled: spec.enabled !== false,
    defAliases,
    canBuy: typeof spec.canBuy === "function" ? spec.canBuy : null,
    onBuy: typeof spec.onBuy === "function" ? spec.onBuy : null,
    // Effective values (populated by applyOverrideToItem)
    name: "",
    desc: "",
    cost: 0,
    cooldown: 0,
    limitPerRound: 0,
    limitPerMap: 0,
    limitGlobalRound: 0,
    enabled: true,
    aliases: [],
  };

  applyOverrideToItem(entry);

  const existing = byKey.get(key);
  if (existing) {
    const idx = items.indexOf(existing);
    if (idx !== -1) items[idx] = entry;
  } else {
    items.push(entry);
  }
  byKey.set(key, entry);
  rebuildAliasIndex();
  return entry;
}

export function registerSkill(spec) {
  return registerItem({ ...spec, category: "skill" });
}

export function getItems() {
  return items.filter((i) => i.category !== "skill");
}

export function getSkills() {
  return items.filter((i) => i.category === "skill");
}

export function setCanChooseGunsProvider(fn) {
  canChooseGunsProvider = typeof fn === "function" ? fn : null;
}

export function setAdminChecker(fn) {
  adminCheckerProvider = typeof fn === "function" ? fn : null;
}

export function setAdminFlagsChecker(fn) {
  adminFlagsCheckerProvider = typeof fn === "function" ? fn : null;
}

export function setRpgSpProvider(fn) {
  rpgSpProvider = typeof fn === "function" ? fn : null;
}

// AMXX reze_shop.inc query natives (reze_shop.sma:1174-1330)
export function findItem(query) {
  return findItemByKeyOrAlias(query);
}

export function getItemCount() {
  return items.length;
}

export function getItemKey(itemIndex) {
  return itemIndex >= 0 && itemIndex < items.length ? items[itemIndex].key : "";
}

export function getItemName(itemIndex) {
  return itemIndex >= 0 && itemIndex < items.length ? items[itemIndex].name : "";
}

export function getItemCost(itemIndex) {
  return itemIndex >= 0 && itemIndex < items.length ? items[itemIndex].cost : 0;
}

export function setItemCost(itemIndex, newCost) {
  if (itemIndex < 0 || itemIndex >= items.length) return false;
  items[itemIndex].cost = Math.max(0, Math.floor(Number(newCost) || 0));
  return true;
}

export function setItemEnabled(itemIndex, enabled) {
  if (itemIndex < 0 || itemIndex >= items.length) return false;
  items[itemIndex].enabled = Boolean(enabled);
  return true;
}

export function isItemEnabled(itemIndex) {
  return itemIndex >= 0 && itemIndex < items.length ? items[itemIndex].enabled : false;
}

export { getCooldownLeft };

export function getPlayerPurchases(playerId, keyOrItem, perMap = false) {
  const item = typeof keyOrItem === "string" ? findItemByKeyOrAlias(keyOrItem) : keyOrItem;
  if (!item) return 0;
  const map = perMap ? playerMapBuys : playerRoundBuys;
  return map.get(`${getPlayerLimitKey(playerId)}:${item.key}`) || 0;
}

export function openMenu(id, category = "all") {
  const cat = String(category || "all").toLowerCase();
  if (cat === "skill" || cat === "skills") return openSkillsMenu(id);
  return openShopMenu(id);
}

export function registerMainMenuAction(actionKey, handler) {
  menuActionHandlers.set(String(actionKey), handler);
}

// Class hub — 3 items, always 1 single page.
function openClassesHub(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return false;

  p.showMenu(
    {
      title: "\\yReZE Classes",
      items: [
        { id: "human", label: "\\wHuman Class", enabled: true },
        { id: "zombie", label: "\\wZombie Class", enabled: true },
        { id: "back", label: "\\w<- Back to Main Menu", enabled: true },
      ],
      exitOption: true,
    },
    (_idx, itemId) => {
      if (itemId === "human") classes.openClassMenu(id, core.Team.HUMAN);
      else if (itemId === "zombie") classes.openClassMenu(id, core.Team.ZOMBIE);
      else if (itemId === "back") openMainMenu(id);
    }
  );
  return true;
}

// "More" hub — max 7 items, always 1 single page. With `includeUnstuck` the
// RPG bonuses  top entries merge into one item so the page never overflows.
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
    menuItems.push({ id: "bonustop", label: "\\wMy RPG Bonuses & Top (/bonuses)", enabled: true });
  } else {
    menuItems.push({ id: "bonuses", label: "\\wMy RPG Bonuses (/bonuses)", enabled: true });
    menuItems.push({ id: "top", label: "\\wTop Players (/top)", enabled: true });
  }
  menuItems.push({ id: "help", label: "\\wHelp & Commands (/help)", enabled: true });
  menuItems.push({ id: "back", label: "\\w<- Back to Main Menu", enabled: true });

  p.showMenu(
    {
      title: "\\yReZE Team, Prefs & More",
      items: menuItems,
      exitOption: true,
    },
    (_idx, itemId) => {
      switch (itemId) {
        case "unstuck":
          director.tryUnstuck(id);
          break;
        case "leader":
          core.emit("open_leader_menu", { playerId: id });
          break;
        case "prefs": {
          const fn = menuActionHandlers.get("hud");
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

export function openMainMenu(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return false;

  const currency = econ.getCurrencyName();
  const balance = econ.getCredits(id);
  const level = econ.getLevel(id);
  const xp = econ.getXp(id);
  const nextXp = econ.getNextLevelXp(id);

  const title = `\\yReZE Main Menu\\n\\wLevel \\y${level} \\d(XP: ${xp}/${nextXp}) \\w| \\y${balance} ${currency}`;

  // Buy Guns slot: disabled for dead/zombies; enabled to pick while the player
  // can still choose — and enabled as an Auto-Rebuy toggle once weapons are locked.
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

  const sp = rpgSpProvider ? Math.max(0, Number(rpgSpProvider(id)) || 0) : 0;
  const rpgLabel = sp > 0 ? `\\yRPG Skill Tree \\y[${sp} SP]` : "\\yRPG Skill Tree & Profile";

  // Exactly 7 items => 1 single GoldSrc page (7 items/page), Extra Items on Page 1 slot 2.
  const admin = isPlayerAdmin(id);
  const menuItems = [
    { id: "guns", label: gunsLabel, enabled: gunsEnabled },
    { id: "shop", label: "\\wExtra Items (/shop)", enabled: true },
    { id: "skills", label: "\\wActive Skills (/skills)", enabled: true },
    { id: "classes", label: "\\wClasses (/class)", enabled: true },
    { id: "rpg", label: rpgLabel, enabled: true },
  ];
  if (admin) {
    menuItems.push({ id: "more", label: "\\wTeam, Prefs & Unstuck", enabled: true });
    menuItems.push({ id: "admin", label: "\\yAdmin Panel (/zeadmin)", enabled: true });
  } else {
    menuItems.push({ id: "unstuck", label: "\\wUnstuck (/unstuck)", enabled: true });
    menuItems.push({ id: "more", label: "\\wTeam, Prefs & More", enabled: true });
  }

  p.showMenu(
    {
      title,
      items: menuItems,
      exitOption: true,
    },
    (_idx, action) => {
      switch (action) {
        case "guns": {
          // Enabled either to pick guns or (already equipped) to toggle Auto-Rebuy
          const fn = menuActionHandlers.get("guns");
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
          openClassesHub(id);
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
          const fn = menuActionHandlers.get("admin");
          if (fn) fn(id);
          else core.emit("open_admin_menu", { playerId: id });
          break;
        }
      }
    }
  );
  return true;
}

export function openShopMenu(id, page = 0) {
  return openCatalogMenu(id, false, page);
}

export function openSkillsMenu(id, page = 0) {
  return openCatalogMenu(id, true, page);
}

function openCatalogMenu(id, skillsOnly, page = 0) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return false;

  if (!shopEnabled) {
    p.chat("^4[ReZE]^1 The shop is currently disabled.");
    return false;
  }
  if (!p.alive) {
    p.chat("^4[ReZE]^1 You must be alive to open the shop.");
    return false;
  }

  const currency = econ.getCurrencyName();
  const balance = econ.getCredits(id);
  const pool = items.filter((item) => {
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

  const entries = pool.map((item) => {
    const pKey = `${getPlayerLimitKey(id)}:${item.key}`;
    const cd = getCooldownLeft(id, item.key);
    let status = "";
    let available = true;

    if (item.adminOnly && !isPlayerAdmin(id)) {
      status = "\\r[VIP]";
      available = false;
    } else if (
      item.adminFlags > 0 &&
      adminFlagsCheckerProvider &&
      !adminFlagsCheckerProvider(id, item.adminFlags)
    ) {
      const reqFlags = flagsBitsToString(item.adminFlags);
      status = reqFlags ? `\\r[Flags: ${reqFlags}]` : "\\r[VIP]";
      available = false;
    } else if (item.limitGlobalRound > 0 && (globalRoundBuys.get(item.key) || 0) >= item.limitGlobalRound) {
      status = "\\d[SOLD OUT]";
      available = false;
    } else if (item.limitPerRound > 0 && (playerRoundBuys.get(pKey) || 0) >= item.limitPerRound) {
      status = "\\d[ROUND MAX]";
      available = false;
    } else if (item.limitPerMap > 0 && (playerMapBuys.get(pKey) || 0) >= item.limitPerMap) {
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

    // Keep the flag requirement visible even when the player is allowed to buy
    if (available && item.adminFlags > 0) {
      const reqFlags = flagsBitsToString(item.adminFlags);
      if (reqFlags) status += ` \\y[Flags: ${reqFlags}]`;
    }

    const prefix = available ? "\\w" : "\\d";
    const descPart = item.desc ? ` \\d- ${item.desc}` : "";
    return {
      id: item.key,
      label: `${prefix}${item.name} ${status}${descPart}`,
      enabled: available,
    };
  });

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

  const eligible = items.filter(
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

export function initShop() {
  if (initialized) return;
  initialized = true;

  loadShopConfigAndOverrides();

  cfg.onReload(() => {
    loadShopConfigAndOverrides();
  });

  core.on("round_start", () => {
    playerRoundBuys.clear();
    globalRoundBuys.clear();
  });

  // Per-map SteamID-keyed cooldowns/limits reset cleanly on map change
  reze.on("map_start", () => {
    nextUseTime.clear();
    playerRoundBuys.clear();
    playerMapBuys.clear();
    globalRoundBuys.clear();
  });

  // Wire M (`chooseteam`) / `open_main_menu` events emitted by Core
  if (typeof core.setOpenMainMenuHandler === "function") {
    core.setOpenMainMenuHandler((id) => openMainMenu(id));
  }
  core.on("open_main_menu", (ev) => {
    if (ev && ev.playerId) openMainMenu(ev.playerId);
  });

  reze.on("player_disconnect", (ev) => {
    // Only drop slot-keyed (bot/HLTV/pending-auth) entries; SteamID-keyed
    // cooldowns and per-round/per-map purchase counts survive reconnects.
    const prefix = `slot:${ev.playerId}:`;
    for (const k of nextUseTime.keys()) {
      if (k.startsWith(prefix)) nextUseTime.delete(k);
    }
    for (const k of playerRoundBuys.keys()) {
      if (k.startsWith(prefix)) playerRoundBuys.delete(k);
    }
    for (const k of playerMapBuys.keys()) {
      if (k.startsWith(prefix)) playerMapBuys.delete(k);
    }
  });

  reze.on("client_command", (ev) => {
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
          ev.player.chat(`^4[ReZE]^1 Unknown shop item: ^3${arg}^1. Type ^4/shop^1 to browse.`);
        }
      }
      ev.cancel();
      return;
    }

    // Direct chat alias shortcut (e.g. /armor, /jb, /madness, /leap)
    if (!arg) {
      const direct = findItemByKeyOrAlias(word);
      if (direct) {
        buyItem(pid, direct, false);
        ev.cancel();
      }
    }
  });
}
