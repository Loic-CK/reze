import * as reze from "reze";
import * as core from "../../core/engine.js";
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
    items.push({ id: "0", label: "\\rClear Current Leader", enabled: true });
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
    admin.chat("^4[ReZE]^1 No eligible players found.");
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
        reze.hud.chat(0, "^4[ReZE]^1 Admin cleared the current Team Leader.");
        openAdminMenu(adminId);
        return;
      }

      const target = reze.players.all().find((p) => p.connected && p.userId === uid);
      if (!target) {
        admin.chat("^4[ReZE]^1 Selected player is no longer connected.");
        openAdminMenu(adminId);
        return;
      }

      const adminName = admin.name;
      if (action === "infect") {
        if (core.infect(target.id, 0, core.InfectReason.ADMIN, false)) {
          reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${adminName}^1 infected ^3${target.name}^1.`);
        }
      } else if (action === "human") {
        if (core.humanize(target.id, core.HumanReason.ADMIN)) {
          reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${adminName}^1 humanized ^3${target.name}^1.`);
        }
      } else if (action === "respawn_h") {
        if (core.respawn(target.id, false)) {
          reze.hud.chat(
            0,
            `^4[ReZE]^1 Admin ^3${adminName}^1 respawned ^3${target.name}^1 as Human.`
          );
        }
      } else if (action === "respawn_z") {
        if (core.respawn(target.id, true)) {
          reze.hud.chat(
            0,
            `^4[ReZE]^1 Admin ^3${adminName}^1 respawned ^3${target.name}^1 as Zombie.`
          );
        }
      } else if (action === "leader") {
        if (director.setLeader(target.id)) {
          reze.hud.chat(
            0,
            `^4[ReZE]^1 Admin ^3${adminName}^1 assigned ^4${target.name}^1 as Team Leader!`
          );
        }
      } else if (action === "slay") {
        if (target.alive) {
          target.kill(false);
          reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${adminName}^1 slayed ^3${target.name}^1.`);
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
    { id: "-1", label: "\\yAutomatic Selection (Clear Forced)", enabled: true },
  ];

  for (const m of modes) {
    const queued = next && next.id === m.id ? " \\y[QUEUED]" : "";
    items.push({ id: String(m.id), label: `${m.name}${queued}`, enabled: true });
  }

  admin.showMenu(
    { title: "Force Next Round Mode", items, timeoutSec: 30, exitOption: true },
    (_idx, idStr) => {
      if (!idStr) return;
      const modeId = Number(idStr);
      if (modeId < 0) {
        core.setNextMode(-1);
        admin.chat("^4[ReZE]^1 Cleared forced next round mode.");
      } else if (core.setNextMode(modeId)) {
        const chosen = modes.find((m) => m.id === modeId);
        reze.hud.chat(
          0,
          `^4[ReZE]^1 Admin ^3${admin.name}^1 queued next round mode: ^4${chosen ? chosen.name : modeId}^1.`
        );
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
      title: "Force Round End",
      items: [
        { id: "escape", label: "Humans Escaped", enabled: true },
        { id: "zombies", label: "Zombies Infected All", enabled: true },
        { id: "draw", label: "Round Draw", enabled: true },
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

function menuBackItem() {
  return { id: "back", label: "\\r<- Back", enabled: true };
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
    admin.chat("^4[ReZE]^1 No players connected.");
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
      admin.chat("^4[ReZE]^1 Selected player is no longer connected.");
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
    infect: "Select Human to Infect",
    human: "Select Zombie to Humanize",
    respawn_h: "Respawn as Human",
    respawn_z: "Respawn as Zombie",
    leader: "Assign / Clear Leader",
    slay: "Slay Player",
  };
  const items = [
    { id: "infect", label: "Infect", enabled: true },
    { id: "human", label: "Humanize", enabled: true },
    { id: "respawn_h", label: "Respawn Human", enabled: true },
    { id: "respawn_z", label: "Respawn Zombie", enabled: true },
    { id: "leader", label: "Assign / Clear Leader", enabled: true },
    { id: "slay", label: "Slay Player", enabled: true },
    ...getCustomAdminItems("players", adminId, hasAllFlags),
    menuBackItem(),
  ];
  p.showMenu(
    { title: "Players & Teams", items, timeoutSec: 30, exitOption: true },
    (_idx, action) => {
      if (!action) return;
      if (invokeCustomAdminItem(action, adminId)) return;
      if (action === "back") {
        openAdminMenu(adminId);
        return;
      }
      openPlayerPicker(adminId, action, titles[action] || "Select Player");
    }
  );
}

// Category 2: Economy & RPG (preset submenus keep every page <= 7 items)
function openLevelPresetMenu(adminId, target) {
  const admin = reze.players.byId(adminId);
  if (!admin || !admin.connected || admin.bot) return;
  const targetUserId = target.userId;

  const items = [
    { id: "10", label: "Set Level 10", enabled: true },
    { id: "25", label: "Set Level 25", enabled: true },
    { id: "50", label: "Set Level 50", enabled: true },
    menuBackItem(),
  ];
  admin.showMenu(
    { title: `Set Level — ${target.name}`, items, timeoutSec: 30, exitOption: true },
    (_idx, lv) => {
      if (!lv) return;
      if (lv === "back") {
        openEconomyMenu(adminId);
        return;
      }
      // Re-resolve by userId: the captured slot may have been recycled meanwhile
      const live = reze.players.all().find((p) => p.connected && p.userId === targetUserId);
      if (!live) {
        admin.chat("^4[ReZE]^1 Selected player is no longer connected.");
        openAdminMenu(adminId);
        return;
      }
      const level = Number(lv);
      if (typeof econ.setLevel === "function") econ.setLevel(live.id, level, "admin");
      reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${admin.name}^1 set ^3${live.name}^1 to ^4Level ${level}^1.`);
      admin.chat(`^4[ReZE]^1 ${live.name} is now level ^4${level}^1.`);
      openAdminMenu(adminId);
    }
  );
}

function openRpgAdminMenu(adminId, target) {
  const admin = reze.players.byId(adminId);
  if (!admin || !admin.connected || admin.bot) return;
  const targetUserId = target.userId;

  const items = [
    { id: "sp5", label: "Grant +5 Bonus SP (Both)", enabled: true },
    { id: "respec", label: "Force Respec (Both Trees)", enabled: true },
    { id: "feats", label: "Unlock All Feats", enabled: true },
    menuBackItem(),
  ];
  admin.showMenu(
    { title: `RPG Admin — ${target.name}`, items, timeoutSec: 30, exitOption: true },
    (_idx, action) => {
      if (!action) return;
      if (action === "back") {
        openEconomyMenu(adminId);
        return;
      }
      // Re-resolve by userId: the captured slot may have been recycled meanwhile
      const live = reze.players.all().find((p) => p.connected && p.userId === targetUserId);
      if (!live) {
        admin.chat("^4[ReZE]^1 Selected player is no longer connected.");
        openAdminMenu(adminId);
        return;
      }
      if (action === "sp5") {
        rpg.grantBonusSp(live.id, "human", 5);
        rpg.grantBonusSp(live.id, "zombie", 5);
        reze.hud.chat(
          0,
          `^4[ReZE]^1 Admin ^3${admin.name}^1 granted ^4+5 Bonus SP^1 (both trees) to ^3${live.name}^1.`
        );
      } else if (action === "respec") {
        rpg.adminRespecPlayer(live.id, "human");
        rpg.adminRespecPlayer(live.id, "zombie");
        reze.hud.chat(
          0,
          `^4[ReZE]^1 Admin ^3${admin.name}^1 forced a respec (both trees) for ^3${live.name}^1.`
        );
      } else if (action === "feats") {
        rpg.adminUnlockFeat(live.id, "all");
        reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${admin.name}^1 unlocked ^4all feats^1 for ^3${live.name}^1.`);
      }
      openAdminMenu(adminId);
    }
  );
}

function openEconomyMenu(adminId) {
  const p = reze.players.byId(adminId);
  if (!p || !p.connected || p.bot) return;

  const items = [
    { id: "give_xp_1000", label: "Give +1,000 XP", enabled: true },
    { id: "give_xp_10000", label: "Give +10,000 XP", enabled: true },
    { id: "give_ap_500", label: "Give +500 AP", enabled: true },
    { id: "give_ap_2500", label: "Give +2,500 AP", enabled: true },
    { id: "set_level", label: "Set Level (10 / 25 / 50)", enabled: true },
    { id: "rpg_admin", label: "Bonus SP / Respec / Feats", enabled: true },
    ...getCustomAdminItems("economy", adminId, hasAllFlags),
    menuBackItem(),
  ];
  p.showMenu(
    { title: "Economy & RPG", items, timeoutSec: 30, exitOption: true },
    (_idx, action) => {
      if (!action) return;
      if (invokeCustomAdminItem(action, adminId)) return;
      if (action === "back") {
        openAdminMenu(adminId);
        return;
      }
      if (action === "give_xp_1000" || action === "give_xp_10000") {
        const amount = action === "give_xp_1000" ? 1000 : 10000;
        openTargetPicker(adminId, `Give +${amount} XP — Select Player`, (target) => {
          econ.addXp(target.id, amount, "admin");
          reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${p.name}^1 gave ^4${amount} XP^1 to ^3${target.name}^1.`);
          openAdminMenu(adminId);
        });
        return;
      }
      if (action === "give_ap_500" || action === "give_ap_2500") {
        const amount = action === "give_ap_500" ? 500 : 2500;
        openTargetPicker(adminId, `Give +${amount} AP — Select Player`, (target) => {
          econ.addCredits(target.id, amount, "admin", true);
          reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${p.name}^1 gave ^4${amount} AP^1 to ^3${target.name}^1.`);
          openAdminMenu(adminId);
        });
        return;
      }
      if (action === "set_level") {
        openTargetPicker(adminId, "Set Level — Select Player", (target) => openLevelPresetMenu(adminId, target));
        return;
      }
      if (action === "rpg_admin") {
        openTargetPicker(adminId, "RPG Admin — Select Player", (target) => openRpgAdminMenu(adminId, target));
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
    { id: "plus", label: `Stage +1  (${cur} -> ${Math.min(cur + 1, max)})`, enabled: true },
    { id: "reset", label: "Reset to Stage 1", enabled: true },
    menuBackItem(),
  ];
  admin.showMenu(
    { title: "Escalation Stage", items, timeoutSec: 30, exitOption: true },
    (_idx, action) => {
      if (!action) return;
      if (action === "back") {
        openRoundMenu(adminId);
        return;
      }
      if (action === "plus") {
        const next = Math.min(cur + 1, max);
        escalation.setEscalationStage(next, "admin");
        admin.chat(`^4[ReZE]^1 Escalation stage set to ^3${next}/${max}^1.`);
      } else if (action === "reset") {
        escalation.setEscalationStage(1, "admin");
        admin.chat("^4[ReZE]^1 Escalation stage reset to ^31^1.");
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
  const on = (m) => (cur === m ? " \\y[ON]" : "");
  const items = [
    { id: "all", label: `All${on("all")}`, enabled: true },
    { id: "humans", label: `Humans${on("humans")}`, enabled: true },
    { id: "off", label: `OFF${on("off")}`, enabled: true },
    menuBackItem(),
  ];
  admin.showMenu(
    { title: "Semiclip", items, timeoutSec: 30, exitOption: true },
    (_idx, mode) => {
      if (!mode) return;
      if (mode === "back") {
        openRoundMenu(adminId);
        return;
      }
      if (typeof director.setSemiclipMode === "function") director.setSemiclipMode(mode);
      else reze.semiclip.setMode(mode);
      reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${admin.name}^1 set Semiclip: ^3${mode.toUpperCase()}^1.`);
      openAdminMenu(adminId);
    }
  );
}

function openRoundMenu(adminId) {
  const p = reze.players.byId(adminId);
  if (!p || !p.connected || p.bot) return;

  const items = [
    { id: "mode", label: "Force Next Mode", enabled: true },
    { id: "endround", label: "Force Round End", enabled: true },
    { id: "restart", label: "Restart Round (1s)", enabled: true },
    { id: "escalation", label: "Escalation Stage (+1 / Reset)", enabled: true },
    { id: "semiclip", label: "Semiclip: All / Humans / OFF", enabled: true },
    ...getCustomAdminItems("round", adminId, hasAllFlags),
    menuBackItem(),
  ];
  p.showMenu(
    { title: "Round & Modes", items, timeoutSec: 30, exitOption: true },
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
    { id: "boss", label: "Boss Studio (/bossedit)", enabled: true },
    { id: "laser", label: "Laser Studio (/laseredit)", enabled: true },
    { id: "materia", label: "Materia Studio (/materiaedit)", enabled: true },
    menuBackItem(),
  ];
  p.showMenu(
    { title: "3D Map Studios", items, timeoutSec: 30, exitOption: true },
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
  if (items.length < 7) items.push(menuBackItem());

  admin.showMenu(
    { title: `Give Materia — ${target.name}`, items, timeoutSec: 30, exitOption: true },
    (_idx, type) => {
      if (!type) return;
      if (type === "back") {
        openEventsMenu(adminId);
        return;
      }
      // Re-resolve by userId: the captured slot may have been recycled meanwhile
      const live = reze.players.all().find((p) => p.connected && p.userId === targetUserId);
      if (!live) {
        admin.chat("^4[ReZE]^1 Selected player is no longer connected.");
        openAdminMenu(adminId);
        return;
      }
      const inst = materia.giveMateriaToPlayer(live.id, type, { force: true });
      admin.chat(
        inst
          ? `^4[ReZE]^1 Gave ^3${type}^1 materia to ^3${live.name}^1.`
          : `^4[ReZE]^1 Failed to give materia to ${live.name}.`
      );
      openAdminMenu(adminId);
    }
  );
}

function openEventsMenu(adminId) {
  const p = reze.players.byId(adminId);
  if (!p || !p.connected || p.bot) return;

  const items = [
    { id: "boss_here", label: "Spawn Boss Here", enabled: true },
    { id: "boss_stop", label: "Stop Active Bosses", enabled: true },
    { id: "laser_here", label: "Start Lasers Here", enabled: true },
    { id: "laser_stop", label: "Stop Active Lasers", enabled: true },
    { id: "materia_give", label: "Give Materia to Player", enabled: true },
    ...getCustomAdminItems("events", adminId, hasAllFlags),
    menuBackItem(),
  ];
  p.showMenu(
    { title: "Live Events & Spawns", items, timeoutSec: 30, exitOption: true },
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
          p.chat(boss ? "^4[ReZE]^1 Boss spawned here." : "^4[ReZE]^1 Boss spawn failed.");
          break;
        }
        case "boss_stop":
          bosses.despawnAllBosses();
          reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${p.name}^1 stopped all active bosses.`);
          break;
        case "laser_here": {
          const ok = lasers.startGauntletAtPlayer(adminId);
          p.chat(ok ? "^4[ReZE]^1 Laser gauntlet started here." : "^4[ReZE]^1 Could not start the laser gauntlet.");
          break;
        }
        case "laser_stop":
          lasers.stopGauntlet(false);
          reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${p.name}^1 stopped the active laser gauntlet.`);
          break;
        case "materia_give":
          openTargetPicker(adminId, "Give Materia — Select Player", (target) => openMateriaTypeMenu(adminId, target));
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
    admin.chat("^4[ReZE]^1 You do not have permission to change the map.");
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
  if (cur < totalPages - 1) items.push({ id: `next:${cur + 1}`, label: "\\yNext Page ->", enabled: true });
  items.push(menuBackItem());

  let nextMap = "";
  try {
    const nm = typeof mapvote.getNextMap === "function" ? mapvote.getNextMap() : "";
    if (nm) nextMap = ` | Next: ${nm}`;
  } catch (_err) {}

  admin.showMenu(
    { title: `Change Map (${cur + 1}/${totalPages})${nextMap}`, items, timeoutSec: 30, exitOption: true },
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
          admin.chat("^4[ReZE]^1 Invalid map name.");
          return;
        }
        reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${admin.name}^1 is changing the map to ^4${mapName}^1...`);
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
    ...(canChangeMap ? [{ id: "map_pool", label: "Change Map (Pool Picker)", enabled: true }] : []),
    { id: "mapvote", label: "Start Map Vote Now", enabled: true },
    { id: "reload", label: "Hot-Reload Configs", enabled: true },
    { id: "status", label: "Print Engine Status", enabled: true },
    ...getCustomAdminItems("server", adminId, hasAllFlags),
    menuBackItem(),
  ];
  p.showMenu(
    { title: "Server & Map", items, timeoutSec: 30, exitOption: true },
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
            reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${p.name}^1 started a map vote now!`);
          } else {
            p.chat("^4[ReZE]^1 Map vote is not available.");
          }
          openAdminMenu(adminId);
          break;
        case "reload":
          cmdReload(adminId);
          openAdminMenu(adminId);
          break;
        case "status":
          cmdStatus(adminId);
          p.chat("^4[ReZE]^1 Diagnostics printed to your console.");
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
    p.chat("^4[ReZE]^1 You do not have permission to open the Admin Menu.");
    return false;
  }

  // 7-category single-page root menu: 6 categories + optional Custom Tools + "<- Back to Main Menu"
  const customRootItems = getCustomAdminItems("custom", id, hasAllFlags);
  const items = [
    { id: "players", label: "\\yPlayers & Teams", enabled: true },
    { id: "economy", label: "\\yEconomy & RPG", enabled: true },
    { id: "round", label: "\\yRound & Modes", enabled: true },
    { id: "studios", label: "\\y3D Map Studios", enabled: true },
    { id: "events", label: "\\yLive Events & Spawns", enabled: true },
    { id: "server", label: "\\yServer & Map", enabled: true },
  ];
  if (customRootItems.length > 0) {
    items.push({ id: "custom", label: "\\yCustom Tools", enabled: true });
  }
  items.push({ id: "back_main", label: "\\r<- Back to Main Menu", enabled: true });

  p.showMenu(
    { title: "ReZE Admin Menu", items, timeoutSec: 30, exitOption: true },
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
