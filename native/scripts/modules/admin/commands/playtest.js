import * as reze from "reze";
import * as core from "../../../core/engine.js";
import * as i18n from "../../../core/i18n.js";
import { MOVETYPE_NOCLIP, MOVETYPE_WALK } from "../../../core/constants.js";
import * as director from "../../director.js";
import * as econ from "../../economy.js";
import * as rpg from "../../../addons/rpg.js";
import { isAdmin, getRequiredConfigFlag } from "../permissions.js";
import { stripQuotes } from "../../../core/utils.js";
import { getActorName, godModeSlots, outPrint } from "../common.js";
import { resolveSingleTarget, resolveTargets } from "../targets.js";

export function cmdGiveXp(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  if (!args || args.length < 2) {
    outPrint(actorId, "Usage: reze_givexp <target|@all|@humans|@zombies|#userid|slot:n|name> <amount>");
    return;
  }
  const amount = Math.floor(Number(stripQuotes(args[1])));
  if (!Number.isFinite(amount) || amount === 0) {
    outPrint(actorId, `[ReZE] Invalid XP amount '${args[1]}'.`);
    return;
  }
  const targets = resolveTargets(actorId, args[0]);
  if (targets.length === 0) {
    outPrint(actorId, `[ReZE] No player matching '${stripQuotes(args[0])}' found.`);
    return;
  }
  for (const t of targets) econ.addXp(t.id, amount, "admin");
  const names = targets.map((t) => t.name).join(", ");
  i18n.broadcastChat("admin.chat_gave_xp", {
    admin: getActorName(actorId),
    amount,
    target: names,
  });
  outPrint(actorId, `[ReZE] Gave ${amount} XP to ${targets.length} player(s): ${names}.`);
}

export function cmdGiveAp(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  if (!args || args.length < 2) {
    outPrint(actorId, "Usage: reze_giveap <target> <amount>   (alias: reze_givecredits)");
    return;
  }
  const amount = Math.floor(Number(stripQuotes(args[1])));
  if (!Number.isFinite(amount) || amount === 0) {
    outPrint(actorId, `[ReZE] Invalid AP amount '${args[1]}'.`);
    return;
  }
  const targets = resolveTargets(actorId, args[0]);
  if (targets.length === 0) {
    outPrint(actorId, `[ReZE] No player matching '${stripQuotes(args[0])}' found.`);
    return;
  }
  for (const t of targets) econ.addCredits(t.id, amount, "admin", true);
  const names = targets.map((t) => t.name).join(", ");
  i18n.broadcastChat("admin.chat_gave_currency", {
    admin: getActorName(actorId),
    amount,
    currency: econ.getCurrencyName(),
    target: names,
  });
  outPrint(actorId, `[ReZE] Gave ${amount} AP to ${targets.length} player(s): ${names}.`);
}

export function cmdSetLevel(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  if (!args || args.length < 2) {
    outPrint(actorId, "Usage: reze_setlevel <target> <level>");
    return;
  }
  const level = Math.floor(Number(stripQuotes(args[1])));
  if (!Number.isFinite(level) || level < 1) {
    outPrint(actorId, `[ReZE] Invalid level '${args[1]}' (must be an integer >= 1).`);
    return;
  }
  const targets = resolveTargets(actorId, args[0]);
  if (targets.length === 0) {
    outPrint(actorId, `[ReZE] No player matching '${stripQuotes(args[0])}' found.`);
    return;
  }
  for (const t of targets) {
    if (typeof econ.setLevel === "function") econ.setLevel(t.id, level, "admin");
  }
  const names = targets.map((t) => t.name).join(", ");
  i18n.broadcastChat("admin.chat_set_level", {
    admin: getActorName(actorId),
    target: names,
    level,
  });
  outPrint(actorId, `[ReZE] Set level ${level} for ${targets.length} player(s): ${names}.`);
}

function normalizeTreeArg(treeArg) {
  const k = String(treeArg || "").toLowerCase();
  if (k === "zombie" || k === "z") return ["zombie"];
  if (k === "both" || k === "all" || k === "") return ["human", "zombie"];
  return ["human"];
}

export function cmdGiveSp(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  if (!args || args.length < 3) {
    outPrint(actorId, "Usage: reze_givesp <target> <human|zombie|both> <amount>");
    return;
  }
  const trees = normalizeTreeArg(args[1]);
  const amount = Math.floor(Number(stripQuotes(args[2])));
  if (!Number.isFinite(amount) || amount === 0) {
    outPrint(actorId, `[ReZE] Invalid SP amount '${args[2]}'.`);
    return;
  }
  const targets = resolveTargets(actorId, args[0]);
  if (targets.length === 0) {
    outPrint(actorId, `[ReZE] No player matching '${stripQuotes(args[0])}' found.`);
    return;
  }
  for (const t of targets) {
    for (const treeKey of trees) rpg.grantBonusSp(t.id, treeKey, amount);
  }
  const names = targets.map((t) => t.name).join(", ");
  i18n.broadcastChat("admin.chat_granted_sp", {
    admin: getActorName(actorId),
    amount,
    trees: trees.join("/"),
    target: names,
  });
  outPrint(actorId, `[ReZE] Granted +${amount} bonus SP (${trees.join("/")}) to ${targets.length} player(s): ${names}.`);
}

export function cmdRpgRespec(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  if (!args || args.length < 1) {
    outPrint(actorId, "Usage: reze_rpg_respec <target> [human|zombie|all]");
    return;
  }
  const trees = normalizeTreeArg(args.length >= 2 ? args[1] : "all");
  const targets = resolveTargets(actorId, args[0]);
  if (targets.length === 0) {
    outPrint(actorId, `[ReZE] No player matching '${stripQuotes(args[0])}' found.`);
    return;
  }
  for (const t of targets) {
    for (const treeKey of trees) rpg.adminRespecPlayer(t.id, treeKey);
  }
  const names = targets.map((t) => t.name).join(", ");
  i18n.broadcastChat("admin.chat_forced_respec_trees", {
    admin: getActorName(actorId),
    trees: trees.join("/"),
    target: names,
  });
  outPrint(actorId, `[ReZE] Forced respec (${trees.join("/")}) for ${targets.length} player(s): ${names}.`);
}

export function cmdRpgUnlockFeat(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  if (!args || args.length < 2) {
    outPrint(actorId, "Usage: reze_rpg_unlockfeat <target> <feat_id|all>");
    return;
  }
  const feat = stripQuotes(args[1]).toLowerCase() || "all";
  const targets = resolveTargets(actorId, args[0]);
  if (targets.length === 0) {
    outPrint(actorId, `[ReZE] No player matching '${stripQuotes(args[0])}' found.`);
    return;
  }
  for (const t of targets) rpg.adminUnlockFeat(t.id, feat);
  const names = targets.map((t) => t.name).join(", ");
  i18n.broadcastChat("admin.chat_unlocked_feat", {
    admin: getActorName(actorId),
    feat,
    target: names,
  });
  outPrint(actorId, `[ReZE] Unlocked feat '${feat}' for ${targets.length} player(s): ${names}.`);
}

export function cmdEndRound(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  const arg = stripQuotes(args && args[0] ? args[0] : "draw").toLowerCase();
  if (!["escape", "humans", "ct", "zombies", "t", "draw"].includes(arg)) {
    outPrint(actorId, "Usage: reze_endround <escape|zombies|draw>");
    return;
  }
  const adminName = getActorName(actorId);
  const label = arg === "escape" || arg === "humans" || arg === "ct" ? "Humans Escaped" : arg === "zombies" || arg === "t" ? "Zombies Infected All" : "Draw";
  i18n.broadcastChat("admin.chat_forced_end_round", { admin: adminName, label });
  core.endRound(arg);
  outPrint(actorId, `[ReZE] Forced round end: ${label}.`);
}

export function cmdRestart(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  let delay = Math.floor(Number(stripQuotes(args && args[0] ? args[0] : "1")));
  if (!Number.isFinite(delay) || delay < 0) delay = 1;
  i18n.broadcastChat("admin.chat_restarting_round", {
    admin: getActorName(actorId),
    delay,
  });
  outPrint(actorId, `[ReZE] Restarting round in ${delay}s...`);
  reze.setTimeout(() => {
    reze.server.command(`sv_restartround ${delay}`);
  }, 0);
}

export function cmdSemiclip(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  const mode = stripQuotes(args && args[0] ? args[0] : "").toLowerCase();
  if (!["off", "humans", "all"].includes(mode)) {
    outPrint(actorId, "Usage: reze_semiclip <off|humans|all>");
    return;
  }
  if (typeof director.setSemiclipMode === "function") {
    director.setSemiclipMode(mode);
  } else {
    reze.semiclip.setMode(mode);
  }
  i18n.broadcastChat("admin.chat_semiclip", {
    admin: getActorName(actorId),
    mode: mode.toUpperCase(),
  });
  outPrint(actorId, `[ReZE] Semiclip mode set to '${mode}'.`);
}

export function cmdSlay(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  if (!args || args.length < 1) {
    outPrint(actorId, "Usage: reze_slay <target>");
    return;
  }
  const target = resolveSingleTarget(actorId, args[0], true);
  if (!target) return;
  target.kill(false);
  i18n.broadcastChat("admin.chat_slayed", {
    admin: getActorName(actorId),
    target: target.name,
  });
  outPrint(actorId, `[ReZE] Slayed ${target.name}.`);
}

export function cmdNoclip(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  const raw = args && args.length >= 1 ? args[0] : "@me";
  const targets = resolveTargets(actorId, raw);
  if (targets.length === 0) {
    outPrint(actorId, `[ReZE] No player matching '${stripQuotes(raw)}' found.`);
    return;
  }
  for (const t of targets) {
    if (!t.alive) {
      outPrint(actorId, `[ReZE] ${t.name} is not alive — noclip skipped.`);
      continue;
    }
    const ent = reze.entities.byId(t.id);
    if (!ent) continue;
    const next = ent.moveType === MOVETYPE_NOCLIP ? MOVETYPE_WALK : MOVETYPE_NOCLIP;
    ent.moveType = next;
    const label = next === MOVETYPE_NOCLIP ? "NOCLIP" : "WALK";
    outPrint(actorId, `[ReZE] ${t.name}: moveType -> ${label} (${next}).`);
    if (t.id === actorId || targets.length === 1) {
      t.chat(`^4[ReZE]^1 Noclip ^3${next === MOVETYPE_NOCLIP ? "ON" : "OFF"}^1.`);
    }
  }
  if (targets.length > 1) {
    i18n.broadcastChat("admin.chat_toggled_noclip", {
      admin: getActorName(actorId),
      count: targets.length,
    });
  }
}

export function cmdGod(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  const raw = args && args.length >= 1 ? args[0] : "@me";
  const targets = resolveTargets(actorId, raw);
  if (targets.length === 0) {
    outPrint(actorId, `[ReZE] No player matching '${stripQuotes(raw)}' found.`);
    return;
  }
  for (const t of targets) {
    if (godModeSlots.has(t.id)) {
      godModeSlots.delete(t.id);
      outPrint(actorId, `[ReZE] God mode OFF for ${t.name}.`);
    } else {
      godModeSlots.add(t.id);
      outPrint(actorId, `[ReZE] God mode ON for ${t.name}.`);
    }
  }
  const names = targets.map((t) => t.name).join(", ");
  i18n.broadcastChat("admin.chat_toggled_god", {
    admin: getActorName(actorId),
    target: names,
  });
}

export function cmdTp(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  if (!args || args.length < 2) {
    outPrint(actorId, "Usage: reze_tp <target> <dest_player | x y z>");
    return;
  }
  let dest = null;
  if (args.length >= 4) {
    const x = Number(stripQuotes(args[1]));
    const y = Number(stripQuotes(args[2]));
    const z = Number(stripQuotes(args[3]));
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      dest = { x, y, z };
    }
  }
  if (!dest) {
    const dp = resolveSingleTarget(actorId, args[1]);
    if (!dp) return;
    dest = { x: dp.origin.x, y: dp.origin.y, z: dp.origin.z };
  }
  const targets = resolveTargets(actorId, args[0]);
  if (targets.length === 0) {
    outPrint(actorId, `[ReZE] No player matching '${stripQuotes(args[0])}' found.`);
    return;
  }
  for (const t of targets) {
    t.origin = { x: dest.x, y: dest.y, z: dest.z };
    t.velocity = { x: 0, y: 0, z: 0 };
  }
  const names = targets.map((t) => t.name).join(", ");
  i18n.broadcastChat("admin.chat_teleported", {
    admin: getActorName(actorId),
    target: names,
    x: Math.round(dest.x),
    y: Math.round(dest.y),
    z: Math.round(dest.z),
  });
  outPrint(
    actorId,
    `[ReZE] Teleported ${targets.length} player(s) (${names}) to (${dest.x.toFixed(1)}, ${dest.y.toFixed(1)}, ${dest.z.toFixed(1)}).`
  );
}

// In-game map change (gated by the config flag, deferred like the console path)
export function cmdMapInGame(actorId, args) {
  if (!isAdmin(actorId, getRequiredConfigFlag())) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  const mapName = String((args && args[0]) || "").trim().toLowerCase();
  if (!mapName || !/^[a-z0-9_\-]+$/.test(mapName)) {
    outPrint(actorId, "Usage: reze_map <mapname>   (e.g. reze_map ze_jurassicpark4)");
    return;
  }
  i18n.broadcastChat("admin.chat_changing_map", {
    admin: getActorName(actorId),
    map: mapName,
  });
  outPrint(actorId, `[ReZE] Changing map to '${mapName}'...`);
  reze.setTimeout(() => {
    reze.server.changeMap(mapName);
  }, 0);
}
