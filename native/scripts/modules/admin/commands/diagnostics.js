import * as reze from "reze";
import * as cfg from "../../../core/config.js";
import * as core from "../../../core/engine.js";
import * as classes from "../../classes.js";
import * as director from "../../director.js";
import * as econ from "../../economy.js";
import * as shop from "../../shop.js";
import * as mapprofile from "../../mapprofile.js";
import { isAdmin, getRequiredConfigFlag } from "../permissions.js";
import { stripQuotes } from "../../../core/utils.js";
import { clamp, getStateName, outPrint, padLeft, padRight, safeClassName, safePlayerStat } from "../common.js";

const DEFAULT_DUMP_CLASSES = [
  "func_button",
  "trigger_once",
  "trigger_multiple",
  "game_text",
  "func_breakable",
  "multi_manager",
];

export function cmdStatus(actorId) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }

  const mapName = reze.server.mapName || "(unknown)";
  const api = reze.server.apiVersions;
  const rev = cfg.getRevision();
  const state = core.getState();
  const stateName = getStateName(state);
  const roundNum = core.getRoundNumber();
  const roundElapsed = typeof core.getRoundElapsed === "function" ? core.getRoundElapsed() : reze.server.roundElapsed;
  const stateLeft = core.getStateTimeLeft();
  const curMode = core.getCurrentMode();
  const nextMode = typeof core.getNextMode === "function" ? core.getNextMode() : null;
  const counts = core.getCounts();

  outPrint(actorId, "================ ReZE Engine Status ================");
  outPrint(
    actorId,
    `Version      : Native v${reze.server.version} (ReHLDS ${api.rehldsMajor}.${api.rehldsMinor} / ReGameDLL ${api.regameMajor}.${api.regameMinor}) | Map: ${mapName} | Config Rev: #${rev}`
  );
  outPrint(
    actorId,
    `State        : ${stateName} | Round: #${roundNum} | Elapsed: ${roundElapsed.toFixed(1)}s | StateLeft: ${stateLeft.toFixed(1)}s`
  );
  outPrint(
    actorId,
    `Round Mode   : ${curMode ? `${curMode.name} (id=${curMode.id})` : "None (id=-1)"} | Next: ${nextMode ? nextMode.name : "Auto"}`
  );
  outPrint(
    actorId,
    `Players      : Active=${counts.active} | Alive Humans=${counts.aliveHumans} | Alive Zombies=${counts.aliveZombies}`
  );

  // Director diagnostics
  const leaderId = director.getLeader();
  const leaderPlayer = leaderId > 0 ? reze.players.byId(leaderId) : null;
  const leaderName = leaderPlayer && leaderPlayer.connected ? leaderPlayer.name : "None";
  const semiMode = typeof director.getSemiclipMode === "function" ? director.getSemiclipMode() : reze.semiclip.getMode();
  const stage = director.getStage();
  const stageName = typeof director.getStageName === "function" ? director.getStageName() : `Stage ${stage}`;
  outPrint(
    actorId,
    `Director     : Stage=${stage} (${stageName || "default"}) | Semiclip=${semiMode === "off" ? "OFF" : "ON"} | Leader=${leaderName}`
  );

  const def = director.getDefendState();
  if (def && def.active && def.remaining > 0) {
    outPrint(actorId, `Defend Timer : ACTIVE [${def.label}] ${def.remaining.toFixed(1)}s left`);
  } else {
    outPrint(actorId, "Defend Timer : Inactive");
  }

  const boss = director.getBossState();
  if (boss && boss.active && boss.hp > 0) {
    outPrint(
      actorId,
      `Active Boss  : ${boss.name} (ent=${boss.ent}) ${Math.round(boss.hp)} / ${Math.round(boss.maxHp)} HP`
    );
  } else {
    outPrint(actorId, "Active Boss  : None");
  }

  // BSP v30 & Registries summary
  const bspData = reze.bsp.getMapData();
  const modesCount = core.getModes().length;
  let classesH = 0;
  let classesZ = 0;
  try {
    classesH = (classes.getClasses(core.Team.HUMAN) || []).length;
    classesZ = (classes.getClasses(core.Team.ZOMBIE) || []).length;
  } catch (_err) {
    // ignore if classes registry unavailable
  }
  const shopItems = shop.getItems().length;
  const shopSkills = shop.getSkills().length;

  outPrint(
    actorId,
    `Registries   : Modes=${modesCount} | Classes=${classesH + classesZ} (H:${classesH} Z:${classesZ}) | Shop=${shopItems} items, ${shopSkills} skills`
  );
  outPrint(
    actorId,
    `BSP v30      : valid=${bspData.valid} | entities=${bspData.entities.length} | objectives=${bspData.objectives.length} | parse=${bspData.parseTimeMs.toFixed(2)}ms`
  );
  const prof = mapprofile.getProfile();
  if (prof && prof.valid) {
    const profBalance = prof.balance || mapprofile.getBalance(prof);
    if (profBalance) {
      outPrint(
        actorId,
        `Map Profile  : win=${profBalance.winCondition} | stages=${(prof.stages || []).length} | escape=${profBalance.escapeCount} | spawns=${prof.spawns ? prof.spawns.count : 0} | difficulty=${profBalance.difficultyScore}`
      );
    }
  }

  // Connected players table with clean 6-digit HP formatting (handles 20,000+ HP cleanly!)
  const players = reze.players.all().filter((p) => p.connected && !p.hltv);
  if (players.length > 0) {
    outPrint(actorId, `---- Connected Players (${players.length}) ----`);
    const statSpeed = classes.Stat?.SPEED ?? "speed";
    const statGravity = classes.Stat?.GRAVITY ?? "gravity";
    const statKb = classes.Stat?.KNOCKBACK_TAKEN ?? "knockback_taken";

    for (const p of players) {
      const teamTag = core.isZombie(p.id) ? "ZM" : core.isHuman(p.id) ? "HM" : "SP";
      const aliveTag = p.alive ? "A" : "D";
      const hp = p.alive ? Math.round(p.health) : 0;
      const clsName = safeClassName(p.id);
      const spd = safePlayerStat(p, statSpeed, p.maxSpeed || 250);
      const grav = safePlayerStat(p, statGravity, p.gravity || 1.0);
      const kb = safePlayerStat(p, statKb, 1.0);
      const cr = econ.getCredits(p.id);
      const lvl = econ.getLevel(p.id);

      outPrint(
        actorId,
        `  #${padRight(p.userId, 2)} ${padRight(p.name.slice(0, 18), 18)} [${teamTag}/${aliveTag}] Class:${padRight(clsName.slice(0, 14), 14)} HP:${padRight(hp, 6)} Spd:${padLeft(Math.round(spd), 3)} Grav:${grav.toFixed(2)} KB:${kb.toFixed(2)} Lv:${lvl} Cr:${cr}`
      );
    }
  }

  outPrint(actorId, "====================================================");
}

export function cmdEntDump(actorId, args) {
  if (!isAdmin(actorId, getRequiredConfigFlag())) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }

  let filterArg = args && args.length >= 1 ? stripQuotes(args[0]) : "";
  let pageArg = args && args.length >= 2 ? Number(stripQuotes(args[1])) : NaN;
  // `reze_entdump 2` (single numeric arg) means page 2 with a match-all filter
  if (args && args.length === 1 && /^\d+$/.test(filterArg)) {
    pageArg = Number(filterArg);
    filterArg = "";
  }
  // `*` / `all` are explicit match-all filters, e.g. `reze_entdump * 2`
  if (filterArg === "*" || filterArg.toLowerCase() === "all") {
    filterArg = "";
  }
  const filter = filterArg;
  const filterLower = filter.toLowerCase();
  const mapName = reze.server.mapName || "(unknown)";
  const bspData = reze.bsp.getMapData();

  // Collect every output line first: the server console gets the full dump,
  // in-game clients get a paginated view (see the bottom of this function).
  const lines = [];
  lines.push(
    `=== ReZE Entity Dump: ${mapName} (filter: '${filter || "all ZE entities"}') ===`
  );

  // Part 1: Native C++ BSP v30 Entity Graph (exact brush centroids & output chains!)
  let bspMatched = 0;
  if (bspData && bspData.valid && bspData.entities.length > 0) {
    lines.push(
      `-- BSP v30 Entity Graph (${bspData.entities.length} total, ${bspData.objectives.length} objectives, ${bspData.parseTimeMs.toFixed(2)}ms) --`
    );
    lines.push(
      `${padRight("BSP#", 5)} ${padRight("CLASSNAME", 18)} ${padRight("TARGETNAME", 22)} ${padRight("TARGET", 18)} ${padRight("CENTROID (x, y, z)", 24)} EXTRA`
    );

    for (const ent of bspData.entities) {
      const clsLower = (ent.classname || "").toLowerCase();
      const tnameLower = (ent.targetname || "").toLowerCase();
      const tgtLower = (ent.target || "").toLowerCase();
      const msgLower = (ent.message || "").toLowerCase();

      if (!filterLower) {
        if (!DEFAULT_DUMP_CLASSES.includes(clsLower)) continue;
      } else {
        if (
          !clsLower.includes(filterLower) &&
          !tnameLower.includes(filterLower) &&
          !tgtLower.includes(filterLower) &&
          !msgLower.includes(filterLower)
        ) {
          continue;
        }
      }

      const pos = ent.hasBrushBounds ? ent.centroid : ent.origin;
      const posStr = `(${padLeft(Math.round(pos.x), 6)}, ${padLeft(Math.round(pos.y), 6)}, ${padLeft(Math.round(pos.z), 6)})`;

      const extras = [];
      if (ent.message) extras.push(`msg="${ent.message}"`);
      if (clsLower === "func_breakable" || ent.health > 0) extras.push(`hp=${Math.round(ent.health)}`);
      if (ent.outputs && ent.outputs.length > 0) {
        const links = ent.outputs
          .slice(0, 4)
          .map((o) => (o.delaySec > 0 ? `${o.target}@${o.delaySec.toFixed(1)}s` : o.target))
          .join(",");
        extras.push(`out=[${links}${ent.outputs.length > 4 ? ",..." : ""}]`);
      }

      lines.push(
        `${padRight(ent.bspIndex, 5)} ${padRight(ent.classname, 18)} ${padRight(ent.targetname || "-", 22)} ${padRight(ent.target || "-", 18)} ${padRight(posStr, 24)} ${extras.join(" ")}`
      );
      bspMatched++;
    }

    if (bspData.objectives.length > 0) {
      lines.push(`-- Auto-Detected ZE Objectives (${bspData.objectives.length}) --`);
      for (const obj of bspData.objectives) {
        const tag = obj.isEscape ? "ESCAPE" : obj.defendSeconds > 0 ? `DEFEND ${obj.defendSeconds}s` : "OBJ";
        lines.push(
          `  #${obj.order} [${tag}] ${obj.classname} (${obj.targetname || "-"}) "${obj.label}" @ (${Math.round(obj.position.x)}, ${Math.round(obj.position.y)}, ${Math.round(obj.position.z)})`
        );
      }
    }
  }

  // Part 2: Live Runtime Entities (live HP, dynamic triggers, non-BSP spawns)
  let liveMatched = 0;
  const classesToScan = [];
  if (!filterLower) {
    classesToScan.push(...DEFAULT_DUMP_CLASSES);
  } else {
    const matchedDefaults = DEFAULT_DUMP_CLASSES.filter((c) => c.includes(filterLower));
    if (matchedDefaults.length > 0) {
      classesToScan.push(...matchedDefaults);
    } else {
      // Try exact classname first, else scan default ZE classes with substring filter
      const direct = reze.entities.findByClass(filter);
      if (direct.length > 0) {
        classesToScan.push(filter);
      } else {
        classesToScan.push(...DEFAULT_DUMP_CLASSES);
      }
    }
  }

  const subFilter =
    filterLower &&
    !DEFAULT_DUMP_CLASSES.some((c) => c.includes(filterLower)) &&
    classesToScan[0] !== filter
      ? filterLower
      : "";

  const liveLines = [];
  for (const cls of classesToScan) {
    const ents = reze.entities.findByClass(cls);
    for (const e of ents) {
      if (!e || !e.valid) continue;
      const tname = e.targetname || "";
      const tgt = e.target || "";
      const msg = e.message || "";
      if (
        subFilter &&
        !tname.toLowerCase().includes(subFilter) &&
        !tgt.toLowerCase().includes(subFilter) &&
        !msg.toLowerCase().includes(subFilter)
      ) {
        continue;
      }

      let pos = e.origin;
      if (pos.x === 0 && pos.y === 0 && pos.z === 0) {
        pos = {
          x: (e.mins.x + e.maxs.x) * 0.5,
          y: (e.mins.y + e.maxs.y) * 0.5,
          z: (e.mins.z + e.maxs.z) * 0.5,
        };
      }
      const posStr = `(${padLeft(Math.round(pos.x), 6)}, ${padLeft(Math.round(pos.y), 6)}, ${padLeft(Math.round(pos.z), 6)})`;
      let extra = "";
      if (cls === "game_text" && msg) extra = `msg="${msg}"`;
      else if (cls === "func_breakable") extra = `hp=${Math.round(e.health)}`;

      liveLines.push(
        `${padRight(e.id, 5)} ${padRight(cls, 18)} ${padRight(tname || "-", 22)} ${padRight(tgt || "-", 18)} ${padRight(posStr, 24)} ${extra}`
      );
      liveMatched++;
    }
  }

  lines.push(`-- Live Runtime Entities (${liveMatched} matching) --`);
  if (liveLines.length > 0) {
    lines.push(
      `${padRight("ENT", 5)} ${padRight("CLASSNAME", 18)} ${padRight("TARGETNAME", 22)} ${padRight("TARGET", 18)} ${padRight("ORIGIN (x, y, z)", 24)} EXTRA`
    );
    for (const line of liveLines) {
      lines.push(line);
    }
  }

  lines.push(`=== Total matching: BSP=${bspMatched} | Live=${liveMatched} ===`);
  lines.push(
    `Tip: Use targetnames & origins in configs/reze/maps/${mapName}.json under "director.triggers" / "director.bosses".`
  );

  if (actorId === 0) {
    // Server / RCON console: full dump, no pagination.
    for (const line of lines) {
      outPrint(actorId, line);
    }
    return;
  }

  // In-game client console: paginate 25 lines per page so a big entity dump
  // does not flood (and overflow) the client console.
  const PAGE_SIZE = 25;
  const totalPages = Math.max(1, Math.ceil(lines.length / PAGE_SIZE));
  const page = clamp(Number.isFinite(pageArg) ? Math.floor(pageArg) : 1, 1, totalPages);
  const start = (page - 1) * PAGE_SIZE;
  const end = Math.min(lines.length, page * PAGE_SIZE);
  for (let i = start; i < end; i++) {
    outPrint(actorId, lines[i]);
  }
  const nextHint =
    totalPages > 1
      ? ` | Next: reze_entdump ${filter || "*"} ${Math.min(page + 1, totalPages)}`
      : "";
  outPrint(
    actorId,
    `--- Page ${page}/${totalPages} (${start + 1}-${end} of ${lines.length} lines)${nextHint} ---`
  );
}
