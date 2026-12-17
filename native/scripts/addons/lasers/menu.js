import * as i18n from "../../core/i18n.js";
import { hasLasersApi, outPrint } from "./common.js";

export function createMenuModule(ctx) {
  const { reze, director, admin, zoneEditor, state } = ctx;

  function cmdStart(actorId, args) {
    if (actorId > 0 && !admin.isAdmin(actorId)) {
      outPrint(reze, actorId, "[ReZE Lasers] You do not have access to this command.");
      return;
    }
    // Accept both argument orders: `reze_laser_start 18 cataclysm` and `reze_laser_start cataclysm 18`
    let intensityArg = "normal";
    let durArg = NaN;
    for (const raw of args) {
      const a = String(raw || "").toLowerCase();
      if (a === "cataclysm" || a === "normal") {
        intensityArg = a;
      } else if (a !== "" && Number.isFinite(Number(a))) {
        durArg = Number(a);
      }
    }
    const ok = ctx.modules.control.startGauntlet({
      intensity: intensityArg === "cataclysm" ? "cataclysm" : "normal",
      manual: true,
      durationSec: Number.isFinite(durArg) ? durArg : undefined,
    });
    if (ok) {
      const msg = `[ReZE Lasers] Gauntlet started (${intensityArg === "cataclysm" ? "cataclysm" : "normal"}).`;
      outPrint(reze, actorId, msg);
      i18n.broadcastChat("events.laser_admin_started");
    } else {
      outPrint(
        reze,
        actorId,
        "[ReZE Lasers] Could not start (disabled, native lasers API missing, or already active)."
      );
    }
  }

  function cmdStartHere(actorId, args) {
    if (actorId === 0) {
      outPrint(reze, 0, "[ReZE Lasers] reze_laser_here must be run by an in-game admin.");
      return;
    }
    if (!admin.isAdmin(actorId)) {
      outPrint(reze, actorId, "[ReZE Lasers] You do not have access to this command.");
      return;
    }
    // Accept both argument orders: `reze_laser_here 18 cataclysm` and
    // `reze_laser_here cataclysm 18`; a literal "here" token is ignored.
    let intensityArg = "normal";
    let durArg = NaN;
    for (const raw of args) {
      const a = String(raw || "").toLowerCase();
      if (a === "here") continue;
      if (a === "cataclysm" || a === "normal") {
        intensityArg = a;
      } else if (a !== "" && Number.isFinite(Number(a))) {
        durArg = Number(a);
      }
    }
    const ok = ctx.modules.control.startGauntletAtPlayer(actorId, {
      intensity: intensityArg === "cataclysm" ? "cataclysm" : "normal",
      durationSec: Number.isFinite(durArg) ? durArg : undefined,
    });
    if (ok) {
      const msg = `[ReZE Lasers] Gauntlet started here (${intensityArg === "cataclysm" ? "cataclysm" : "normal"}) at your position.`;
      outPrint(reze, actorId, msg);
      i18n.broadcastChat("events.laser_admin_started_pos");
    } else {
      outPrint(
        reze,
        actorId,
        "[ReZE Lasers] Could not start here (disabled, native lasers API missing, already active, or you are not connected)."
      );
    }
  }

  function cmdStop(actorId) {
    if (actorId > 0 && !admin.isAdmin(actorId)) {
      outPrint(reze, actorId, "[ReZE Lasers] You do not have access to this command.");
      return;
    }
    if (!state.gauntletActive) {
      outPrint(reze, actorId, "[ReZE Lasers] No gauntlet is currently active.");
      return;
    }
    ctx.modules.control.stopGauntlet(false);
    outPrint(reze, actorId, "[ReZE Lasers] Gauntlet stopped.");
    i18n.broadcastChat("events.laser_admin_stopped");
  }

  function printStatus(actorId) {
    const s = ctx.modules.control.getGauntletState();
    const lines = [];
    lines.push("===== Laser Gauntlet Status =====");
    lines.push(
      `Enabled: ${ctx.modules.control.isEnabled()} | Native lasers API: ${hasLasersApi(reze) ? "yes" : "no"}`
    );
    lines.push(
      `Active: ${s.active} | Intensity: ${s.intensity || "-"} | Label: ${s.label || "-"}`
    );
    if (s.active) {
      lines.push(
        `Time: ${s.remaining.toFixed(1)}s remaining (started ${s.startedAt.toFixed(1)}, ends ${s.endsAt.toFixed(1)})`
      );
    }
    lines.push(`Waves: spawned=${s.wavesSpawned} completed=${s.wavesCompleted}`);
    if (s.arena) {
      lines.push(
        `Arena: origin=(${Math.round(s.arena.origin.x)}, ${Math.round(s.arena.origin.y)}, ${Math.round(s.arena.origin.z)}) ` +
          `floorZ=${Math.round(s.arena.floorZ)} halfWidth=${Math.round(s.arena.halfWidth)} sweep=${Math.round(s.arena.sweepDistance)}`
      );
    }
    lines.push(`Stage: ${director.getStage()} (${director.getStageName()})`);
    const top = s.topDodgers.slice(0, 5);
    if (top.length > 0) {
      lines.push("Top Dodgers:");
      for (const t of top) {
        lines.push(`  ${t.name}: dodged=${t.dodged} hits=${t.hits}`);
      }
    }
    lines.push("================================");
    for (const line of lines) outPrint(reze, actorId, line);

    if (actorId > 0) {
      const p = reze.players.byId(actorId);
      if (p && p.connected) {
        p.chat(
          s.active
            ? i18n.t(actorId, "events.laser_status_active", {
                intensity: s.intensity,
                seconds: s.remaining.toFixed(0),
                done: s.wavesCompleted,
                total: s.wavesSpawned,
              })
            : i18n.t(actorId, "events.laser_status_inactive")
        );
      }
    }
  }

  function handleChatLasers(id, args) {
    const sub = String(args[0] || "status").toLowerCase();
    if (admin.isAdmin(id)) {
      if (sub === "start" || sub === "cataclysm" || sub === "normal") {
        cmdStart(id, sub === "start" ? args.slice(1) : [sub, ...args.slice(1)]);
      } else if (sub === "here") {
        cmdStartHere(id, args.slice(1));
      } else if (sub === "stop") {
        cmdStop(id);
      } else if (sub === "edit") {
        const ok = zoneEditor.enterEditor(id, "laser");
        outPrint(
          reze,
          id,
          ok
            ? "[ReZE Lasers] Zone editor opened — fly to place emitter, then end point."
            : "[ReZE Lasers] Could not enter the zone editor."
        );
      } else {
        printStatus(id);
      }
    } else {
      printStatus(id);
    }
  }

  return {
    cmdStart,
    cmdStartHere,
    cmdStop,
    printStatus,
    handleChatLasers,
  };
}
