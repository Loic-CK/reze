import * as reze from "reze";
import * as shop from "../../modules/shop.js";
import {
  ZE_ITEM_AVAILABLE,
  ZE_ITEM_DONT_SHOW,
  ZE_ITEM_UNAVAILABLE,
  ezState,
} from "./state.js";

function ezItemShopKey(ezItemId) {
  return `ez_item_${ezItemId}`;
}

function querySelectItemPre(playerId, ezItemId, ignoreCost, inMenu) {
  const res = reze.ezCompat.fireForward(
    "ze_select_item_pre",
    playerId,
    ezItemId,
    ignoreCost ? 1 : 0,
    inMenu ? 1 : 0
  );
  if (res && typeof res === "object") {
    return {
      code: Number(res.result ?? ZE_ITEM_AVAILABLE),
      menuText: String(res.menuText || ""),
    };
  }
  return { code: Number(res ?? ZE_ITEM_AVAILABLE), menuText: "" };
}

export function syncEzItemToShop(rec) {
  if (!rec || !ezState.exposeItemsInShop) return;
  const ezId = Number(rec.id);
  const key = ezItemShopKey(ezId);

  if (ezState.itemKeyByEzId.has(ezId)) {
    shop.updateItemMeta(key, {
      name: rec.name,
      cost: rec.cost,
      limitPerRound: rec.limit,
      limitGlobalRound: rec.globalLimit,
      minLevel: rec.level,
      adminFlags: Number(rec.vipFlags) || 0,
    });
    return;
  }

  ezState.itemKeyByEzId.set(ezId, key);

  shop.registerItem({
    key,
    name: rec.name,
    desc: "",
    cost: Math.max(0, Number(rec.cost) || 0),
    team: "all",
    category: "item",
    limitPerRound: Math.max(0, Number(rec.limit) || 0),
    limitGlobalRound: Math.max(0, Number(rec.globalLimit) || 0),
    minLevel: Math.max(0, Number(rec.level) || 0),
    adminFlags: Number(rec.vipFlags) || 0,
    menuState: (playerId) => {
      const pre = querySelectItemPre(playerId, ezId, false, true);
      if (pre.code >= ZE_ITEM_DONT_SHOW) {
        return { status: "hidden" };
      }
      if (pre.code >= ZE_ITEM_UNAVAILABLE) {
        return { status: "unavailable", extraText: pre.menuText };
      }
      return { status: "available", extraText: pre.menuText };
    },
    canBuy: (playerId, preEv) => {
      const ignoreCost = Boolean(preEv && preEv.cost === 0 && rec.cost > 0);
      const pre = querySelectItemPre(playerId, ezId, ignoreCost, false);
      if (pre.code >= ZE_ITEM_UNAVAILABLE) {
        return false;
      }
      return true;
    },
    onBuy: (playerId, finalCost) => {
      const ignoreCost = finalCost === 0 && rec.cost > 0;
      reze.ezCompat.fireForward("ze_select_item_post", playerId, ezId, ignoreCost ? 1 : 0);
    },
  });
}

export function syncAllEzItems() {
  if (!ezState.exposeItemsInShop) return;
  const items = reze.ezCompat.getItems();
  for (const rec of items) {
    syncEzItemToShop(rec);
  }
}

export function forceBuyEzItem(playerId, ezItemId, ignoreCost) {
  const key = ezState.itemKeyByEzId.get(ezItemId);
  if (key && shop.findItem(key)) {
    return shop.buyItem(playerId, key, Boolean(ignoreCost)) ? 1 : 0;
  }
  // Fallback direct EZ forward dispatch when expose_items_in_shop is disabled
  const pre = querySelectItemPre(playerId, ezItemId, Boolean(ignoreCost), false);
  if (pre.code >= ZE_ITEM_UNAVAILABLE) return 0;
  reze.ezCompat.fireForward("ze_select_item_post", playerId, ezItemId, ignoreCost ? 1 : 0);
  return 1;
}

export function openEzItemsMenu(playerId) {
  return shop.openShopMenu(playerId) ? 1 : 0;
}
