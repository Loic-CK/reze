import * as reze from "reze";
import * as i18n from "../../core/i18n.js";

const VALID_CATEGORIES = new Set(["players", "economy", "round", "events", "server", "custom"]);
const customAdminItems = [];

/**
 * Register a custom item in `/zeadmin` (inside an existing category or the
 * dedicated `"custom"` Custom Tools submenu). Returns an idempotent `unregister()`.
 */
export function registerAdminMenuItem(spec) {
  if (!spec || typeof spec !== "object") {
    throw new TypeError("registerAdminMenuItem(spec) requires an object");
  }
  const id = String(spec.id || "").trim();
  const label = String(spec.label || "").trim();
  if (!id) throw new TypeError("registerAdminMenuItem(spec) requires a non-empty id");
  if (!label) throw new TypeError(`Admin menu item '${id}' requires a non-empty label`);
  if (typeof spec.onSelect !== "function") {
    throw new TypeError(`Admin menu item '${id}' requires an onSelect(adminId) function`);
  }

  const rawCategory = String(spec.category || "custom").toLowerCase();
  const category = VALID_CATEGORIES.has(rawCategory) ? rawCategory : "custom";

  const existingIdx = customAdminItems.findIndex((item) => item.id === id);
  if (existingIdx >= 0) customAdminItems.splice(existingIdx, 1);

  const entry = {
    id,
    label,
    category,
    adminFlags: String(spec.adminFlags || "").trim(),
    order: Number.isFinite(Number(spec.order)) ? Number(spec.order) : 100,
    visible: spec.visible,
    enabled: spec.enabled,
    onSelect: spec.onSelect,
  };
  customAdminItems.push(entry);
  customAdminItems.sort((a, b) => a.order - b.order);

  return () => {
    const idx = customAdminItems.indexOf(entry);
    if (idx >= 0) customAdminItems.splice(idx, 1);
  };
}

export function getCustomAdminItems(category, adminId, hasAllFlagsFn = null) {
  const cat = String(category || "custom").toLowerCase();
  const out = [];
  for (const entry of customAdminItems) {
    if (entry.category !== cat) continue;
    if (entry.adminFlags && typeof hasAllFlagsFn === "function" && !hasAllFlagsFn(adminId, entry.adminFlags)) {
      continue;
    }
    if (typeof entry.visible === "function") {
      try {
        if (!entry.visible(adminId)) continue;
      } catch {
        continue;
      }
    } else if (entry.visible === false) {
      continue;
    }

    let enabled = true;
    if (typeof entry.enabled === "function") {
      try {
        enabled = Boolean(entry.enabled(adminId));
      } catch {
        enabled = false;
      }
    } else if (entry.enabled === false) {
      enabled = false;
    }

    out.push({
      id: `custom:${entry.id}`,
      label: entry.label,
      enabled,
    });
  }
  return out;
}

export function invokeCustomAdminItem(rawAction, adminId) {
  if (!rawAction || !rawAction.startsWith("custom:")) return false;
  const itemId = rawAction.slice(7);
  const entry = customAdminItems.find((item) => item.id === itemId);
  if (!entry) return false;
  try {
    entry.onSelect(adminId);
  } catch (err) {
    reze.server.error(`[ReZE Admin] Custom menu item '${itemId}' error: ${err}`);
  }
  return true;
}

export function openCustomAdminSubmenu(adminId, hasAllFlagsFn, onBack) {
  const admin = reze.players.byId(adminId);
  if (!admin || !admin.connected || admin.bot) return false;

  const items = getCustomAdminItems("custom", adminId, hasAllFlagsFn);
  items.push({ id: "back", label: i18n.t(adminId, "admin.back"), enabled: true });

  admin.showMenu(
    { title: i18n.t(adminId, "admin.custom_title"), items, timeoutSec: 30, exitOption: true },
    (_idx, action) => {
      if (!action) return;
      if (action === "back") {
        if (typeof onBack === "function") onBack();
        return;
      }
      invokeCustomAdminItem(action, adminId);
    }
  );
  return true;
}

export function clearCustomAdminItems() {
  customAdminItems.length = 0;
}
