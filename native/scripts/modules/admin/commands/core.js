import * as reze from "reze";
import * as cfg from "../../../core/config.js";
import * as core from "../../../core/engine.js";
import { isAdmin, getRequiredConfigFlag } from "../permissions.js";
import { stripQuotes } from "../../../core/utils.js";
import { getActorName, outPrint, padRight } from "../common.js";
import { resolveModeArg, resolveTargetPlayer } from "../targets.js";

export function cmdInfect(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  if (!args || args.length < 1) {
    outPrint(actorId, "Usage: reze_infect <name|#userid|slot>");
    return;
  }

  const target = resolveTargetPlayer(actorId, args[0], true);
  if (!target) return;

  if (core.isZombie(target.id)) {
    outPrint(actorId, "[ReZE] Target is already a zombie.");
    return;
  }

  if (core.infect(target.id, 0, core.InfectReason.ADMIN, false)) {
    const adminName = getActorName(actorId);
    reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${adminName}^1 infected ^3${target.name}^1.`);
    outPrint(actorId, `[ReZE] Infected ${target.name}.`);
  } else {
    outPrint(actorId, "[ReZE] Infection was blocked or invalid.");
  }
}

export function cmdHumanize(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  if (!args || args.length < 1) {
    outPrint(actorId, "Usage: reze_human <name|#userid|slot>");
    return;
  }

  const target = resolveTargetPlayer(actorId, args[0], true);
  if (!target) return;

  if (core.isHuman(target.id)) {
    outPrint(actorId, "[ReZE] Target is already a human.");
    return;
  }

  if (core.humanize(target.id, core.HumanReason.ADMIN)) {
    const adminName = getActorName(actorId);
    reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${adminName}^1 humanized ^3${target.name}^1.`);
    outPrint(actorId, `[ReZE] Humanized ${target.name}.`);
  } else {
    outPrint(actorId, "[ReZE] Humanization was blocked or invalid.");
  }
}

export function cmdRespawn(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  if (!args || args.length < 1) {
    outPrint(actorId, "Usage: reze_respawn <name|#userid|slot> [human|zombie]");
    return;
  }

  const target = resolveTargetPlayer(actorId, args[0], false);
  if (!target) return;

  let asZombie = true;
  const teamArg = args.length >= 2 ? stripQuotes(args[1]).toLowerCase() : "";
  if (teamArg) {
    if (teamArg === "human" || teamArg === "h" || teamArg === "ct") {
      asZombie = false;
    } else if (teamArg === "zombie" || teamArg === "z" || teamArg === "t") {
      asZombie = true;
    }
  } else {
    const st = core.getState();
    if (st === core.State.COUNTDOWN || st === core.State.WARMUP || st === core.State.WAITING) {
      asZombie = false;
    }
  }

  if (core.respawn(target.id, asZombie)) {
    const adminName = getActorName(actorId);
    const label = asZombie ? "Zombie" : "Human";
    reze.hud.chat(
      0,
      `^4[ReZE]^1 Admin ^3${adminName}^1 respawned ^3${target.name}^1 as ^4${label}^1.`
    );
    outPrint(actorId, `[ReZE] Respawned ${target.name} as ${label}.`);
  } else {
    outPrint(actorId, "[ReZE] Failed to respawn target.");
  }
}

export function cmdMode(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }

  const modes = core.getModes();
  if (!args || args.length < 1) {
    const cur = core.getCurrentMode();
    const next = typeof core.getNextMode === "function" ? core.getNextMode() : null;
    outPrint(actorId, `=== ReZE Round Modes (${modes.length} registered) ===`);
    for (const m of modes) {
      const activeTag = cur && cur.id === m.id ? " (ACTIVE)" : "";
      const nextTag = next && next.id === m.id ? " (NEXT)" : "";
      outPrint(actorId, `  [${m.id}] ${padRight(m.key, 16)}  ${m.name}${activeTag}${nextTag}`);
    }
    outPrint(actorId, "Usage: reze_mode <mode_id|key|name|clear>");
    return;
  }

  const arg = stripQuotes(args[0]).toLowerCase();
  if (arg === "clear" || arg === "auto" || arg === "none") {
    core.setNextMode(-1);
    outPrint(actorId, "[ReZE] Cleared forced next round mode (back to automatic selection).");
    return;
  }

  const found = resolveModeArg(args[0]);
  if (!found) {
    outPrint(actorId, `[ReZE] Unknown round mode '${args[0]}'. Run 'reze_mode' with no args to list modes.`);
    return;
  }

  if (core.setNextMode(found.id)) {
    const adminName = getActorName(actorId);
    reze.hud.chat(
      0,
      `^4[ReZE]^1 Admin ^3${adminName}^1 queued next round mode: ^4${found.name}^1.`
    );
    outPrint(actorId, `[ReZE] Queued next round mode: [${found.id}] ${found.name}.`);
  } else {
    outPrint(actorId, `[ReZE] Failed to queue round mode ${found.id}.`);
  }
}

export function cmdReload(actorId) {
  if (!isAdmin(actorId, getRequiredConfigFlag())) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }

  const rev = cfg.reloadConfig();
  const diags = typeof cfg.getDiagnostics === "function" ? cfg.getDiagnostics() : [];
  const adminName = getActorName(actorId);
  if (diags.length > 0) {
    outPrint(
      actorId,
      `[ReZE] Config reload completed with ${diags.length} diagnostic(s) (revision #${rev}). Check server log.`
    );
    reze.hud.chat(
      0,
      `^4[ReZE]^1 Config hot-reloaded by ^3${adminName}^1 (rev ^4#${rev}^1) with ^3${diags.length}^1 diagnostic(s).`
    );
  } else {
    outPrint(actorId, `[ReZE] Config hot-reloaded successfully (revision #${rev}).`);
    reze.hud.chat(
      0,
      `^4[ReZE]^1 Config hot-reloaded by ^3${adminName}^1 (rev ^4#${rev}^1).`
    );
  }
}
