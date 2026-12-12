/** ReZE admin facade: public API plus command/event orchestration. */

import * as reze from "reze";
import * as commands from "../core/commands.js";
import * as core from "../core/engine.js";
import * as classes from "./classes.js";
import * as shop from "./shop.js";
import { flagsBitsToString, stripQuotes, tokenizeArgs } from "../core/utils.js";
import {
  SAFE_DYNAMIC_VIP_FLAGS,
  filterSafeDynamicFlags,
  getEffectiveUserFlags,
  hasAllFlags,
  initAdminPermissions,
  isAdmin,
  registerDynamicFlagProvider,
  unregisterDynamicFlagProvider,
} from "./admin/permissions.js";
import { godModeSlots } from "./admin/common.js";
import { registerAdminMenuItem } from "./admin/custom_menu.js";
import { openAdminMenu } from "./admin/menus.js";
import { cmdHumanize, cmdInfect, cmdMode, cmdReload, cmdRespawn } from "./admin/commands/core.js";
import { cmdEntDump, cmdStatus } from "./admin/commands/diagnostics.js";
import {
  cmdEndRound,
  cmdGiveAp,
  cmdGiveSp,
  cmdGiveXp,
  cmdGod,
  cmdMapInGame,
  cmdNoclip,
  cmdRestart,
  cmdRpgRespec,
  cmdRpgUnlockFeat,
  cmdSemiclip,
  cmdSetLevel,
  cmdSlay,
  cmdTp,
} from "./admin/commands/playtest.js";

let initialized = false;

export {
  SAFE_DYNAMIC_VIP_FLAGS,
  filterSafeDynamicFlags,
  getEffectiveUserFlags,
  hasAllFlags,
  isAdmin,
  openAdminMenu,
  registerAdminMenuItem,
  registerDynamicFlagProvider,
  unregisterDynamicFlagProvider,
};

/** Return whether the slot currently has admin god mode enabled. */
export function isGodMode(id) {
  return godModeSlots.has(id);
}

function cmdMap(args) {
  const mapName = String((args && args[0]) || "").trim().toLowerCase();
  if (!mapName || !/^[a-z0-9_\-]+$/.test(mapName)) {
    reze.server.print("[ReZE] Usage: amx_map <mapname>   (e.g. amx_map ze_jurassicpark4)");
    return;
  }
  reze.server.print(`[ReZE] Changing map to '${mapName}'...`);
  // Defer to the next tick and use the dedicated pfnChangeLevel API:
  // pfnServerCommand("map"/"changelevel") is rejected with "bad server command"
  // when issued from a plugin.
  reze.setTimeout(() => {
    reze.server.changeMap(mapName);
  }, 0);
}

/**
 * Initialize permissions, menu integrations, god mode, and server/client
 * command handlers. Repeated calls are no-ops.
 */
export function initAdmin() {
  if (initialized) return;
  initialized = true;

  initAdminPermissions();
  commands.setAdminChecker(isAdmin, hasAllFlags);

  // Wire into Unified M Main Menu (`modules/shop.js`)
  shop.setAdminChecker(isAdmin);
  shop.setAdminFlagsChecker((id, bits) => hasAllFlags(id, flagsBitsToString(bits)));
  classes.setClassFlagChecker(hasAllFlags);
  shop.registerMainMenuAction("admin", openAdminMenu);
  core.on("open_admin_menu", (ev) => {
    if (ev && ev.playerId) openAdminMenu(ev.playerId);
  });

  // God mode: zero all damage and veto non-admin infections for godded slots.
  // Cleared on disconnect and round end so it can never leak across rounds.
  reze.on("player_take_damage", (ev) => {
    if (ev.victim && godModeSlots.has(ev.victim.id)) {
      ev.damage = 0;
      ev.cancel();
    }
  });
  core.on("infect_pre", (ev) => {
    if (!ev) return;
    const pid = ev.playerId ?? ev.victim;
    if (pid && godModeSlots.has(pid) && ev.reason !== core.InfectReason.ADMIN) ev.cancel();
  });
  reze.on("player_disconnect", (ev) => {
    if (ev && ev.playerId) godModeSlots.delete(ev.playerId);
  });
  const clearGodMode = () => godModeSlots.clear();
  reze.on("round_end", clearGodMode);
  core.on("round_end", clearGodMode);

  // Server / RCON console commands
  reze.registerCommand("reze_admin", () => openAdminMenu(0));
  reze.registerCommand("reze_infect", (args) => cmdInfect(0, args));
  reze.registerCommand("reze_human", (args) => cmdHumanize(0, args));
  reze.registerCommand("reze_respawn", (args) => cmdRespawn(0, args));
  reze.registerCommand("reze_mode", (args) => cmdMode(0, args));
  reze.registerCommand("reze_reload", () => cmdReload(0));
  reze.registerCommand("reze_status", () => cmdStatus(0));
  reze.registerCommand("reze_entdump", (args) => cmdEntDump(0, args));
  reze.registerCommand("reze_map", (args) => cmdMap(args));
  // Stock AMXX console-command aliases kept working after the zero-AMXX cutover
  reze.registerCommand("amx_map", (args) => cmdMap(args));
  // Admin / playtest commands (economy, RPG, round control, movement, map)
  reze.registerCommand("reze_givexp", (args) => cmdGiveXp(0, args));
  reze.registerCommand("reze_giveap", (args) => cmdGiveAp(0, args));
  reze.registerCommand("reze_givecredits", (args) => cmdGiveAp(0, args));
  reze.registerCommand("reze_setlevel", (args) => cmdSetLevel(0, args));
  reze.registerCommand("reze_givesp", (args) => cmdGiveSp(0, args));
  reze.registerCommand("reze_rpg_respec", (args) => cmdRpgRespec(0, args));
  reze.registerCommand("reze_rpg_unlockfeat", (args) => cmdRpgUnlockFeat(0, args));
  reze.registerCommand("reze_endround", (args) => cmdEndRound(0, args));
  reze.registerCommand("reze_restart", (args) => cmdRestart(0, args));
  reze.registerCommand("reze_rr", (args) => cmdRestart(0, args));
  reze.registerCommand("reze_semiclip", (args) => cmdSemiclip(0, args));
  reze.registerCommand("reze_slay", (args) => cmdSlay(0, args));
  reze.registerCommand("reze_noclip", (args) => cmdNoclip(0, args));
  reze.registerCommand("reze_god", (args) => cmdGod(0, args));
  reze.registerCommand("reze_tp", (args) => cmdTp(0, args));

  // In-game admin chat & console commands
  reze.on("client_command", (ev) => {
    const p = ev.player;
    if (!p || !p.connected || p.bot) return;

    const cmd = (ev.command || "").toLowerCase();
    if (cmd === "reze_admin") {
      openAdminMenu(p.id);
      ev.cancel();
      return;
    }
    if (cmd === "reze_infect") {
      cmdInfect(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_human") {
      cmdHumanize(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_respawn") {
      cmdRespawn(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_mode") {
      cmdMode(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_reload") {
      cmdReload(p.id);
      ev.cancel();
      return;
    }
    if (cmd === "reze_status") {
      cmdStatus(p.id);
      ev.cancel();
      return;
    }
    if (cmd === "reze_entdump") {
      cmdEntDump(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_givexp") {
      cmdGiveXp(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_giveap" || cmd === "reze_givecredits") {
      cmdGiveAp(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_setlevel") {
      cmdSetLevel(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_givesp") {
      cmdGiveSp(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_rpg_respec") {
      cmdRpgRespec(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_rpg_unlockfeat") {
      cmdRpgUnlockFeat(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_endround") {
      cmdEndRound(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_restart" || cmd === "reze_rr") {
      cmdRestart(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_semiclip") {
      cmdSemiclip(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_slay") {
      cmdSlay(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_noclip") {
      cmdNoclip(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_god") {
      cmdGod(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_tp") {
      cmdTp(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_map" || cmd === "amx_map") {
      cmdMapInGame(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }

    if (cmd === "say" || cmd === "say_team") {
      const msg = stripQuotes(ev.args);
      const lower = msg.toLowerCase().trim();
      if (lower === "/zeadmin" || lower === "!zeadmin") {
        openAdminMenu(p.id);
        ev.cancel();
        return;
      }
      // In-game chat aliases: /givexp !givexp /giveap /setlevel /givesp /endround /rr /map ...
      const chatMatch = lower.match(/^([\/!])([a-z_]+)(?:\s+(.*))?$/);
      if (chatMatch) {
        const word = chatMatch[2];
        const args = tokenizeArgs(chatMatch[3] || "");
        switch (word) {
          case "givexp":
            cmdGiveXp(p.id, args);
            ev.cancel();
            return;
          case "giveap":
          case "givecredits":
            cmdGiveAp(p.id, args);
            ev.cancel();
            return;
          case "setlevel":
            cmdSetLevel(p.id, args);
            ev.cancel();
            return;
          case "givesp":
            cmdGiveSp(p.id, args);
            ev.cancel();
            return;
          case "endround":
            cmdEndRound(p.id, args);
            ev.cancel();
            return;
          case "rr":
          case "restart":
            cmdRestart(p.id, args);
            ev.cancel();
            return;
          case "map":
            cmdMapInGame(p.id, args);
            ev.cancel();
            return;
          default:
            break;
        }
      }
    }
  });
}
