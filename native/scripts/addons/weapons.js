/**
 * ReZE Native v2 — Human Weapon Loadout Addon (`addons/weapons.js`)
 *
 * 100% parity with `src/addons/reze_addon_weapons.sma`:
 * - Loads primary & secondary presets from `weapons.json` (with safe fallbacks)
 * - Reload-only infinite reserve backpack ammo (`infinite_bpammo: true`, `infinite_clip: false`)
 * - Zero phantom first-spawn "Previous" loadout (only shown after player actually picks once)
 * - Integrates with Unified `M` Main Menu (`shop.setCanChooseGunsProvider` + `"guns"` action)
 * - Grants EXACTLY 1 Fire (`weapon_hegrenade` -> "napalm") + 1 Frost (`weapon_flashbang` -> "frost")
 *   right after choosing guns (manual pick, previous loadout, auto-rebuy, or bot auto-equip)
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as combat from "../modules/combat.js";
import * as shop from "../modules/shop.js";

const GRENADE_SLOT = 4;
const PRIMARY_SLOT = 1;
const SECONDARY_SLOT = 2;

const CSW_HEGRENADE = 4;
const CSW_SMOKEGRENADE = 9;
const CSW_FLASHBANG = 25;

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

function loadWeaponsConfig() {
  const dom = cfg.getDomain("weapons") || {};
  infiniteBpAmmo = Boolean(cfg.get("weapons.infinite_bpammo", dom.infinite_bpammo ?? true));
  infiniteClip = Boolean(cfg.get("weapons.infinite_clip", dom.infinite_clip ?? false));
  autoOpenMenu = Boolean(cfg.get("weapons.auto_open_menu", dom.auto_open_menu ?? true));
  oneEquipPerRound = Boolean(cfg.get("weapons.one_equip_per_round", dom.one_equip_per_round ?? true));

  const rawPrim = Array.isArray(dom.primary)
    ? dom.primary
    : Array.isArray(dom.primaries)
      ? dom.primaries
      : null;
  const rawSec = Array.isArray(dom.secondary)
    ? dom.secondary
    : Array.isArray(dom.secondaries)
      ? dom.secondaries
      : null;

  primaries = (rawPrim && rawPrim.length > 0 ? rawPrim : FALLBACK_PRIMARIES)
    .filter((w) => w && w.weapon)
    .map((w) => ({
      key: String(w.key || w.weapon),
      name: String(w.name || w.weapon),
      weapon: String(w.weapon),
      bpammo: Math.max(0, Number(w.bpammo ?? 180)),
    }));

  secondaries = (rawSec && rawSec.length > 0 ? rawSec : FALLBACK_SECONDARIES)
    .filter((w) => w && w.weapon)
    .map((w) => ({
      key: String(w.key || w.weapon),
      name: String(w.name || w.weapon),
      weapon: String(w.weapon),
      bpammo: Math.max(0, Number(w.bpammo ?? 100)),
    }));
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
    const maxBp = reze.entities.getWeaponMaxBpAmmo(wid);
    const targetBp = Math.max(entry.bpammo, maxBp > 0 ? maxBp : 90);
    p.setBpAmmo(wid, targetBp);
  }
}

function equipLoadout(id, primaryIdx, secondaryIdx) {
  const p = reze.players.byId(id);
  if (!p || !p.alive || !core.isHuman(id)) return false;

  const pEntry = primaries[primaryIdx] || primaries[0];
  const sEntry = secondaries[secondaryIdx] || secondaries[0];
  if (!pEntry || !sEntry) return false;

  p.removeSlot(PRIMARY_SLOT, true);
  p.removeSlot(SECONDARY_SLOT, true);
  giveWeaponWithAmmo(p, pEntry);
  giveWeaponWithAmmo(p, sEntry);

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
    p.chat(`^4[ReZE]^1 Equipped ^3${pEntry.name}^1 + ^3${sEntry.name}^1 + ^41 Fire^1 & ^41 Frost^1 Nade!`);
  }
  return true;
}

export function canChooseGuns(id) {
  const p = reze.players.byId(id);
  if (!p || !p.alive || !core.isHuman(id)) return false;
  if (oneEquipPerRound && equippedThisRound[id]) return false;
  return true;
}

function openPrimaryMenu(id, page = 0) {
  const p = reze.players.byId(id);
  if (!p || !p.alive || p.bot || !core.isHuman(id)) return;

  const pageSize = 7;
  const totalPages = Math.max(1, Math.ceil(primaries.length / pageSize));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const start = safePage * pageSize;
  const slice = primaries.slice(start, start + pageSize);

  const items = slice.map((w, idx) => ({
    id: `p:${start + idx}`,
    label: w.name,
    enabled: true,
  }));

  if (safePage > 0) items.push({ id: `prev:${safePage - 1}`, label: "Previous Page", enabled: true });
  if (safePage + 1 < totalPages) items.push({ id: `next:${safePage + 1}`, label: "Next Page", enabled: true });

  p.showMenu(
    {
      title: `\\yChoose Primary Weapon \\d(${safePage + 1}/${totalPages})`,
      items,
      exitOption: true,
    },
    (_i, itemId) => {
      if (itemId.startsWith("prev:") || itemId.startsWith("next:")) {
        openPrimaryMenu(id, Number(itemId.split(":")[1]));
        return;
      }
      if (itemId.startsWith("p:")) {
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
      title: "\\yChoose Secondary Weapon",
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

export function openGunsMenu(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return false;
  if (!p.alive || !core.isHuman(id)) {
    p.chat("^4[ReZE]^1 Only alive Humans can choose weapons.");
    return false;
  }
  if (oneEquipPerRound && equippedThisRound[id]) {
    p.chat("^4[ReZE]^1 You already chose your weapons this round.");
    return false;
  }

  // No phantom first-spawn "Previous" option — jump straight to primary menu until player has selected once
  if (!hasSelectedOnce[id] || savedPrimary[id] < 0 || savedSecondary[id] < 0) {
    openPrimaryMenu(id, 0);
    return true;
  }

  const prevPrim = primaries[savedPrimary[id]]?.name || "Primary";
  const prevSec = secondaries[savedSecondary[id]]?.name || "Secondary";

  p.showMenu(
    {
      title: "\\yReZE Weapon Loadout",
      items: [
        { id: "new", label: "New Weapons", enabled: true },
        { id: "prev", label: `Previous: \\y${prevPrim} + ${prevSec}`, enabled: true },
        {
          id: "auto",
          label: `Previous + Auto-Rebuy ${autoRebuy[id] ? "\\y[ON]" : "\\d[OFF]"}`,
          enabled: true,
        },
      ],
      exitOption: true,
    },
    (_i, itemId) => {
      if (itemId === "new") {
        openPrimaryMenu(id, 0);
      } else if (itemId === "prev") {
        equipLoadout(id, savedPrimary[id], savedSecondary[id]);
      } else if (itemId === "auto") {
        autoRebuy[id] = 1;
        equipLoadout(id, savedPrimary[id], savedSecondary[id]);
        p.chat("^4[ReZE]^1 Auto-Rebuy enabled! Type ^4/guns^1 to change weapons.");
      }
    }
  );
  return true;
}

export function initWeapons() {
  if (initialized) return;
  initialized = true;

  loadWeaponsConfig();
  cfg.onReload(loadWeaponsConfig);

  shop.setCanChooseGunsProvider(canChooseGuns);
  shop.registerMainMenuAction("guns", openGunsMenu);
  core.on("open_guns_menu", (ev) => openGunsMenu(ev.playerId));

  reze.on("player_putinserver", (p) => resetPlayer(p.id));
  reze.on("player_disconnect", (ev) => resetPlayer(ev.playerId));

  core.on("round_start", () => {
    equippedThisRound.fill(0);
  });

  core.on("player_spawn_post", (ev) => {
    const { id, player: p, team } = ev;
    equippedThisRound[id] = 0;

    if (team !== core.Team.HUMAN || !p || !p.alive) return;

    // Clear any leftover grenades from previous round until player equips guns (100% AMXX parity)
    p.removeSlot(GRENADE_SLOT, true);

    if (p.bot) {
      const pIdx = Math.floor(Math.random() * Math.max(1, primaries.length));
      const sIdx = Math.floor(Math.random() * Math.max(1, secondaries.length));
      equipLoadout(id, pIdx, sIdx);
      return;
    }

    if (autoRebuy[id] && hasSelectedOnce[id] && savedPrimary[id] >= 0 && savedSecondary[id] >= 0) {
      equipLoadout(id, savedPrimary[id], savedSecondary[id]);
      return;
    }

    if (autoOpenMenu) {
      reze.setTimeout(() => {
        if (canChooseGuns(id)) openGunsMenu(id);
      }, 200);
    }
  });

  // Reload-only infinite reserve backpack ammo (never bottomless clip unless infiniteClip is explicitly true)
  reze.on("weapon_reload", (ev) => {
    if (!infiniteBpAmmo && !infiniteClip) return;
    const p = ev.player;
    if (!p || !p.alive || !core.isHuman(p.id)) return;
    if (ev.weaponId <= 0) return;

    const maxBp = reze.entities.getWeaponMaxBpAmmo(ev.weaponId);
    if (infiniteBpAmmo && maxBp > 0) {
      p.setBpAmmo(ev.weaponId, maxBp);
    }
  });

  reze.on("client_command", (ev) => {
    const cmd = String(ev.command || "").toLowerCase();
    const id = ev.player.id;

    if (cmd === "reze_guns" || cmd === "guns") {
      ev.cancel();
      autoRebuy[id] = 0;
      openGunsMenu(id);
      return;
    }

    if (cmd === "say" || cmd === "say_team") {
      const raw = String(ev.args || "").trim().replace(/^"|"$/g, "").trim().toLowerCase();
      if (raw === "/guns" || raw === "!guns" || raw === "/weapons" || raw === "!weapons") {
        ev.cancel();
        if (autoRebuy[id]) {
          autoRebuy[id] = 0;
          ev.player.chat("^4[ReZE]^1 Auto-Rebuy disabled.");
        }
        openGunsMenu(id);
      }
    }
  });
}
