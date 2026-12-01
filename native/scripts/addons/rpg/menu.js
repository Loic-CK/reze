/**
 * In-game RPG menu state, presentation, and commands.
 */
import * as reze from "reze";
import * as core from "../../core/engine.js";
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
  canRefundNode,
  getAvailableSp,
  getFeatProgress,
  printPlayerBonusesChat,
  refundNode,
  respecApCost,
  respecTree,
  treeSnapshot,
} from "./progression.js";

const menuState = new Map(); // playerId -> { view, page }
const PAGE_SIZE = 7;

function menuTitleFor(playerId, profile, view) {
  const level = num(profile.economy.level, 1);
  const spH = getAvailableSp(profile, "human");
  const spZ = getAvailableSp(profile, "zombie");
  switch (view) {
    case "human":
      return `\\yRPG Human Tree\\n\\wSP: \\y${spH} \\w| Lv.\\y${level}`;
    case "zombie":
      return `\\yRPG Zombie Tree\\n\\wSP: \\y${spZ} \\w| Lv.\\y${level}`;
    case "feats":
      return `\\yRPG Feats\\n\\w${profile.featsUnlocked.length}/${getFeatDefs().length} unlocked`;
    case "profile":
      return `\\yRPG Profile\\n\\wLv.\\y${level} \\w| AP: \\y${num(profile.economy.credits, 0)} \\w| XP: \\y${num(profile.economy.xp, 0)}`;
    case "respec":
      return `\\yRPG Respec\\n\\wLv.\\y${level} \\w| AP: \\y${num(profile.economy.credits, 0)}`;
    default:
      return `\\yRPG Menu\\n\\wHuman SP: \\y${spH} \\w| Zombie SP: \\y${spZ} \\w| Lv.\\y${level}`;
  }
}

function respecCostLabel(profile, kind) {
  const cost = respecApCost(profile, kind);
  return cost <= 0 ? "FREE" : `${cost} AP`;
}

function buildMenuItems(playerId, profile, view, page) {
  const items = [];
  if (view === "root") {
    items.push({ id: "view:human", label: `\\wHuman Tree \\d(SP: ${getAvailableSp(profile, "human")})`, enabled: true });
    items.push({ id: "view:zombie", label: `\\wZombie Tree \\d(SP: ${getAvailableSp(profile, "zombie")})`, enabled: true });
    items.push({ id: "view:feats", label: `\\wFeats & Progress \\d(${profile.featsUnlocked.length}/${getFeatDefs().length})`, enabled: true });
    items.push({ id: "view:profile", label: "\\wMy Profile Summary", enabled: true });
    items.push({ id: "view:respec", label: "\\yRespec Tree", enabled: true });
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
          label: `\\y${n.name} \\d[ALLOCATED${canRef ? "" : " LOCKED"}]`,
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
      if (pageClamped > 0) items.push({ id: `page:${view}:${pageClamped - 1}`, label: "\\w<- Previous", enabled: true });
      if (pageClamped < totalPages - 1) items.push({ id: `page:${view}:${pageClamped + 1}`, label: "\\wNext ->", enabled: true });
    }
    items.push({ id: "view:root", label: "\\w<- Back", enabled: true });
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
      if (pageClamped > 0) items.push({ id: `page:feats:${pageClamped - 1}`, label: "\\w<- Previous", enabled: true });
      if (pageClamped < totalPages - 1) items.push({ id: `page:feats:${pageClamped + 1}`, label: "\\wNext ->", enabled: true });
    }
    items.push({ id: "view:root", label: "\\w<- Back", enabled: true });
    return { items, totalPages };
  }

  if (view === "profile") {
    const c = profile.career || {};
    const lines = [
      `\\wLevel \\y${num(profile.economy.level, 1)} \\d(XP ${num(profile.economy.xp, 0)})`,
      `\\wCredits \\y${num(profile.economy.credits, 0)}`,
      `\\wHuman SP \\y${getAvailableSp(profile, "human")} \\d(alloc ${profile.rpg.humanAllocated.length})`,
      `\\wZombie SP \\y${getAvailableSp(profile, "zombie")} \\d(alloc ${profile.rpg.zombieAllocated.length})`,
      `\\wEscapes \\y${num(c.escapes, 0)} \\dKills \\y${num(c.kills, 0)} \\dHS \\y${num(c.headshots, 0)}`,
      `\\wBoss kills \\y${num(c.bossKills, 0)} \\dInfects \\y${num(c.infects, 0)} \\dDmg \\y${Math.round(num(c.totalDamage, 0))}`,
    ];
    for (const line of lines) items.push({ id: "info", label: line, enabled: false });
    items.push({ id: "view:root", label: "\\w<- Back", enabled: true });
    return { items, totalPages: 1 };
  }

  if (view === "respec") {
    const rs = canRespecNow(playerId);
    items.push({ id: "respec:human", label: `\\yRespec Human Tree \\d(${respecCostLabel(profile, "full")})`, enabled: rs.ok });
    items.push({ id: "respec:zombie", label: `\\yRespec Zombie Tree \\d(${respecCostLabel(profile, "full")})`, enabled: rs.ok });
    if (!rs.ok) items.push({ id: "info", label: `\\rRespec blocked: ${rs.reason}`, enabled: false });
    items.push({ id: "view:root", label: "\\w<- Back", enabled: true });
    return { items, totalPages: 1 };
  }

  return { items, totalPages: 1 };
}

export function openRpgMenu(playerId, view = "root", page = 0) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot) return false;
  if (!isRpgEnabled()) {
    p.chat("^4[ReZE RPG]^1 The RPG system is currently disabled.");
    return false;
  }
  const profile = profiles.getProfile(playerId);
  if (!profile) {
    p.chat("^4[ReZE RPG]^1 No profile loaded yet — play a round first.");
    return false;
  }
  ensureProfileShape(profile);
  const v = String(view || "root");
  const pg = Math.max(0, num(page, 0) | 0);
  menuState.set(playerId, { view: v, page: pg });
  const { items } = buildMenuItems(playerId, profile, v, pg);
  if (items.length === 0) {
    p.chat("^4[ReZE RPG]^1 Nothing to show here.");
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
    if (!res.ok) p.chat(`^4[ReZE RPG]^1 Cannot allocate: ^3${res.reason}^1`);
    else p.chat(`^4[ReZE RPG]^1 Allocated ^3${parts.slice(2).join(":")}^1 in the ${parts[1]} tree.`);
    openRpgMenu(playerId, st.view, st.page);
    return;
  }
  if (action.startsWith("refund:")) {
    const parts = action.split(":");
    const res = refundNode(playerId, parts[1], parts.slice(2).join(":"));
    if (!res.ok) p.chat(`^4[ReZE RPG]^1 Cannot refund: ^3${res.reason}^1`);
    else p.chat(`^4[ReZE RPG]^1 Refunded ^3${parts.slice(2).join(":")}^1.`);
    openRpgMenu(playerId, st.view, st.page);
    return;
  }
  if (action.startsWith("respec:")) {
    const tree = action.split(":")[1];
    const res = respecTree(playerId, tree);
    if (!res.ok) p.chat(`^4[ReZE RPG]^1 Respec failed: ^3${res.reason}^1`);
    else p.chat(`^4[ReZE RPG]^1 ${tree} tree fully respecced to the hub.`);
    openRpgMenu(playerId, "root", 0);
    return;
  }
}

export function registerRpgMenuListeners({ openRpgMotd }) {
  core.on("open_rpg_menu", (ev) => {
    const pid = resolveId(ev && ev.playerId, ev && ev.player);
    if (pid >= 1) openRpgMotd(pid);
  });

  reze.on("client_command", (ev) => {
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
  });
}
