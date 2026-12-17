import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as i18n from "../../core/i18n.js";
import * as director from "../director.js";
import * as econ from "../economy.js";
import * as zoneEditor from "../zone_editor.js";
import * as rpg from "../../addons/rpg.js";
import * as bosses from "../../addons/bosses.js";
import * as lasers from "../../addons/lasers.js";
import * as materia from "../../addons/materia.js";
import * as escalation from "../../addons/escalation.js";
import * as mapvote from "../../addons/mapvote.js";
import { isAdmin, hasAllFlags, getRequiredConfigFlag } from "./permissions.js";
import {
  getCustomAdminItems,
  invokeCustomAdminItem,
  openCustomAdminSubmenu,
} from "./custom_menu.js";
import { clamp } from "./common.js";
import { cmdReload } from "./commands/core.js";
import { cmdStatus } from "./commands/diagnostics.js";
import { cmdRestart } from "./commands/playtest.js";

function openPlayerPicker(adminId, action, title) {
  const admin = reze.players.byId(adminId);
  if (!admin || !admin.connected || admin.bot) return;

  const items = [];
  if (action === "leader") {
    items.push({ id: "0", label: i18n.t(adminId, "admin.clear_leader"), enabled: true });
  }

  const players = reze.players.all().filter((p) => p.connected && !p.hltv);
  let added = 0;
  for (const p of players) {
    if ((action === "infect" || action === "leader") && (!p.alive || !core.isHuman(p.id))) {
      continue;
    }
    if (action === "human" && (!p.alive || !core.isZombie(p.id))) {
      continue;
    }
    if (action === "slay" && !p.alive) {
      continue;
    }
    const statusTag = p.alive ? (core.isZombie(p.id) ? "ZM" : "HM") : "DEAD";
    items.push({
      id: String(p.userId),
      label: `${p.name} \\d[${statusTag}]`,
      enabled: true,
    });
    added++;
  }

  if (added === 0 && action !== "leader") {
    admin.chat(i18n.t(adminId, "admin.no_eligible_players"));
    openAdminMenu(adminId);
    return;
  }

  admin.showMenu(
    { title, items, timeoutSec: 30, exitOption: true },
    (_idx, uidStr) => {
      if (!uidStr) return;
      const uid = Number(uidStr);
      if (action === "leader" && uid === 0) {
        director.setLeader(0);
        i18n.broadcastChat("admin.chat_cleared_leader");
        openAdminMenu(adminId);
        return;
      }

      const target = reze.players.all().find((p) => p.connected && p.userId === uid);
      if (!target) {
        admin.chat(i18n.t(adminId, "admin.player_disconnected"));
        openAdminMenu(adminId);
        return;
      }

      const adminName = admin.name;
      if (action === "infect") {
        if (core.infect(target.id, 0, core.InfectReason.ADMIN, false)) {
          i18n.broadcastChat("admin.chat_infected", { admin: adminName, target: target.name });
        }
      } else if (action === "human") {
        if (core.humanize(target.id, core.HumanReason.ADMIN)) {
          i18n.broadcastChat("admin.chat_humanized", { admin: adminName, target: target.name });
        }
      } else if (action === "respawn_h") {
        if (core.respawn(target.id, false)) {
          i18n.broadcastChat("admin.chat_respawn_human", { admin: adminName, target: target.name });
        }
      } else if (action === "respawn_z") {
        if (core.respawn(target.id, true)) {
          i18n.broadcastChat("admin.chat_respawn_zombie", { admin: adminName, target: target.name });
        }
      } else if (action === "leader") {
        if (director.setLeader(target.id)) {
          i18n.broadcastChat("admin.chat_assigned_leader", { admin: adminName, target: target.name });
        }
      } else if (action === "slay") {
        if (target.alive) {
          target.kill(false);
          i18n.broadcastChat("admin.chat_slayed", { admin: adminName, target: target.name });
        }
      }

      openAdminMenu(adminId);
    }
  );
}

function openModePicker(adminId) {
  const admin = reze.players.byId(adminId);
  if (!admin || !admin.connected || admin.bot) return;

  const modes = core.getModes();
  const next = typeof core.getNextMode === "function" ? core.getNextMode() : null;
  const items = [
    { id: "-1", label: i18n.t(adminId, "admin.mode_auto"), enabled: true },
  ];

  const queuedTag = ` ${i18n.t(adminId, "admin.tag_queued")}`;
  for (const m of modes) {
    const queued = next && next.id === m.id ? queuedTag : "";
    items.push({ id: String(m.id), label: `${m.name}${queued}`, enabled: true });
  }

  admin.showMenu(
    { title: i18n.t(adminId, "admin.title_force_mode"), items, timeoutSec: 30, exitOption: true },
    (_idx, idStr) => {
      if (!idStr) return;
      const modeId = Number(idStr);
      if (modeId < 0) {
        core.setNextMode(-1);
        admin.chat(i18n.t(adminId, "admin.chat_cleared_mode"));
      } else if (core.setNextMode(modeId)) {
        const chosen = modes.find((m) => m.id === modeId);
        i18n.broadcastChat("admin.chat_queued_mode", {
          admin: admin.name,
          mode: chosen ? chosen.name : modeId,
        });
      }
      openAdminMenu(adminId);
    }
  );
}

function openEndRoundMenu(adminId) {
  const admin = reze.players.byId(adminId);
  if (!admin || !admin.connected || admin.bot) return;

  admin.showMenu(
    {
      title: i18n.t(adminId, "admin.title_end_round"),
      items: [
        { id: "escape", label: i18n.t(adminId, "admin.end_escape"), enabled: true },
        { id: "zombies", label: i18n.t(adminId, "admin.end_zombies"), enabled: true },
        { id: "draw", label: i18n.t(adminId, "admin.end_draw"), enabled: true },
      ],
      timeoutSec: 30,
      exitOption: true,
    },
    (_idx, choice) => {
      if (!choice) return;
      if (choice === "escape") core.endRound(core.WinReason.HUMANS_ESCAPED);
      else if (choice === "zombies") core.endRound(core.WinReason.ZOMBIES_INFECTED_ALL);
      else core.endRound(core.WinReason.DRAW);
    }
  );
}

// ---------------------------------------------------------------------------
// 7-Category Admin Menu Submenus (every page stays <= 7 items)
// ---------------------------------------------------------------------------

function menuBackItem(adminId) {
  return { id: "back", label: i18n.t(adminId, "admin.back"), enabled: true };
}

// Generic player picker used by the Economy & RPG / Live Events categories.
function openTargetPicker(adminId, title, onPick) {
  const admin = reze.players.byId(adminId);
  if (!admin || !admin.connected || admin.bot) return;

  const players = reze.players.all().filter((p) => p.connected && !p.hltv);
  const items = players.map((p) => {
    const statusTag = p.alive ? (core.isZombie(p.id) ? "ZM" : "HM") : "DEAD";
    return { id: String(p.userId), label: `${p.name} \\d[${statusTag}]`, enabled: true };
  });
  if (items.length === 0) {
    admin.chat(i18n.t(adminId, "admin.no_players"));
    openAdminMenu(adminId);
    return;
  }

  admin.showMenu({ title, items, timeoutSec: 30, exitOption: true }, (_idx, uidStr) => {
    if (!uidStr) {
      openAdminMenu(adminId);
      return;
    }
    const target = reze.players.all().find((p) => p.connected && p.userId === Number(uidStr));
    if (!target) {
      admin.chat(i18n.t(adminId, "admin.player_disconnected"));
      openAdminMenu(adminId);
      return;
    }
    onPick(target);
  });
}

// Category 1: Players & Teams
function openPlayersMenu(adminId) {
  const p = reze.players.byId(adminId);
  if (!p || !p.connected || p.bot) return;

  const titles = {
    infect: i18n.t(adminId, "admin.pick_infect"),
    human: i18n.t(adminId, "admin.pick_human"),
    respawn_h: i18n.t(adminId, "admin.pick_respawn_h"),
    respawn_z: i18n.t(adminId, "admin.pick_respawn_z"),
    leader: i18n.t(adminId, "admin.pick_leader"),
    slay: i18n.t(adminId, "admin.pick_slay"),
  };
  const items = [
    { id: "infect", label: i18n.t(adminId, "admin.act_infect"), enabled: true },
    { id: "human", label: i18n.t(adminId, "admin.act_human"), enabled: true },
    { id: "respawn_h", label: i18n.t(adminId, "admin.act_respawn_h"), enabled: true },
    { id: "respawn_z", label: i18n.t(adminId, "admin.act_respawn_z"), enabled: true },
    { id: "leader", label: i18n.t(adminId, "admin.act_leader"), enabled: true },
    { id: "slay", label: i18n.t(adminId, "admin.act_slay"), enabled: true },
    ...getCustomAdminItems("players", adminId, hasAllFlags),
    menuBackItem(adminId),
  ];
  p.showMenu(
    { title: i18n.t(adminId, "admin.title_players"), items, timeoutSec: 30, exitOption: true },
    (_idx, action) => {
      if (!action) return;
      if (invokeCustomAdminItem(action, adminId)) return;
      if (action === "back") {
        openAdminMenu(adminId);
        return;
      }
      openPlayerPicker(adminId, action, titles[action] || i18n.t(adminId, "admin.pick_player"));
    }
  );
}

// Category 2: Economy & RPG (preset submenus keep every page <= 7 items)
function openLevelPresetMenu(adminId, target) {
  const admin = reze.players.byId(adminId);
  if (!admin || !admin.connected || admin.bot) return;
  const targetUserId = target.userId;

  const items = [
    { id: "10", label: i18n.t(adminId, "admin.set_level_n", { level: 10 }), enabled: true },
    { id: "25", label: i18n.t(adminId, "admin.set_level_n", { level: 25 }), enabled: true },
    { id: "50", label: i18n.t(adminId, "admin.set_level_n", { level: 50 }), enabled: true },
    menuBackItem(adminId),
  ];
  admin.showMenu(
    { title: i18n.t(adminId, "admin.title_set_level", { name: target.name }), items, timeoutSec: 30, exitOption: true },
    (_idx, lv) => {
      if (!lv) return;
      if (lv === "back") {
        openEconomyMenu(adminId);
        return;
      }
      // Re-resolve by userId: the captured slot may have been recycled meanwhile
      const live = reze.players.all().find((p) => p.connected && p.userId === targetUserId);
      if (!live) {
        admin.chat(i18n.t(adminId, "admin.player_disconnected"));
        openAdminMenu(adminId);
        return;
      }
      const level = Number(lv);
      if (typeof econ.setLevel === "function") econ.setLevel(live.id, level, "admin");
      i18n.broadcastChat("admin.chat_set_level", { admin: admin.name, target: live.name, level });
      admin.chat(i18n.t(adminId, "admin.chat_set_level_self", { target: live.name, level }));
      openAdminMenu(adminId);
    }
  );
}

function openRpgAdminMenu(adminId, target) {
  const admin = reze.players.byId(adminId);
  if (!admin || !admin.connected || admin.bot) return;
  const targetUserId = target.userId;

  const items = [
    { id: "sp5", label: i18n.t(adminId, "admin.rpg_grant_sp5"), enabled: true },
    { id: "respec", label: i18n.t(adminId, "admin.rpg_force_respec"), enabled: true },
    { id: "feats", label: i18n.t(adminId, "admin.rpg_unlock_feats"), enabled: true },
    menuBackItem(adminId),
  ];
  admin.showMenu(
    { title: i18n.t(adminId, "admin.title_rpg_admin", { name: target.name }), items, timeoutSec: 30, exitOption: true },
    (_idx, action) => {
      if (!action) return;
      if (action === "back") {
        openEconomyMenu(adminId);
        return;
      }
      // Re-resolve by userId: the captured slot may have been recycled meanwhile
      const live = reze.players.all().find((p) => p.connected && p.userId === targetUserId);
      if (!live) {
        admin.chat(i18n.t(adminId, "admin.player_disconnected"));
        openAdminMenu(adminId);
        return;
      }
      if (action === "sp5") {
        rpg.grantBonusSp(live.id, "human", 5);
        rpg.grantBonusSp(live.id, "zombie", 5);
        i18n.broadcastChat("admin.chat_granted_sp5", { admin: admin.name, target: live.name });
      } else if (action === "respec") {
        rpg.adminRespecPlayer(live.id, "human");
        rpg.adminRespecPlayer(live.id, "zombie");
        i18n.broadcastChat("admin.chat_forced_respec", { admin: admin.name, target: live.name });
      } else if (action === "feats") {
        rpg.adminUnlockFeat(live.id, "all");
        i18n.broadcastChat("admin.chat_unlocked_feats", { admin: admin.name, target: live.name });
      }
      openAdminMenu(adminId);
    }
  );
}

function openEconomyMenu(adminId) {
  const p = reze.players.byId(adminId);
  if (!p || !p.connected || p.bot) return;

  const items = [
    { id: "give_xp_1000", label: i18n.t(adminId, "admin.give_xp_1000"), enabled: true },
    { id: "give_xp_10000", label: i18n.t(adminId, "admin.give_xp_10000"), enabled: true },
    { id: "give_ap_500", label: i18n.t(adminId, "admin.give_ap_500"), enabled: true },
    { id: "give_ap_2500", label: i18n.t(adminId, "admin.give_ap_2500"), enabled: true },
    { id: "set_level", label: i18n.t(adminId, "admin.act_set_level"), enabled: true },
    { id: "rpg_admin", label: i18n.t(adminId, "admin.act_rpg_admin"), enabled: true },
    ...getCustomAdminItems("economy", adminId, hasAllFlags),
    menuBackItem(adminId),
  ];
  p.showMenu(
    { title: i18n.t(adminId, "admin.title_economy"), items, timeoutSec: 30, exitOption: true },
    (_idx, action) => {
      if (!action) return;
      if (invokeCustomAdminItem(action, adminId)) return;
      if (action === "back") {
        openAdminMenu(adminId);
        return;
      }
      if (action === "give_xp_1000" || action === "give_xp_10000") {
        const amount = action === "give_xp_1000" ? 1000 : 10000;
        openTargetPicker(adminId, i18n.t(adminId, "admin.pick_give_xp", { amount }), (target) => {
          econ.addXp(target.id, amount, "admin");
          i18n.broadcastChat("admin.chat_gave_xp", { admin: p.name, amount, target: target.name });
          openAdminMenu(adminId);
        });
        return;
      }
      if (action === "give_ap_500" || action === "give_ap_2500") {
        const amount = action === "give_ap_500" ? 500 : 2500;
        openTargetPicker(adminId, i18n.t(adminId, "admin.pick_give_ap", { amount }), (target) => {
          econ.addCredits(target.id, amount, "admin", true);
          i18n.broadcastChat("admin.chat_gave_ap", { admin: p.name, amount, target: target.name });
          openAdminMenu(adminId);
        });
        return;
      }
      if (action === "set_level") {
        openTargetPicker(adminId, i18n.t(adminId, "admin.pick_set_level"), (target) => openLevelPresetMenu(adminId, target));
        return;
      }
      if (action === "rpg_admin") {
        openTargetPicker(adminId, i18n.t(adminId, "admin.pick_rpg_admin"), (target) => openRpgAdminMenu(adminId, target));
        return;
      }
    }
  );
}

// Category 3: Round & Modes
function openEscalationMenu(adminId) {
  const admin = reze.players.byId(adminId);
  if (!admin || !admin.connected || admin.bot) return;

  const st = typeof escalation.getEscalationState === "function" ? escalation.getEscalationState() : null;
  const cur = st && Number.isFinite(st.stage) ? st.stage : 1;
  const max = st && Number.isFinite(st.maxStage) && st.maxStage > 0 ? st.maxStage : 5;

  const items = [
    { id: "plus", label: i18n.t(adminId, "admin.esc_plus", { cur, next: Math.min(cur + 1, max) }), enabled: true },
    { id: "reset", label: i18n.t(adminId, "admin.esc_reset"), enabled: true },
    menuBackItem(adminId),
  ];
  admin.showMenu(
    { title: i18n.t(adminId, "admin.title_escalation"), items, timeoutSec: 30, exitOption: true },
    (_idx, action) => {
      if (!action) return;
      if (action === "back") {
        openRoundMenu(adminId);
        return;
      }
      if (action === "plus") {
        const next = Math.min(cur + 1, max);
        escalation.setEscalationStage(next, "admin");
        admin.chat(i18n.t(adminId, "admin.chat_esc_set", { next, max }));
      } else if (action === "reset") {
        escalation.setEscalationStage(1, "admin");
        admin.chat(i18n.t(adminId, "admin.chat_esc_reset"));
      }
      openAdminMenu(adminId);
    }
  );
}

function openSemiclipMenu(adminId) {
  const admin = reze.players.byId(adminId);
  if (!admin || !admin.connected || admin.bot) return;

  const cur =
    typeof director.getSemiclipMode === "function" ? director.getSemiclipMode() : reze.semiclip.getMode();
  const on = (m) => (cur === m ? ` ${i18n.t(adminId, "admin.tag_on")}` : "");
  const items = [
    { id: "all", label: `${i18n.t(adminId, "admin.semiclip_all")}${on("all")}`, enabled: true },
    { id: "humans", label: `${i18n.t(adminId, "admin.semiclip_humans")}${on("humans")}`, enabled: true },
    { id: "off", label: `${i18n.t(adminId, "hud.state_off")}${on("off")}`, enabled: true },
    menuBackItem(adminId),
  ];
  admin.showMenu(
    { title: i18n.t(adminId, "admin.title_semiclip"), items, timeoutSec: 30, exitOption: true },
    (_idx, mode) => {
      if (!mode) return;
      if (mode === "back") {
        openRoundMenu(adminId);
        return;
      }
      if (typeof director.setSemiclipMode === "function") director.setSemiclipMode(mode);
      else reze.semiclip.setMode(mode);
      i18n.broadcastChat("admin.chat_semiclip", { admin: admin.name, mode: mode.toUpperCase() });
      openAdminMenu(adminId);
    }
  );
}

function openRoundMenu(adminId) {
  const p = reze.players.byId(adminId);
  if (!p || !p.connected || p.bot) return;

  const items = [
    { id: "mode", label: i18n.t(adminId, "admin.act_force_mode"), enabled: true },
    { id: "endround", label: i18n.t(adminId, "admin.act_end_round"), enabled: true },
    { id: "restart", label: i18n.t(adminId, "admin.act_restart"), enabled: true },
    { id: "escalation", label: i18n.t(adminId, "admin.act_escalation"), enabled: true },
    { id: "semiclip", label: i18n.t(adminId, "admin.act_semiclip"), enabled: true },
    ...getCustomAdminItems("round", adminId, hasAllFlags),
    menuBackItem(adminId),
  ];
  p.showMenu(
    { title: i18n.t(adminId, "admin.title_round"), items, timeoutSec: 30, exitOption: true },
    (_idx, action) => {
      if (!action) return;
      if (invokeCustomAdminItem(action, adminId)) return;
      switch (action) {
        case "mode":
          openModePicker(adminId);
          break;
        case "endround":
          openEndRoundMenu(adminId);
          break;
        case "restart":
          cmdRestart(adminId, ["1"]);
          openAdminMenu(adminId);
          break;
        case "escalation":
          openEscalationMenu(adminId);
          break;
        case "semiclip":
          openSemiclipMenu(adminId);
          break;
        case "back":
          openAdminMenu(adminId);
          break;
      }
    }
  );
}

// Category 4: 3D Map Studios
function openStudiosMenu(adminId) {
  const p = reze.players.byId(adminId);
  if (!p || !p.connected || p.bot) return;

  const items = [
    { id: "boss", label: i18n.t(adminId, "admin.studio_boss"), enabled: true },
    { id: "laser", label: i18n.t(adminId, "admin.studio_laser"), enabled: true },
    { id: "materia", label: i18n.t(adminId, "admin.studio_materia"), enabled: true },
    menuBackItem(adminId),
  ];
  p.showMenu(
    { title: i18n.t(adminId, "admin.title_studios"), items, timeoutSec: 30, exitOption: true },
    (_idx, action) => {
      if (!action) return;
      if (action === "back") {
        openAdminMenu(adminId);
        return;
      }
      zoneEditor.enterEditor(adminId, action);
    }
  );
}

// Category 5: Live Events & Spawns
function openMateriaTypeMenu(adminId, target) {
  const admin = reze.players.byId(adminId);
  if (!admin || !admin.connected || admin.bot) return;
  const targetUserId = target.userId;

  const types = Array.isArray(materia.MATERIA_TYPES) ? materia.MATERIA_TYPES.slice() : [];
  const items = types.map((t) => ({ id: String(t), label: String(t).toUpperCase(), enabled: true }));
  if (items.length < 7) items.push(menuBackItem(adminId));

  admin.showMenu(
    { title: i18n.t(adminId, "admin.title_give_materia", { name: target.name }), items, timeoutSec: 30, exitOption: true },
    (_idx, type) => {
      if (!type) return;
      if (type === "back") {
        openEventsMenu(adminId);
        return;
      }
      // Re-resolve by userId: the captured slot may have been recycled meanwhile
      const live = reze.players.all().find((p) => p.connected && p.userId === targetUserId);
      if (!live) {
        admin.chat(i18n.t(adminId, "admin.player_disconnected"));
        openAdminMenu(adminId);
        return;
      }
      const inst = materia.giveMateriaToPlayer(live.id, type, { force: true });
      admin.chat(
        inst
          ? i18n.t(adminId, "admin.chat_gave_materia", { type, target: live.name })
          : i18n.t(adminId, "admin.chat_gave_materia_fail", { target: live.name })
      );
      openAdminMenu(adminId);
    }
  );
}

function openEventsMenu(adminId) {
  const p = reze.players.byId(adminId);
  if (!p || !p.connected || p.bot) return;

  const items = [
    { id: "boss_here", label: i18n.t(adminId, "admin.ev_boss_here"), enabled: true },
    { id: "boss_stop", label: i18n.t(adminId, "admin.ev_boss_stop"), enabled: true },
    { id: "laser_here", label: i18n.t(adminId, "admin.ev_laser_here"), enabled: true },
    { id: "laser_stop", label: i18n.t(adminId, "admin.ev_laser_stop"), enabled: true },
    { id: "materia_give", label: i18n.t(adminId, "admin.ev_materia_give"), enabled: true },
    ...getCustomAdminItems("events", adminId, hasAllFlags),
    menuBackItem(adminId),
  ];
  p.showMenu(
    { title: i18n.t(adminId, "admin.title_events"), items, timeoutSec: 30, exitOption: true },
    (_idx, action) => {
      if (!action) return;
      if (invokeCustomAdminItem(action, adminId)) return;
      if (action === "back") {
        openAdminMenu(adminId);
        return;
      }
      switch (action) {
        case "boss_here": {
          const boss = bosses.spawnBossAtPlayer(adminId);
          p.chat(i18n.t(adminId, boss ? "admin.chat_boss_here_ok" : "admin.chat_boss_here_fail"));
          break;
        }
        case "boss_stop":
          bosses.despawnAllBosses();
          i18n.broadcastChat("admin.chat_boss_stopped", { admin: p.name });
          break;
        case "laser_here": {
          const ok = lasers.startGauntletAtPlayer(adminId);
          p.chat(i18n.t(adminId, ok ? "admin.chat_laser_here_ok" : "admin.chat_laser_here_fail"));
          break;
        }
        case "laser_stop":
          lasers.stopGauntlet(false);
          i18n.broadcastChat("admin.chat_laser_stopped", { admin: p.name });
          break;
        case "materia_give":
          openTargetPicker(adminId, i18n.t(adminId, "admin.pick_give_materia"), (target) => openMateriaTypeMenu(adminId, target));
          return; // the picker chain re-opens the menu itself
      }
      openAdminMenu(adminId);
    }
  );
}

// Category 6: Server & Map
function openMapPoolMenu(adminId, page) {
  const admin = reze.players.byId(adminId);
  if (!admin || !admin.connected || admin.bot) return;
  // Map changing requires the dedicated config flag (default "h"), not just
  // general admin access
  if (!isAdmin(adminId, getRequiredConfigFlag())) {
    admin.chat(i18n.t(adminId, "admin.no_map_perm"));
    return;
  }

  let maps = [];
  try {
    const raw = typeof mapvote.getAvailableMaps === "function" ? mapvote.getAvailableMaps() : [];
    if (Array.isArray(raw)) maps = raw.map((m) => String(m)).filter(Boolean);
  } catch (_err) {
    maps = [];
  }
  if (maps.length === 0) maps = [String(reze.server.mapName || "unknown")];

  const PAGE_SIZE = 5; // + "Next Page" + "<- Back" keeps every page <= 7 items
  const totalPages = Math.max(1, Math.ceil(maps.length / PAGE_SIZE));
  const cur = clamp(Number.isFinite(page) ? Math.floor(page) : 0, 0, totalPages - 1);
  const slice = maps.slice(cur * PAGE_SIZE, cur * PAGE_SIZE + PAGE_SIZE);

  const items = slice.map((m) => ({ id: `map:${m}`, label: m, enabled: true }));
  if (cur < totalPages - 1) items.push({ id: `next:${cur + 1}`, label: i18n.t(adminId, "admin.next_page"), enabled: true });
  items.push(menuBackItem(adminId));

  let nextMap = "";
  try {
    const nm = typeof mapvote.getNextMap === "function" ? mapvote.getNextMap() : "";
    if (nm) nextMap = i18n.t(adminId, "admin.map_next_suffix", { map: nm });
  } catch (_err) {}

  admin.showMenu(
    { title: i18n.t(adminId, "admin.title_change_map", { page: cur + 1, pages: totalPages, nextMap }), items, timeoutSec: 30, exitOption: true },
    (_idx, sel) => {
      if (!sel) return;
      if (sel === "back") {
        openServerMenu(adminId);
        return;
      }
      if (sel.startsWith("next:")) {
        openMapPoolMenu(adminId, Number(sel.slice(5)));
        return;
      }
      if (sel.startsWith("map:")) {
        const mapName = sel.slice(4);
        if (!/^[a-z0-9_\-]+$/i.test(mapName)) {
          admin.chat(i18n.t(adminId, "admin.invalid_map"));
          return;
        }
        i18n.broadcastChat("admin.chat_changing_map", { admin: admin.name, map: mapName });
        reze.setTimeout(() => {
          reze.server.changeMap(mapName);
        }, 0);
      }
    }
  );
}

function openServerMenu(adminId) {
  const p = reze.players.byId(adminId);
  if (!p || !p.connected || p.bot) return;

  // Map pool picker is gated on the dedicated config flag (default "h")
  const canChangeMap = isAdmin(adminId, getRequiredConfigFlag());
  const items = [
    ...(canChangeMap ? [{ id: "map_pool", label: i18n.t(adminId, "admin.srv_change_map"), enabled: true }] : []),
    { id: "mapvote", label: i18n.t(adminId, "admin.srv_mapvote"), enabled: true },
    { id: "reload", label: i18n.t(adminId, "admin.srv_reload"), enabled: true },
    { id: "status", label: i18n.t(adminId, "admin.srv_status"), enabled: true },
    ...getCustomAdminItems("server", adminId, hasAllFlags),
    menuBackItem(adminId),
  ];
  p.showMenu(
    { title: i18n.t(adminId, "admin.title_server"), items, timeoutSec: 30, exitOption: true },
    (_idx, action) => {
      if (!action) return;
      if (invokeCustomAdminItem(action, adminId)) return;
      switch (action) {
        case "map_pool":
          // Re-check the flag at selection time (menu may be stale)
          if (isAdmin(adminId, getRequiredConfigFlag())) openMapPoolMenu(adminId, 0);
          return;
        case "mapvote":
          if (typeof mapvote.startMapVote === "function") {
            mapvote.startMapVote(true);
            i18n.broadcastChat("admin.chat_started_mapvote", { admin: p.name });
          } else {
            p.chat(i18n.t(adminId, "admin.mapvote_unavailable"));
          }
          openAdminMenu(adminId);
          break;
        case "reload":
          cmdReload(adminId);
          openAdminMenu(adminId);
          break;
        case "status":
          cmdStatus(adminId);
          p.chat(i18n.t(adminId, "admin.diagnostics_printed"));
          openAdminMenu(adminId);
          break;
        case "back":
          openAdminMenu(adminId);
          break;
      }
    }
  );
}

export function openAdminMenu(id) {
  if (id === 0) {
    reze.server.print(
      "[ReZE] Admin menu is in-game only. Console commands: reze_status reze_mode reze_infect reze_human reze_respawn reze_reload reze_entdump reze_map reze_givexp reze_giveap reze_setlevel reze_givesp reze_rpg_respec reze_rpg_unlockfeat reze_endround reze_restart reze_semiclip reze_slay reze_noclip reze_god reze_tp.\n"
    );
    return false;
  }

  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return false;

  if (!isAdmin(id)) {
    p.chat(i18n.t(id, "admin.no_perm"));
    return false;
  }

  // 7-category single-page root menu: 6 categories + optional Custom Tools + "<- Back to Main Menu"
  const customRootItems = getCustomAdminItems("custom", id, hasAllFlags);
  const items = [
    { id: "players", label: i18n.t(id, "admin.cat_players"), enabled: true },
    { id: "economy", label: i18n.t(id, "admin.cat_economy"), enabled: true },
    { id: "round", label: i18n.t(id, "admin.cat_round"), enabled: true },
    { id: "studios", label: i18n.t(id, "admin.cat_studios"), enabled: true },
    { id: "events", label: i18n.t(id, "admin.cat_events"), enabled: true },
    { id: "server", label: i18n.t(id, "admin.cat_server"), enabled: true },
  ];
  if (customRootItems.length > 0) {
    items.push({ id: "custom", label: i18n.t(id, "admin.cat_custom"), enabled: true });
  }
  items.push({ id: "back_main", label: i18n.t(id, "admin.back_main"), enabled: true });

  p.showMenu(
    { title: i18n.t(id, "admin.title_root"), items, timeoutSec: 30, exitOption: true },
    (_idx, action) => {
      if (!action) return;
      switch (action) {
        case "players":
          openPlayersMenu(id);
          break;
        case "economy":
          openEconomyMenu(id);
          break;
        case "round":
          openRoundMenu(id);
          break;
        case "studios":
          openStudiosMenu(id);
          break;
        case "events":
          openEventsMenu(id);
          break;
        case "server":
          openServerMenu(id);
          break;
        case "custom":
          openCustomAdminSubmenu(id, hasAllFlags, () => openAdminMenu(id));
          break;
        case "back_main":
          core.emit("open_main_menu", { playerId: id });
          break;
      }
    }
  );
  return true;
}
