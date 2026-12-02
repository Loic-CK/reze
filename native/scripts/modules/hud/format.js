import { clamp, stripQuotes } from "../../core/utils.js";
export { clamp, stripQuotes };

export function parseRgb(arr, fallback) {
  if (Array.isArray(arr) && arr.length >= 3) {
    return [
      clamp(Math.round(Number(arr[0]) || 0), 0, 255),
      clamp(Math.round(Number(arr[1]) || 0), 0, 255),
      clamp(Math.round(Number(arr[2]) || 0), 0, 255),
    ];
  }
  return fallback;
}

export function fmtInt(n) {
  const s = String(Math.max(0, Math.round(Number(n) || 0)));
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 === 0) out += ",";
    out += s[i];
  }
  return out;
}

export function buildSegmentedBar(segments, ratio) {
  const filled = clamp(Math.round(clamp(ratio, 0, 1) * segments), 0, segments);
  return "#".repeat(filled) + "-".repeat(segments - filled);
}

export function resolveRoleBadge(id, core) {
  switch (core.getRole(id)) {
    case core.Role.BOSS:
      return "BOSS";
    case core.Role.FIRST_ZOMBIE:
      return "FIRST ZM";
    case core.Role.ZOMBIE:
      return "ZOMBIE";
    case core.Role.HERO:
      return "HERO";
    case core.Role.HUMAN:
      return "HUMAN";
    default:
      return core.isZombie(id) ? "ZOMBIE" : "HUMAN";
  }
}

export function resolveClassName(id, core, classes) {
  try {
    const cls = classes.getPlayerClass(id);
    if (cls) {
      if (typeof cls === "string" && cls.trim()) return cls;
      if (typeof cls === "object" && cls.name) return String(cls.name);
    }
  } catch (_err) {
    // Fallback to role label if classes module isn't populated yet
  }

  switch (core.getRole(id)) {
    case core.Role.BOSS:
      return "Boss Zombie";
    case core.Role.FIRST_ZOMBIE:
      return "First Zombie";
    case core.Role.ZOMBIE:
      return "Zombie";
    case core.Role.HERO:
      return "Hero";
    case core.Role.HUMAN:
      return "Human";
    default:
      return core.isZombie(id) ? "Zombie" : "Human";
  }
}

export function getGameStateLabel(state, core) {
  switch (state) {
    case core.State.WAITING:
      return "Waiting for Players";
    case core.State.WARMUP:
      return "Warmup";
    case core.State.COUNTDOWN:
      return "Infection Countdown";
    case core.State.ACTIVE:
      return "Escape Active";
    case core.State.ROUND_END:
      return "Round End";
    default:
      return "ReZE";
  }
}

export function getSafePlayerName(id, reze) {
  const p = reze.players.byId(id);
  return p && p.connected && p.name ? p.name : `Player #${id}`;
}
