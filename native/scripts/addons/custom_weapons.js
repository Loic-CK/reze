/**
 * ReZE Native — Custom Weapons, Alt-Fire & Submodel Skins (`addons/custom_weapons.js`)
 *
 * Public facade for custom weapon registration/ownership, alt-fire abilities,
 * persistent weapon skins (`/skins`, `/skin`), and hot-reload lifecycle hooks.
 */

export {
  registerWeapon,
  getCustomWeapons,
  findCustomWeapon,
  giveCustomWeapon,
  getPlayerCustomWeapon,
  getPlayerCustomWeapons,
  clearPlayerWeapons,
} from "./custom_weapons/registry.js";

export {
  registerAltFire,
  getAltFireKeys,
  getAltFireCooldownLeft,
} from "./custom_weapons/altfire.js";

export {
  registerSkin,
  getSkins,
  findSkin,
  canUseSkin,
  equipSkin,
  unequipSkin,
  getEquippedSkin,
  openSkinsMenu,
} from "./custom_weapons/skins.js";

export {
  initCustomWeapons,
  cleanupCustomWeapons,
  snapshotCustomWeaponsLifecycle,
  restoreCustomWeaponsLifecycle,
  syncCustomWeaponsShop,
} from "./custom_weapons/runtime.js";
