/**
 * ReZE Native — Human Weapon Loadout Addon (`addons/weapons.js`)
 *
 * Native implementation:
 * - Loads primary & secondary presets from `weapons.json` (with safe fallbacks)
 * - Reload-only infinite reserve backpack ammo (`infinite_bpammo: true`, `infinite_clip: false`)
 * - Zero phantom first-spawn "Previous" loadout (only shown after player actually picks once)
 * - Integrates with Unified `M` Main Menu (`shop.setCanChooseGunsProvider` + `"guns"` action)
 * - Grants EXACTLY 1 Fire (`weapon_hegrenade` -> "napalm") + 1 Frost (`weapon_flashbang` -> "frost")
 *   right after choosing guns (manual pick, previous loadout, auto-rebuy, or bot auto-equip)
 */

import { createSubscriptions } from "../core/lifecycle.js";
import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as i18n from "../core/i18n.js";
import { CSW_FLASHBANG, CSW_HEGRENADE, CSW_P228 } from "../core/constants.js";
import * as combat from "../modules/combat.js";
import * as shop from "../modules/shop.js";
import { clearCustomWeaponSlot } from "./custom_weapons/registry.js";
import { getPlayerMateria } from "./materia/instance.js";

const GRENADE_SLOT = 4;
const PRIMARY_SLOT = 1;
const SECONDARY_SLOT = 2;

const MATERIA_PISTOL = "weapon_p228";

const FALLBACK_WEAPON_IDS = Object.freeze({
  weapon_p228: 1,
  weapon_scout: 3,
  weapon_hegrenade: 4,
  weapon_xm1014: 5,
  weapon_mac10: 7,
  weapon_aug: 8,
  weapon_smokegrenade: 9,
  weapon_elite: 10,
  weapon_fiveseven: 11,
  weapon_ump45: 12,
  weapon_sg550: 13,
  weapon_galil: 14,
  weapon_famas: 15,
  weapon_usp: 16,
  weapon_glock18: 17,
  weapon_awp: 18,
  weapon_mp5navy: 19,
  weapon_m249: 20,
  weapon_m3: 21,
  weapon_m4a1: 22,
  weapon_tmp: 23,
  weapon_g3sg1: 24,
  weapon_flashbang: 25,
  weapon_deagle: 26,
  weapon_sg552: 27,
  weapon_ak47: 28,
  weapon_knife: 29,
  weapon_p90: 30,
});

function resolveWeaponId(classname) {
  if (!classname) return 0;
  const nativeId = reze.entities.getWeaponIdByName(classname);
  if (nativeId > 0) return nativeId;
  return FALLBACK_WEAPON_IDS[String(classname).toLowerCase()] || 0;
}

const FALLBACK_PRIMARIES = [
  { key: "p90", name: "FN P90", weapon: "weapon_p90", bpammo: 200 },
  { key: "m4a1", name: "M4A1 Carbine", weapon: "weapon_m4a1", bpammo: 180 },
  { key: "ak47", name: "AK-47", weapon: "weapon_ak47", bpammo: 180 },
  { key: "mp5", name: "MP5 Navy", weapon: "weapon_mp5navy", bpammo: 180 },
  { key: "m249", name: "M249 SAW", weapon: "weapon_m249", bpammo: 200 },
  { key: "xm1014", name: "XM1014 Auto-Shotgun", weapon: "weapon_xm1014", bpammo: 64 },
  { key: "m3", name: "M3 Pump Shotgun", weapon: "weapon_m3", bpammo: 64 },
];

const FALLBACK_SECONDARIES = [
  { key: "deagle", name: "Desert Eagle .50", weapon: "weapon_deagle", bpammo: 70 },
  { key: "usp", name: "USP .45", weapon: "weapon_usp", bpammo: 100 },
  { key: "glock18", name: "Glock 18C", weapon: "weapon_glock18", bpammo: 120 },
  { key: "fiveseven", name: "FN Five-SeveN", weapon: "weapon_fiveseven", bpammo: 100 },
  { key: "elite", name: "Dual Berettas", weapon: "weapon_elite", bpammo: 120 },
];

let initialized = false;
let primaries = [];
let secondaries = [];
let botLoadoutProvider = null;

/**
 * Set the callback used to supply bot primary/secondary preference-key arrays.
 * Passing a non-function clears the provider and restores random loadouts.
 */
export function setBotLoadoutProvider(fn) {
  botLoadoutProvider = typeof fn === "function" ? fn : null;
}

function findWeaponIndexByKeys(list, preferredKeys) {
  if (!Array.isArray(preferredKeys) || preferredKeys.length === 0 || list.length === 0) {
    return -1;
  }
  const candidates = [];
  for (const rawKey of preferredKeys) {
    const k = String(rawKey || "").trim().toLowerCase();
    if (!k) continue;
    const idx = list.findIndex((w) => String(w.key || "").toLowerCase() === k);
    if (idx >= 0) candidates.push(idx);
  }
  if (candidates.length === 0) return -1;
  return candidates[Math.floor(Math.random() * candidates.length)];
}

/**
 * Choose one configured primary and secondary for a bot, preferring supplied
 * valid keys and falling back to random catalog entries. Returns equip success.
 */
export function equipBotLoadout(id, primaryKeys = null, secondaryKeys = null) {
  let pIdx = findWeaponIndexByKeys(primaries, primaryKeys);
  if (pIdx < 0) pIdx = Math.floor(Math.random() * Math.max(1, primaries.length));
  let sIdx = findWeaponIndexByKeys(secondaries, secondaryKeys);
  if (sIdx < 0) sIdx = Math.floor(Math.random() * Math.max(1, secondaries.length));
  return equipLoadout(id, pIdx, sIdx);
}

function equipBotFromProvider(id) {
  if (botLoadoutProvider) {
    const pref = botLoadoutProvider(id);
    if (pref && typeof pref === "object") {
      return equipBotLoadout(id, pref.primaryKeys, pref.secondaryKeys);
    }
  }
  return equipBotLoadout(id);
}

// Cached config
let infiniteBpAmmo = true;
let infiniteClip = false;
let autoOpenMenu = true;
let oneEquipPerRound = true;

// Per-player state (1..32)
const savedPrimary = new Int32Array(33).fill(-1);
const savedSecondary = new Int32Array(33).fill(-1);
const pendingPrimary = new Int32Array(33).fill(-1);
const hasSelectedOnce = new Uint8Array(33);
const autoRebuy = new Uint8Array(33);
const equippedThisRound = new Uint8Array(33);
const spawnMenuTimers = new Int32Array(33);

function cancelSpawnMenuTimer(id) {
  if (id < 1 || id > 32) return;
  const tid = spawnMenuTimers[id];
  if (tid > 0) {
    reze.clearTimer(tid);
    spawnMenuTimers[id] = 0;
  }
}

function loadWeaponsConfig() {
  const dom = cfg.getDomain("weapons") || {};
  infiniteBpAmmo = Boolean(cfg.get("weapons.infinite_bpammo", dom.infinite_bpammo ?? true));
  infiniteClip = Boolean(cfg.get("weapons.infinite_clip", dom.infinite_clip ?? false));
  autoOpenMenu = Boolean(cfg.get("weapons.auto_open_menu", dom.auto_open_menu ?? true));
  oneEquipPerRound = Boolean(cfg.get("weapons.one_equip_per_round", dom.one_equip_per_round ?? true));

  // AMXX also tolerates nested "loadout.primary" / "loadout.secondary" schema (reze_addon_weapons.sma:590-601)
  const loadout = dom.loadout && typeof dom.loadout === "object" ? dom.loadout : null;
  const rawPrim = Array.isArray(dom.primary)
    ? dom.primary
    : Array.isArray(dom.primaries)
      ? dom.primaries
      : loadout && Array.isArray(loadout.primary)
        ? loadout.primary
        : null;
  const rawSec = Array.isArray(dom.secondary)
    ? dom.secondary
    : Array.isArray(dom.secondaries)
      ? dom.secondaries
      : loadout && Array.isArray(loadout.secondary)
        ? loadout.secondary
        : null;

  // AMXX accepts `classname` / `weapon` / `entity` as the weapon key (reze_addon_weapons.sma:582-644)
  const norm = (w, defAmmo) => {
    if (!w) return null;
    const weapon = String(w.weapon || w.classname || w.entity || "").trim();
    if (!weapon) return null;
    return {
      key: String(w.key || weapon),
      name: String(w.name || weapon),
      weapon,
      bpammo: Math.max(0, Number(w.bpammo ?? defAmmo)),
    };
  };

  primaries = (rawPrim && rawPrim.length > 0 ? rawPrim.map((w) => norm(w, 180)) : FALLBACK_PRIMARIES.map((w) => norm(w, 180))).filter(Boolean);
  secondaries = (rawSec && rawSec.length > 0 ? rawSec.map((w) => norm(w, 100)) : FALLBACK_SECONDARIES.map((w) => norm(w, 100))).filter(Boolean);
}

function resetPlayer(id) {
  savedPrimary[id] = -1;
  savedSecondary[id] = -1;
  pendingPrimary[id] = -1;
  hasSelectedOnce[id] = 0;
  autoRebuy[id] = 0;
  equippedThisRound[id] = 0;
}

function giveWeaponWithAmmo(p, entry) {
  if (!entry || !entry.weapon) return;
  p.giveItem(entry.weapon, reze.GiveType.Replace);
  const wid = resolveWeaponId(entry.weapon);
  if (wid > 0) {
    // AMXX sets bpammo to EXACTLY the preset value (reze_addon_weapons.sma:485,495)
    p.setBpAmmo(wid, Math.max(0, Math.floor(entry.bpammo)));
  }
}

function equipWeaponSlots(id, primaryIdx, secondaryIdx) {
  const p = reze.players.byId(id);
  if (!p || !p.alive || !core.isHuman(id)) return false;

  const pEntry = primaries[primaryIdx] || primaries[0];
  const sEntry = secondaries[secondaryIdx] || secondaries[0];
  if (!pEntry || !sEntry) return false;

  // Only an actual Materia carrier keeps its (0-ammo) cast pistol across re-equip
  const hadMateriaPistol = getPlayerMateria(id) !== null;
  p.removeSlot(PRIMARY_SLOT, true);
  p.removeSlot(SECONDARY_SLOT, true);
  // Custom weapon stats must not leak onto the vanilla guns re-equipped here
  clearCustomWeaponSlot(id, resolveWeaponId(pEntry.weapon));
  clearCustomWeaponSlot(id, resolveWeaponId(sEntry.weapon));
  giveWeaponWithAmmo(p, pEntry);
  giveWeaponWithAmmo(p, sEntry);
  // Re-grant the carried Materia pistol if the slot strip removed it (empty clip + 0 bpammo)
  if (hadMateriaPistol && !p.hasItem(MATERIA_PISTOL)) {
    const matEnt = p.giveItem(MATERIA_PISTOL, reze.GiveType.Append);
    if (matEnt > 0) reze.entities.setWeaponClip(matEnt, 0);
    p.setBpAmmo(CSW_P228, 0);
  }

  return { p, pEntry, sEntry };
}

function equipLoadout(id, primaryIdx, secondaryIdx) {
  const equipped = equipWeaponSlots(id, primaryIdx, secondaryIdx);
  if (!equipped) return false;
  const { p, pEntry, sEntry } = equipped;

  // Clear grenade slot first, then bind Fire (napalm) + Frost and grant EXACTLY 1 of each.
  // Use GiveType.Append (not Replace) so Flashbang never strips HE in shared GRENADE_SLOT.
  p.removeSlot(GRENADE_SLOT, true);
  combat.setPlayerGrenade(id, reze.GrenadeSlot.HE, "napalm");
  combat.setPlayerGrenade(id, reze.GrenadeSlot.Flash, "frost");

  const heId = resolveWeaponId("weapon_hegrenade") || CSW_HEGRENADE;
  const flId = resolveWeaponId("weapon_flashbang") || CSW_FLASHBANG;

  p.giveItem("weapon_hegrenade", reze.GiveType.Append);
  p.setBpAmmo(heId, 1);

  p.giveItem("weapon_flashbang", reze.GiveType.Append);
  p.setBpAmmo(flId, 1);

  savedPrimary[id] = primaryIdx;
  savedSecondary[id] = secondaryIdx;
  hasSelectedOnce[id] = 1;
  equippedThisRound[id] = 1;

  if (!p.bot) {
    p.chat(i18n.t(id, "weapons.equipped", { primary: pEntry.name, secondary: sEntry.name }));
  }
  return true;
}

/**
 * Replace a live human's primary and secondary slots from explicit valid keys
 * without rebinding grenades. Both keys must resolve; returns equip success.
 */
export function switchBotLoadout(id, primaryKeys = null, secondaryKeys = null) {
  const pIdx = findWeaponIndexByKeys(primaries, primaryKeys);
  const sIdx = findWeaponIndexByKeys(secondaries, secondaryKeys);
  if (pIdx < 0 || sIdx < 0) return false;
  if (!equipWeaponSlots(id, pIdx, sIdx)) return false;
  savedPrimary[id] = pIdx;
  savedSecondary[id] = sIdx;
  return true;
}

/**
 * Return whether a slot is an alive human currently permitted to choose a
 * loadout, including the one-equip-per-round restriction.
 */
export function canChooseGuns(id) {
  const p = reze.players.byId(id);
  if (!p || !p.alive || !core.isHuman(id)) return false;
  if (oneEquipPerRound && equippedThisRound[id]) return false;
  return true;
}

/** Return the slot's persisted-in-session auto-rebuy preference. */
export function isAutoRebuyEnabled(id) {
  return Boolean(autoRebuy[id]);
}

/**
 * Set a valid slot's auto-rebuy preference and return whether the slot was valid.
 */
export function setAutoRebuyEnabled(id, enabled) {
  if (id < 1 || id > 32) return false;
  autoRebuy[id] = enabled ? 1 : 0;
  return true;
}

/**
 * Toggle a slot's auto-rebuy preference, notify the connected player, and
 * return the resulting enabled state.
 */
export function toggleAutoRebuy(id) {
  if (id < 1 || id > 32) return false;
  autoRebuy[id] = autoRebuy[id] ? 0 : 1;
  const p = reze.players.byId(id);
  if (p && p.connected) {
    const state = i18n.t(id, autoRebuy[id] ? "hud.state_on" : "hud.state_off");
    p.chat(i18n.t(id, "weapons.auto_rebuy_toggled", { state }));
  }
  return Boolean(autoRebuy[id]);
}

function openPrimaryMenu(id) {
  const p = reze.players.byId(id);
  if (!p || !p.alive || p.bot || !core.isHuman(id)) return;

  const items = primaries.map((w, idx) => ({
    id: `p:${idx}`,
    label: w.name,
    enabled: true,
  }));

  p.showMenu(
    {
      title: i18n.t(id, "weapons.primary_title"),
      items,
      exitOption: true,
    },
    (_i, itemId) => {
      if (itemId && itemId.startsWith("p:")) {
        pendingPrimary[id] = Number(itemId.slice(2));
        openSecondaryMenu(id);
      }
    }
  );
}

function openSecondaryMenu(id) {
  const p = reze.players.byId(id);
  if (!p || !p.alive || p.bot || !core.isHuman(id)) return;

  const items = secondaries.map((w, idx) => ({
    id: `s:${idx}`,
    label: w.name,
    enabled: true,
  }));

  p.showMenu(
    {
      title: i18n.t(id, "weapons.secondary_title"),
      items,
      exitOption: true,
    },
    (_i, itemId) => {
      if (itemId.startsWith("s:")) {
        const secIdx = Number(itemId.slice(2));
        const primIdx = pendingPrimary[id] >= 0 ? pendingPrimary[id] : 0;
        equipLoadout(id, primIdx, secIdx);
      }
    }
  );
}

/**
 * Open the weapon-loadout flow for a connected non-bot. Normal checks require
 * an alive human and may toggle auto-rebuy instead after a round's first equip.
 * Returns `true` only when a menu was opened.
 */
export function openGunsMenu(id, skipChecks = false) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return false;
  if (!skipChecks && (!p.alive || !core.isHuman(id))) {
    p.chat(i18n.t(id, "weapons.only_alive_humans"));
    return false;
  }
  // AMXX Cmd_GunsMenu (reze_addon_weapons.sma:313-345): /guns while already equipped
  // TOGGLES Auto-Rebuy instead of refusing
  if (!skipChecks && oneEquipPerRound && equippedThisRound[id]) {
    if (hasSelectedOnce[id] && savedPrimary[id] >= 0 && savedSecondary[id] >= 0) {
      autoRebuy[id] = autoRebuy[id] ? 0 : 1;
      const state = i18n.t(id, autoRebuy[id] ? "hud.state_on" : "hud.state_off");
      p.chat(i18n.t(id, "weapons.already_equipped_rebuy", { state }));
    } else {
      p.chat(i18n.t(id, "weapons.already_equipped"));
    }
    return false;
  }

  // No phantom first-spawn "Previous" option — jump straight to primary menu until player has selected once
  if (!hasSelectedOnce[id] || savedPrimary[id] < 0 || savedSecondary[id] < 0) {
    openPrimaryMenu(id);
    return true;
  }

  const prevPrim = primaries[savedPrimary[id]]?.name || "Primary";
  const prevSec = secondaries[savedSecondary[id]]?.name || "Secondary";

  p.showMenu(
    {
      title: i18n.t(id, "weapons.loadout_title"),
      items: [
        { id: "new", label: i18n.t(id, "weapons.loadout_new"), enabled: true },
        { id: "prev", label: i18n.t(id, "weapons.loadout_prev", { primary: prevPrim, secondary: prevSec }), enabled: true },
        {
          id: "auto",
          label: i18n.t(id, autoRebuy[id] ? "weapons.loadout_rebuy_on" : "weapons.loadout_rebuy_off"),
          enabled: true,
        },
      ],
      exitOption: true,
    },
    (_i, itemId) => {
      if (itemId === "new") {
        openPrimaryMenu(id);
      } else if (itemId === "prev") {
        equipLoadout(id, savedPrimary[id], savedSecondary[id]);
      } else if (itemId === "auto") {
        autoRebuy[id] = 1;
        equipLoadout(id, savedPrimary[id], savedSecondary[id]);
        p.chat(i18n.t(id, "weapons.auto_rebuy_enabled"));
      }
    }
  );
  return true;
}

const { track, drain } = createSubscriptions();

export function cleanupWeapons() {
  drain();
  initialized = false;
  for (let id = 1; id < spawnMenuTimers.length; id++) {
    cancelSpawnMenuTimer(id);
    resetPlayer(id);
  }
  shop.setCanChooseGunsProvider(null);
}

/**
 * Load weapon catalogs and register shop, spawn, reload, humanize, and command
 * handlers. Repeated calls are no-ops.
 */
export function initWeapons() {
  if (initialized) return;
  drain();
  initialized = true;

  loadWeaponsConfig();
  track(cfg.onReload(loadWeaponsConfig));

  shop.setCanChooseGunsProvider(canChooseGuns);
  track(shop.registerMainMenuAction("guns", openGunsMenu));
  track(core.on("open_guns_menu", (ev) => openGunsMenu(ev.playerId)));

  track(reze.on("player_putinserver", (p) => resetPlayer(p.id)));
  track(reze.on("player_disconnect", (ev) => {
    cancelSpawnMenuTimer(ev.playerId);
    resetPlayer(ev.playerId);
  }));

  track(core.on("round_start_pre", () => {
    equippedThisRound.fill(0);
    for (let i = 1; i <= 32; i++) cancelSpawnMenuTimer(i);
  }));

  // Infection dismisses any open /guns menu (and pending spawn menu) so the
  // client ShowMenu keys cannot stay latched and block 1-5 weapon switching.
  track(core.on("infect_post", (ev) => {
    const victim = ev.victim ?? ev.victimId ?? 0;
    if (victim < 1 || victim > 32) return;
    cancelSpawnMenuTimer(victim);
    const p = reze.players.byId(victim);
    if (p && p.connected && !p.bot) {
      p.closeMenu?.();
    }
  }));

  track(core.on("player_spawn_post", (ev) => {
    const { id, player: p, team } = ev;
    equippedThisRound[id] = 0;

    if (team !== core.Team.HUMAN || !p || !p.alive) return;

    // Clear any leftover grenades from previous round until player equips guns
    // (100% AMXX parity) — unless the grenades addon grants its loadout on
    // spawn, in which case stripping here would wipe that grant.
    if (!cfg.getBool("grenades.give_on_spawn", false)) {
      p.removeSlot(GRENADE_SLOT, true);
    }

    if (p.bot) {
      equipBotFromProvider(id);
      return;
    }

    if (autoRebuy[id] && hasSelectedOnce[id] && savedPrimary[id] >= 0 && savedSecondary[id] >= 0) {
      equipLoadout(id, savedPrimary[id], savedSecondary[id]);
      return;
    }

    if (autoOpenMenu) {
      cancelSpawnMenuTimer(id);
      spawnMenuTimers[id] = reze.setTimeout(() => {
        spawnMenuTimers[id] = 0;
        const sp = reze.players.byId(id);
        if (!sp || !sp.connected || !sp.alive || !core.isHuman(id)) return;
        if (canChooseGuns(id)) openGunsMenu(id);
      }, 200);
    }
  }));

  // Reload-only infinite reserve backpack ammo (never bottomless clip unless infiniteClip is explicitly true)
  track(reze.on("weapon_reload", (ev) => {
    if (!infiniteBpAmmo && !infiniteClip) return;
    const p = ev.player;
    if (!p || !p.alive || !core.isHuman(p.id)) return;
    const wid = ev.weaponId;
    if (wid <= 0 || wid === CSW_P228 || wid === 29 || wid === 4 || wid === 25 || wid === 9) return; // not a firearm (Materia pistol never refills)

    if (infiniteClip) {
      const maxClip = reze.entities.getWeaponMaxClip(ev.weaponId);
      if (maxClip > 0 && ev.weaponEnt > 0) {
        const cur = reze.entities.getWeaponClip(ev.weaponEnt);
        if (cur >= 0 && cur < maxClip) {
          reze.entities.setWeaponClip(ev.weaponEnt, maxClip);
        }
      }
    }
    if (infiniteBpAmmo) {
      const maxBp = reze.entities.getWeaponMaxBpAmmo(ev.weaponId);
      if (maxBp > 0) {
        p.setBpAmmo(ev.weaponId, maxBp);
      }
    }
  }));

  // AMXX Ev_CurWeapon (reze_addon_weapons.sma:181-219): on weapon SWITCH, refill clip (infinite_clip)
  // and backpack ammo (infinite_bpammo) for alive humans — weapon_deploy is the native switch event
  track(reze.on("weapon_deploy", (ev) => {
    if (!infiniteBpAmmo && !infiniteClip) return;
    const p = ev.player;
    if (!p || !p.alive || !core.isHuman(p.id)) return;
    const wid = ev.weaponId;
    if (wid <= 0 || wid === CSW_P228 || wid === 29 || wid === 4 || wid === 25 || wid === 9) return; // not a firearm (Materia pistol never refills)

    if (infiniteClip) {
      const maxClip = reze.entities.getWeaponMaxClip(wid);
      if (maxClip > 0 && ev.weaponEnt > 0) {
        const cur = reze.entities.getWeaponClip(ev.weaponEnt);
        if (cur >= 0 && cur < maxClip) {
          reze.entities.setWeaponClip(ev.weaponEnt, maxClip);
        }
      }
    }
    if (infiniteBpAmmo) {
      let maxBp = reze.entities.getWeaponMaxBpAmmo(wid);
      if (maxBp <= 0) maxBp = 200; // AMXX fallback (reze_addon_weapons.sma:289-293)
      if (p.getBpAmmo(wid) < maxBp) {
        p.setBpAmmo(wid, maxBp);
      }
    }
  }));

  // AMXX reze_fw_humanize_post (reze_addon_weapons.sma:185-197): reopen gun menu after antidote/admin humanize
  track(core.on("humanize_post", (ev) => {
    const id = ev.id ?? ev.playerId ?? 0;
    if (id <= 0) return;
    const reason = ev.reason ?? 0;
    if (reason === core.HumanReason.SPAWN) return;
    const p = reze.players.byId(id);
    if (!p || !p.alive) return;
    equippedThisRound[id] = 0;
    if (p.bot) {
      equipBotFromProvider(id);
    } else {
      openGunsMenu(id);
    }
  }));

  track(reze.on("client_command", (ev) => {
    const cmd = String(ev.command || "").toLowerCase();

    if (cmd === "reze_guns" || cmd === "guns") {
      ev.cancel();
      openGunsMenu(ev.player.id);
      return;
    }

    if (cmd === "say" || cmd === "say_team") {
      const raw = String(ev.args || "").trim().replace(/^"|"$/g, "").trim().toLowerCase();
      if (raw === "/guns" || raw === "!guns" || raw === "/weapons" || raw === "!weapons") {
        ev.cancel();
        openGunsMenu(ev.player.id);
      }
    }
  }));
}
