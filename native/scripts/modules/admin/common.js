import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as classes from "../classes.js";

export function outPrint(actorId, line) {
  if (actorId === 0) {
    reze.server.print(`${line}\n`);
  } else {
    const p = reze.players.byId(actorId);
    if (p && p.connected) {
      p.consolePrint(`${line}\n`);
    }
  }
}

export function getActorName(actorId) {
  if (actorId === 0) return "SERVER";
  const p = reze.players.byId(actorId);
  return p && p.connected && p.name ? p.name : `Admin #${actorId}`;
}

export function getStateName(state) {
  switch (state) {
    case core.State.WAITING:
      return "WAITING";
    case core.State.WARMUP:
      return "WARMUP";
    case core.State.COUNTDOWN:
      return "COUNTDOWN";
    case core.State.ACTIVE:
      return "ACTIVE";
    case core.State.ROUND_END:
      return "ROUND_END";
    default:
      return "UNKNOWN";
  }
}


export function padRight(str, width) {
  const s = String(str ?? "");
  return s.length >= width ? s : s + " ".repeat(width - s.length);
}

export function padLeft(str, width) {
  const s = String(str ?? "");
  return s.length >= width ? s : " ".repeat(width - s.length) + s;
}

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function safeClassName(id) {
  try {
    const cls = classes.getPlayerClass(id);
    if (!cls) return "-";
    if (typeof cls === "string") return cls || "-";
    return cls.name || cls.key || "-";
  } catch (_err) {
    return "-";
  }
}

export function safePlayerStat(player, statKey, fallback) {
  try {
    const v = classes.getStat(player.id, statKey);
    if (typeof v === "number" && Number.isFinite(v) && v !== 0) return v;
  } catch (_err) {
    // fallback below
  }
  return fallback;
}
