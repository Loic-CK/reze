/**
 * ReZE Native — Persistent NextClient HWID Ban Store & Admin Commands
 *
 * Stores cryptographically verified NextClient hardware IDs (64-char lowercase
 * SHA-256 hex) in `addons/reze/data/hwid_bans.json` via `writeFileAtomic`,
 * enforces automatic kicks on connect / HWID receipt, and exposes admin
 * commands `reze_ban_hwid`, `reze_unban_hwid`, and `reze_list_hwid_bans`.
 */

import * as reze from "reze";
import { FORBIDDEN_KEYS, isPlainObject } from "../../core/utils.js";
import { getNextClientConfig } from "./helpers.js";

export const HWID_BANS_PATH = "addons/reze/data/hwid_bans.json";
const HWID_HEX_RE = /^[0-9a-f]{64}$/;
const HWID_PREFIX_RE = /^[0-9a-f]{8,64}$/;

let bansLoaded = false;
const bansByHwid = new Map();

export function normalizeHwid(raw) {
  const s = String(raw || "").trim().toLowerCase();
  return HWID_HEX_RE.test(s) ? s : "";
}

function sanitizeKickReason(reason) {
  const cleaned = String(reason || "HWID banned")
    .replace(/["\r\n;]/g, " ")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const text = cleaned || "HWID banned";
  return text.length > 96 ? text.slice(0, 96) : text;
}

function cloneRecord(rec) {
  return rec ? { ...rec } : null;
}

export function loadHwidBans(force = false) {
  if (bansLoaded && !force) return bansByHwid;
  bansByHwid.clear();
  bansLoaded = true;

  if (typeof reze.server?.readFile !== "function") return bansByHwid;
  const raw = reze.server.readFile(HWID_BANS_PATH);
  if (!raw || !String(raw).trim()) return bansByHwid;

  try {
    const parsed = JSON.parse(String(raw));
    const entries = isPlainObject(parsed?.bans)
      ? Object.entries(parsed.bans)
      : isPlainObject(parsed)
        ? Object.entries(parsed)
        : [];
    for (const [key, val] of entries) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      const hwid = normalizeHwid(isPlainObject(val) ? val.hwid || key : key);
      if (!hwid) continue;
      const rec = isPlainObject(val) ? val : {};
      bansByHwid.set(hwid, {
        hwid,
        reason: String(rec.reason || "HWID banned").trim() || "HWID banned",
        bannedBy: String(rec.bannedBy || "console").trim() || "console",
        bannedAt: Number.isFinite(Number(rec.bannedAt)) ? Math.trunc(Number(rec.bannedAt)) : 0,
        playerName: String(rec.playerName || "").trim(),
        authId: String(rec.authId || "").trim(),
      });
    }
  } catch (err) {
    reze.server?.error?.(`[ReZE NextClient] Failed to parse ${HWID_BANS_PATH}: ${err}`);
  }
  return bansByHwid;
}

function saveHwidBans() {
  const writer =
    typeof reze.server?.writeFileAtomic === "function"
      ? (p, c) => reze.server.writeFileAtomic(p, c, true)
      : typeof reze.server?.writeFile === "function"
        ? (p, c) => reze.server.writeFile(p, c)
        : null;
  if (!writer) return false;

  const bansObj = {};
  for (const hwid of [...bansByHwid.keys()].sort()) {
    bansObj[hwid] = bansByHwid.get(hwid);
  }
  const payload = JSON.stringify({ version: 1, bans: bansObj }, null, 2) + "\n";
  return Boolean(writer(HWID_BANS_PATH, payload));
}

export function resetHwidBansCache() {
  bansByHwid.clear();
  bansLoaded = false;
}

export function isHwidBanned(rawHwid) {
  const hwid = normalizeHwid(rawHwid);
  if (!hwid) return false;
  loadHwidBans();
  return bansByHwid.has(hwid);
}

export function getHwidBan(rawHwid) {
  const hwid = normalizeHwid(rawHwid);
  if (!hwid) return null;
  loadHwidBans();
  return cloneRecord(bansByHwid.get(hwid));
}

export function listHwidBans() {
  loadHwidBans();
  return [...bansByHwid.values()]
    .sort((a, b) => (b.bannedAt - a.bannedAt) || a.hwid.localeCompare(b.hwid))
    .map(cloneRecord);
}

export function kickPlayerForHwidBan(player, record) {
  if (!player || !player.connected || player.bot || player.hltv) return false;
  const uid = Number(player.userId) || 0;
  if (uid <= 0 || typeof reze.server?.command !== "function") return false;
  const reason = sanitizeKickReason(record?.reason ? `HWID banned: ${record.reason}` : "HWID banned");
  reze.server.command(`kick #${uid} "${reason}"`);
  return true;
}

export function enforceHwidBanForPlayer(player, hwidOverride = "") {
  const ncCfg = getNextClientConfig();
  if (!ncCfg.enabled || !ncCfg.hwidBansEnabled) return false;
  if (!player || !player.connected || player.bot || player.hltv) return false;

  const hwid = normalizeHwid(hwidOverride || player.nextClient?.hwid);
  if (!hwid) return false;

  const rec = getHwidBan(hwid);
  if (!rec) return false;

  const kicked = kickPlayerForHwidBan(player, rec);
  if (kicked) {
    reze.server?.log?.(
      `[ReZE NextClient] Kicked #${player.id} (${player.name || "unknown"}, ${player.authId || "-"}) — banned HWID ${hwid.slice(0, 12)}... (${rec.reason})`
    );
  }
  return kicked;
}

export function banHwid(rawHwid, opts = {}) {
  const hwid = normalizeHwid(rawHwid);
  if (!hwid) {
    return { ok: false, hwid: "", kickedCount: 0, record: null, error: "Invalid HWID (expected 64-char hex)" };
  }
  loadHwidBans();

  const nowSec = Math.trunc(Number(opts.bannedAt ?? reze.server?.realTime ?? Date.now() / 1000) || 0);
  const record = {
    hwid,
    reason: String(opts.reason || "Banned by admin").trim() || "Banned by admin",
    bannedBy: String(opts.bannedBy || "console").trim() || "console",
    bannedAt: nowSec,
    playerName: String(opts.playerName || "").trim(),
    authId: String(opts.authId || "").trim(),
  };

  bansByHwid.set(hwid, record);
  const saved = saveHwidBans();
  if (!saved) {
    reze.server?.error?.(`[ReZE NextClient] Failed to persist HWID ban to ${HWID_BANS_PATH}`);
  }

  let kickedCount = 0;
  const ncCfg = getNextClientConfig();
  if (ncCfg.hwidBansEnabled) {
    for (const p of reze.players?.all?.() || []) {
      if (!p || !p.connected || p.bot || p.hltv) continue;
      if (normalizeHwid(p.nextClient?.hwid) === hwid) {
        if (kickPlayerForHwidBan(p, record)) kickedCount += 1;
      }
    }
  }

  return { ok: saved, hwid, kickedCount, record: cloneRecord(record) };
}

export function unbanHwid(rawHwidOrPrefix) {
  loadHwidBans();
  const cleaned = String(rawHwidOrPrefix || "").trim().toLowerCase();
  if (!HWID_PREFIX_RE.test(cleaned)) {
    return { ok: false, hwid: "", removed: false, error: "Invalid HWID (expected 8..64 hex chars)" };
  }

  let target = "";
  if (cleaned.length === 64) {
    target = bansByHwid.has(cleaned) ? cleaned : "";
  } else {
    const matches = [...bansByHwid.keys()].filter((k) => k.startsWith(cleaned));
    if (matches.length > 1) {
      return {
        ok: false,
        hwid: "",
        removed: false,
        error: `Ambiguous HWID prefix '${cleaned}' (${matches.length} matches)`,
      };
    }
    target = matches[0] || "";
  }

  if (!target) {
    return { ok: false, hwid: cleaned, removed: false, error: "HWID ban not found" };
  }

  bansByHwid.delete(target);
  const saved = saveHwidBans();
  return { ok: saved, hwid: target, removed: true };
}

function findOnlinePlayerTarget(token) {
  const raw = String(token || "").trim();
  if (!raw) return null;
  const all = (reze.players?.all?.() || []).filter((p) => p && p.connected && !p.bot && !p.hltv);

  if (raw.startsWith("#")) {
    const num = Number(raw.slice(1));
    if (Number.isInteger(num) && num >= 1) {
      const bySlot = all.find((p) => p.id === num);
      if (bySlot) return bySlot;
      const byUid = all.find((p) => p.userId === num);
      if (byUid) return byUid;
    }
  } else if (/^\d+$/.test(raw)) {
    const num = Number(raw);
    const bySlot = all.find((p) => p.id === num);
    if (bySlot) return bySlot;
  }

  const upper = raw.toUpperCase();
  const byAuth = all.find((p) => String(p.authId || "").toUpperCase() === upper);
  if (byAuth) return byAuth;

  const lower = raw.toLowerCase();
  const exactName = all.find((p) => String(p.name || "").toLowerCase() === lower);
  if (exactName) return exactName;

  const partial = all.filter((p) => String(p.name || "").toLowerCase().includes(lower));
  return partial.length === 1 ? partial[0] : null;
}

export function handleBanHwidCommand({ actorId = 0, args = [], reply }) {
  const targetArg = String(args[0] || "").trim();
  if (!targetArg) {
    reply("Usage: reze_ban_hwid <player|#slot|64-char-hwid> [reason...]");
    return;
  }
  const reason = args.slice(1).join(" ").trim() || "Banned by admin";
  const actor = actorId >= 1 ? reze.players?.byId?.(actorId) : null;
  const bannedBy = actor ? `${actor.name || `#${actor.id}`}` : "console";

  let hwid = normalizeHwid(targetArg);
  let playerName = "";
  let authId = "";

  if (!hwid) {
    const target = findOnlinePlayerTarget(targetArg);
    if (!target) {
      reply(`[ReZE NextClient] Target '${targetArg}' not found (and not a valid 64-char hex HWID).`);
      return;
    }
    hwid = normalizeHwid(target.nextClient?.hwid);
    if (!hwid) {
      reply(
        `[ReZE NextClient] Player '${target.name}' (#${target.id}) has no verified NextClient HWID.`
      );
      return;
    }
    playerName = String(target.name || "");
    authId = String(target.authId || "");
  }

  const res = banHwid(hwid, { reason, bannedBy, playerName, authId });
  if (!res.ok) {
    reply(`[ReZE NextClient] Failed to save HWID ban for ${hwid.slice(0, 12)}...: ${res.error || "write failed"}`);
    return;
  }
  const targetLabel = playerName ? `${playerName} (${hwid.slice(0, 16)}...)` : `${hwid.slice(0, 16)}...`;
  reply(
    `[ReZE NextClient] Banned HWID ${targetLabel} | reason="${res.record.reason}" | kicked=${res.kickedCount}`
  );
}

export function handleUnbanHwidCommand({ args = [], reply }) {
  const targetArg = String(args[0] || "").trim();
  if (!targetArg) {
    reply("Usage: reze_unban_hwid <hwid|prefix>");
    return;
  }
  const res = unbanHwid(targetArg);
  if (!res.removed) {
    reply(`[ReZE NextClient] ${res.error || "HWID ban not found"}.`);
    return;
  }
  reply(`[ReZE NextClient] Unbanned HWID ${res.hwid}.`);
}

export function handleListHwidBansCommand({ reply }) {
  const bans = listHwidBans();
  reply(`=============== ReZE NextClient HWID Bans (${bans.length}) ===============`);
  if (bans.length === 0) {
    reply("  (none)");
  } else {
    for (const rec of bans) {
      const who = rec.playerName ? ` player="${rec.playerName}"` : "";
      const auth = rec.authId ? ` auth=${rec.authId}` : "";
      reply(`  ${rec.hwid}${who}${auth} reason="${rec.reason}" by=${rec.bannedBy}`);
    }
  }
  reply("=================================================================");
}
