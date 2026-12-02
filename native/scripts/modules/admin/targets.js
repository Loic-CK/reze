import * as reze from "reze";
import * as core from "../../core/engine.js";
import { stripQuotes } from "../../core/utils.js";
import { outPrint } from "./common.js";

export function resolveTargetPlayer(actorId, arg, onlyAlive = false) {
  const q = stripQuotes(arg);
  if (!q) return null;

  const all = reze.players.all().filter((p) => p.connected && !p.hltv);
  let match = null;

  if (q.startsWith("#")) {
    const uid = Number(q.slice(1));
    if (Number.isFinite(uid)) {
      match = all.find((p) => p.userId === uid) || null;
    }
  }

  if (!match && /^\d+$/.test(q)) {
    const slot = Number(q);
    match = all.find((p) => p.id === slot) || all.find((p) => p.userId === slot) || null;
  }

  if (!match) {
    const lower = q.toLowerCase();
    match = all.find((p) => p.name.toLowerCase() === lower) || null;
    if (!match) {
      const partial = all.filter((p) => p.name.toLowerCase().includes(lower));
      if (partial.length === 1) {
        match = partial[0];
      } else if (partial.length > 1) {
        outPrint(actorId, `[ReZE] Multiple players match '${q}'. Be more specific or use #userid.`);
        return null;
      }
    }
  }

  if (!match) {
    outPrint(actorId, `[ReZE] No player matching '${q}' found.`);
    return null;
  }

  if (onlyAlive && !match.alive) {
    outPrint(actorId, `[ReZE] Player '${match.name}' is not alive.`);
    return null;
  }

  return match;
}

/**
 * Resolves a raw target string into an array of live players.
 * Supported selectors:
 *   @me (caller only, callerId > 0) | @all | @humans | @zombies
 *   #<userId> | slot:<n> | #slot:<n> | <n> (slot, then userId)
 *   otherwise: case-insensitive substring match against player names
 */
export function resolveTargets(callerId, rawTarget) {
  const q = stripQuotes(rawTarget);
  if (!q) return [];
  const all = reze.players.all().filter((p) => p.connected && !p.hltv);
  const lower = q.toLowerCase();

  if (lower === "@me") {
    if (!(callerId > 0)) return [];
    const me = all.find((p) => p.id === callerId);
    return me ? [me] : [];
  }
  if (lower === "@all") return all.slice();
  if (lower === "@humans") return all.filter((p) => !core.isZombie(p.id));
  if (lower === "@zombies") return all.filter((p) => core.isZombie(p.id));

  if (lower.startsWith("#slot:") || lower.startsWith("slot:")) {
    const n = Number(q.slice(q.indexOf(":") + 1));
    if (!Number.isFinite(n)) return [];
    const m = all.find((p) => p.id === n);
    return m ? [m] : [];
  }
  if (lower.startsWith("#")) {
    const uid = Number(q.slice(1));
    if (!Number.isFinite(uid)) return [];
    const m = all.find((p) => p.userId === uid);
    return m ? [m] : [];
  }
  if (/^\d+$/.test(q)) {
    const n = Number(q);
    const bySlot = all.find((p) => p.id === n);
    if (bySlot) return [bySlot];
    const byUid = all.find((p) => p.userId === n);
    return byUid ? [byUid] : [];
  }

  return all.filter((p) => p.name.toLowerCase().includes(lower));
}

/** Single-target wrapper around resolveTargets (rejects ambiguous matches). */
export function resolveSingleTarget(callerId, rawTarget, onlyAlive = false) {
  const q = stripQuotes(rawTarget);
  const list = resolveTargets(callerId, q);
  if (list.length === 0) {
    outPrint(callerId, `[ReZE] No player matching '${q}' found.`);
    return null;
  }
  if (list.length > 1) {
    outPrint(
      callerId,
      `[ReZE] '${q}' matches ${list.length} players — be more specific or use @all/#userid/slot:<n>.`
    );
    return null;
  }
  const t = list[0];
  if (onlyAlive && !t.alive) {
    outPrint(callerId, `[ReZE] Player '${t.name}' is not alive.`);
    return null;
  }
  return t;
}

export function resolveModeArg(arg) {
  const modes = core.getModes();
  if (!modes || modes.length === 0) return null;

  const q = stripQuotes(arg);
  if (/^\d+$/.test(q)) {
    const idx = Number(q);
    if (idx >= 0 && idx < modes.length) return modes[idx];
  }

  const lower = q.toLowerCase();
  const exact = modes.find(
    (m) => m.key.toLowerCase() === lower || m.name.toLowerCase() === lower
  );
  if (exact) return exact;

  return (
    modes.find(
      (m) => m.key.toLowerCase().includes(lower) || m.name.toLowerCase().includes(lower)
    ) || null
  );
}
