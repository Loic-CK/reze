/**
 * In-game RPG menu state, presentation, and commands.
 */
import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as i18n from "../../core/i18n.js";
import * as profiles from "../../modules/profiles.js";
import {
  getFeatDefs,
  isRpgEnabled,
  num,
  resolveId,
} from "./config.js";
import {
  allocateNode,
  ensureProfileShape,
  canRespecNow,
  getAvailableSp,
  getFeatProgress,
  printPlayerBonusesChat,
  refundNode,
  respecApCost,
  respecTree,
  treeSnapshot,
} from "./progression.js";

const menuState = new Map(); // playerId -> { view, page }
const menuUnsubs = [];
const PAGE_SIZE = 7;

function menuTitleFor(playerId, profile, view) {
  const level = num(profile.economy.level, 1);
  const spH = getAvailableSp(profile, "human");
  const spZ = getAvailableSp(profile, "zombie");
  switch (view) {
    case "human":
      return i18n.t(playerId, "rpg.title_human", { sp: spH, level });
    case "zombie":
      return i18n.t(playerId, "rpg.title_zombie", { sp: spZ, level });
    case "feats":
      return i18n.t(playerId, "rpg.title_feats", { unlocked: profile.featsUnlocked.length, total: getFeatDefs().length });
    case "profile":
      return i18n.t(playerId, "rpg.title_profile", {
        level,
        ap: num(profile.economy.credits, 0),
        xp: num(profile.economy.xp, 0),
      });
    case "respec":
      return i18n.t(playerId, "rpg.title_respec", { level, ap: num(profile.economy.credits, 0) });
    default:
      return i18n.t(playerId, "rpg.title_root", { spH, spZ, level });
  }
}

function respecCostLabel(playerId, profile, kind) {
  const cost = respecApCost(profile, kind);
  return cost <= 0 ? i18n.t(playerId, "rpg.cost_free") : `${cost} AP`;
}

function buildMenuItems(playerId, profile, view, page) {
  const items = [];
  if (view === "root") {
    items.push({ id: "view:human", label: i18n.t(playerId, "rpg.item_human_tree", { sp: getAvailableSp(profile, "human") }), enabled: true });
    items.push({ id: "view:zombie", label: i18n.t(playerId, "rpg.item_zombie_tree", { sp: getAvailableSp(profile, "zombie") }), enabled: true });
    items.push({ id: "view:feats", label: i18n.t(playerId, "rpg.item_feats", { unlocked: profile.featsUnlocked.length, total: getFeatDefs().length }), enabled: true });
    items.push({ id: "view:profile", label: i18n.t(playerId, "rpg.item_profile"), enabled: true });
    items.push({ id: "view:respec", label: i18n.t(playerId, "rpg.item_respec"), enabled: true });
    return { items, totalPages: 1 };
  }

  if (view === "human" || view === "zombie") {
    const snap = treeSnapshot(profile, view);
    const nodes = snap.nodes.slice().sort((a, b) => String(a.sector).localeCompare(String(b.sector)) || a.y - b.y || a.x - b.x);
    const totalPages = Math.max(1, Math.ceil(nodes.length / PAGE_SIZE));
    const pageClamped = Math.max(0, Math.min(page, totalPages - 1));
    const slice = nodes.slice(pageClamped * PAGE_SIZE, pageClamped * PAGE_SIZE + PAGE_SIZE);
    for (const n of slice) {
      if (n.allocated) {
        const canRef = n.canRefund.ok;
        items.push({
          id: `refund:${view}:${n.id}`,
          label: i18n.t(playerId, canRef ? "rpg.node_allocated" : "rpg.node_allocated_locked", { name: n.name }),
          enabled: canRef,
        });
      } else {
        const can = n.canAllocate.ok;
        const req = [];
        if (n.reqLevel > 1) req.push(`Lv${n.reqLevel}`);
        if (n.reqFeat) req.push(`feat:${n.reqFeat}`);
        items.push({
          id: `alloc:${view}:${n.id}`,
          label: can
            ? `\\w${n.name} \\d[${n.cost} SP${req.length ? " " + req.join(" ") : ""}]`
            : `\\d${n.name} \\d[${n.canAllocate.reason}${req.length ? " " + req.join(" ") : ""}]`,
          enabled: can,
        });
      }
    }
    if (totalPages > 1) {
      if (pageClamped > 0) items.push({ id: `page:${view}:${pageClamped - 1}`, label: i18n.t(playerId, "rpg.nav_prev"), enabled: true });
      if (pageClamped < totalPages - 1) items.push({ id: `page:${view}:${pageClamped + 1}`, label: i18n.t(playerId, "rpg.nav_next"), enabled: true });
    }
    items.push({ id: "view:root", label: i18n.t(playerId, "rpg.nav_back"), enabled: true });
    return { items, totalPages };
  }

  if (view === "feats") {
    const feats = getFeatDefs().map((f) => ({ ...f, progress: getFeatProgress(profile, f.id) }));
    const totalPages = Math.max(1, Math.ceil(feats.length / PAGE_SIZE));
    const pageClamped = Math.max(0, Math.min(page, totalPages - 1));
    const slice = feats.slice(pageClamped * PAGE_SIZE, pageClamped * PAGE_SIZE + PAGE_SIZE);
    for (const f of slice) {
      const prog = f.progress;
      const label = prog.unlocked
        ? `\\y${f.name} \\d[${prog.current}/${prog.target}] \\y[+${num(f.bonusSp, 1)} SP]`
        : `\\w${f.name} \\d[${prog.current}/${prog.target}]`;
      items.push({ id: `featinfo:${f.id}`, label, enabled: false });
    }
    if (totalPages > 1) {
      if (pageClamped > 0) items.push({ id: `page:feats:${pageClamped - 1}`, label: i18n.t(playerId, "rpg.nav_prev"), enabled: true });
      if (pageClamped < totalPages - 1) items.push({ id: `page:feats:${pageClamped + 1}`, label: i18n.t(playerId, "rpg.nav_next"), enabled: true });
    }
    items.push({ id: "view:root", label: i18n.t(playerId, "rpg.nav_back"), enabled: true });
    return { items, totalPages };
  }

  if (view === "profile") {
    const c = profile.career || {};
    const lines = [
      i18n.t(playerId, "rpg.prof_level", { level: num(profile.economy.level, 1), xp: num(profile.economy.xp, 0) }),
      i18n.t(playerId, "rpg.prof_credits", { credits: num(profile.economy.credits, 0) }),
      i18n.t(playerId, "rpg.prof_human_sp", { sp: getAvailableSp(profile, "human"), alloc: profile.rpg.humanAllocated.length }),
      i18n.t(playerId, "rpg.prof_zombie_sp", { sp: getAvailableSp(profile, "zombie"), alloc: profile.rpg.zombieAllocated.length }),
      i18n.t(playerId, "rpg.prof_combat", { escapes: num(c.escapes, 0), kills: num(c.kills, 0), hs: num(c.headshots, 0) }),
      i18n.t(playerId, "rpg.prof_bosses", { bosses: num(c.bossKills, 0), infects: num(c.infects, 0), dmg: Math.round(num(c.totalDamage, 0)) }),
    ];
    for (const line of lines) items.push({ id: "info", label: line, enabled: false });
    items.push({ id: "view:root", label: i18n.t(playerId, "rpg.nav_back"), enabled: true });
    return { items, totalPages: 1 };
  }

  if (view === "respec") {
    const rs = canRespecNow(playerId);
    items.push({ id: "respec:human", label: i18n.t(playerId, "rpg.respec_human", { cost: respecCostLabel(playerId, profile, "full") }), enabled: rs.ok });
    items.push({ id: "respec:zombie", label: i18n.t(playerId, "rpg.respec_zombie", { cost: respecCostLabel(playerId, profile, "full") }), enabled: rs.ok });
    if (!rs.ok) items.push({ id: "info", label: i18n.t(playerId, "rpg.respec_blocked", { reason: rs.reason }), enabled: false });
    items.push({ id: "view:root", label: i18n.t(playerId, "rpg.nav_back"), enabled: true });
    return { items, totalPages: 1 };
  }

  return { items, totalPages: 1 };
}

export function openRpgMenu(playerId, view = "root", page = 0) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot) return false;
  if (!isRpgEnabled()) {
    p.chat(i18n.t(playerId, "rpg.disabled"));
    return false;
  }
  const profile = profiles.getProfile(playerId);
  if (!profile) {
    p.chat(i18n.t(playerId, "rpg.no_profile"));
    return false;
  }
  ensureProfileShape(profile);
  const v = String(view || "root");
  const pg = Math.max(0, Math.trunc(num(page, 0)));
  menuState.set(playerId, { view: v, page: pg });
  const { items } = buildMenuItems(playerId, profile, v, pg);
  if (items.length === 0) {
    p.chat(i18n.t(playerId, "rpg.nothing_to_show"));
    return false;
  }
  p.showMenu(
    {
      title: menuTitleFor(playerId, profile, v),
      items,
      exitOption: true,
    },
    (_idx, action) => handleRpgMenuAction(playerId, String(action || ""))
  );
  return true;
}

function handleRpgMenuAction(playerId, action) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected) return;
  const profile = profiles.getProfile(playerId);
  if (!profile) return;
  const st = menuState.get(playerId) || { view: "root", page: 0 };

  if (action.startsWith("view:")) {
    openRpgMenu(playerId, action.slice(5), 0);
    return;
  }
  if (action.startsWith("page:")) {
    const parts = action.split(":");
    openRpgMenu(playerId, parts[1] || "root", num(parts[2], 0));
    return;
  }
  if (action.startsWith("alloc:")) {
    const parts = action.split(":");
    const res = allocateNode(playerId, parts[1], parts.slice(2).join(":"));
    if (!res.ok) p.chat(i18n.t(playerId, "rpg.cannot_allocate", { reason: res.reason }));
    else p.chat(i18n.t(playerId, "rpg.allocated", { node: parts.slice(2).join(":"), tree: parts[1] }));
    openRpgMenu(playerId, st.view, st.page);
    return;
  }
  if (action.startsWith("refund:")) {
    const parts = action.split(":");
    const res = refundNode(playerId, parts[1], parts.slice(2).join(":"));
    if (!res.ok) p.chat(i18n.t(playerId, "rpg.cannot_refund", { reason: res.reason }));
    else p.chat(i18n.t(playerId, "rpg.refunded", { node: parts.slice(2).join(":") }));
    openRpgMenu(playerId, st.view, st.page);
    return;
  }
  if (action.startsWith("respec:")) {
    const tree = action.split(":")[1];
    const res = respecTree(playerId, tree);
    if (!res.ok) p.chat(i18n.t(playerId, "rpg.respec_failed", { reason: res.reason }));
    else p.chat(i18n.t(playerId, "rpg.respecced", { tree }));
    openRpgMenu(playerId, "root", 0);
    return;
  }
}

export function cleanupRpgMenuListeners() {
  while (menuUnsubs.length > 0) {
    const fn = menuUnsubs.pop();
    try {
      if (typeof fn === "function") fn();
    } catch (_err) {
      // best-effort teardown
    }
  }
  menuState.clear();
}

export function registerRpgMenuListeners({ openRpgMotd }) {
  cleanupRpgMenuListeners();
  const track = (unsub) => {
    if (typeof unsub === "function") menuUnsubs.push(unsub);
  };
  track(core.on("open_rpg_menu", (ev) => {
    const pid = resolveId(ev && ev.playerId, ev && ev.player);
    if (pid >= 1) openRpgMotd(pid);
  }));

  track(reze.on("client_command", (ev) => {
    const cmd = (ev.command || "").toLowerCase();
    if (cmd === "say" || cmd === "say_team") {
      const text = String(ev.args || "").trim().replace(/^"|"$/g, "").toLowerCase();
      if (text === "/rpg" || text === "!rpg" || text === "/tree" || text === "!tree") {
        openRpgMotd(ev.player.id);
        ev.cancel();
      } else if (text === "/rpgmenu" || text === "!rpgmenu") {
        openRpgMenu(ev.player.id, "root", 0);
        ev.cancel();
      } else if (text === "/feats" || text === "!feats") {
        openRpgMenu(ev.player.id, "feats", 0);
        ev.cancel();
      } else if (text === "/bonuses" || text === "!bonuses" || text === "/stats" || text === "!stats") {
        printPlayerBonusesChat(ev.player.id);
        ev.cancel();
      }
    }
  }));
}
