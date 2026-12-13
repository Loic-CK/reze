/**
 * ReZE Native — NextClient Config, Normalization & HUD Sprite Spec Helpers
 */

import * as cfg from "../../core/config.js";
import { clamp, FORBIDDEN_KEYS, isPlainObject, numOrUndef } from "../../core/utils.js";

export const SKIP_MULT_REASONS = new Set([
  "purchase",
  "admin",
  "quest",
  "refund",
  "api",
  "rpg_respec",
  "selftest",
  "selftest_restore",
  "happy_hour",
]);

export const DEFAULT_BOSS_HUD_SPRITE = Object.freeze({
  enabled: false,
  channel: 1,
  sprite: "sprites/reze_boss_hp.spr",
  x: 0.5,
  y: 0.12,
  scale_x: 1.0,
  scale_y: 1.0,
  alpha: 230,
  render_mode: 5,
});

export const DEFAULT_MATERIA_HUD_SPRITE = Object.freeze({
  enabled: false,
  channel: 2,
  sprite: "sprites/reze_materia_hud.spr",
  x: 0.03,
  y: 0.32,
  scale_x: 1.0,
  scale_y: 1.0,
  alpha: 220,
  render_mode: 5,
});

export const MATERIA_TYPE_COLORS = Object.freeze({
  heal: { r: 80, g: 255, b: 140 },
  wind: { r: 160, g: 235, b: 255 },
  gravity: { r: 180, g: 90, b: 255 },
  wall: { r: 235, g: 200, b: 80 },
  frost: { r: 80, g: 190, b: 255 },
  fire: { r: 255, g: 100, b: 50 },
  ammo: { r: 255, g: 215, b: 70 },
});

export const DEFAULT_MATERIA_COLOR = Object.freeze({ r: 100, g: 220, b: 255 });

export function toStringRecord(source) {
  const out = {};
  if (!isPlainObject(source)) return out;
  for (const [key, value] of Object.entries(source)) {
    if (FORBIDDEN_KEYS.has(key) || value === undefined || value === null) continue;
    out[String(key)] = String(value);
  }
  return out;
}

export function toByte(value, fallback = 255) {
  const n = numOrUndef(value);
  return Math.round(clamp(n !== undefined ? n : fallback, 0, 255));
}

export function normalizeColor(color, fallback = DEFAULT_MATERIA_COLOR) {
  if (!isPlainObject(color)) {
    return { r: fallback.r, g: fallback.g, b: fallback.b };
  }
  return {
    r: toByte(color.r, fallback.r),
    g: toByte(color.g, fallback.g),
    b: toByte(color.b, fallback.b),
  };
}

export function normalizeHudSpriteConfig(raw, defaults) {
  const obj = isPlainObject(raw) ? raw : {};
  const ch = numOrUndef(obj.channel);
  const x = numOrUndef(obj.x);
  const y = numOrUndef(obj.y);
  const sx = numOrUndef(obj.scale_x, obj.scaleX);
  const sy = numOrUndef(obj.scale_y, obj.scaleY);
  const alpha = numOrUndef(obj.alpha);
  const rm = numOrUndef(obj.render_mode, obj.renderMode);
  return {
    enabled: Boolean(obj.enabled),
    channel: ch !== undefined ? Math.max(0, Math.trunc(ch)) : defaults.channel,
    sprite: typeof obj.sprite === "string" ? obj.sprite.trim() : defaults.sprite,
    x: x !== undefined ? x : defaults.x,
    y: y !== undefined ? y : defaults.y,
    scale_x: sx !== undefined ? Math.max(0, sx) : defaults.scale_x,
    scale_y: sy !== undefined ? Math.max(0, sy) : defaults.scale_y,
    alpha: alpha !== undefined ? clamp(alpha, 0, 255) : defaults.alpha,
    render_mode: rm !== undefined ? Math.trunc(clamp(rm, 0, 5)) : defaults.render_mode,
  };
}

export function normalizePrivateAssets(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const entry of rawList) {
    if (!isPlainObject(entry)) continue;
    const assetPath = typeof entry.path === "string" ? entry.path.trim() : "";
    const nclPath = typeof entry.ncl_path === "string" ? entry.ncl_path.trim() : "";
    if (!assetPath || !nclPath) continue;
    out.push({
      path: assetPath,
      ncl_path: nclPath,
      replace: entry.replace !== false,
    });
  }
  return out;
}

export function getNextClientConfig() {
  const raw = cfg.getDomain("nextclient");
  const obj = isPlainObject(raw) ? raw : {};
  const mult = numOrUndef(obj.bonus_xp_mult);
  return {
    enabled: Boolean(obj.enabled),
    welcomeMessage: obj.welcome_message !== undefined ? Boolean(obj.welcome_message) : true,
    bonusXpMult: mult !== undefined ? Math.max(0, mult) : 1.0,
    verifiedFreeVipFlags:
      typeof obj.verified_free_vip_flags === "string" ? obj.verified_free_vip_flags.trim() : "",
    hwidBansEnabled:
      obj.hwid_bans_enabled !== undefined ? Boolean(obj.hwid_bans_enabled) : true,
    cvarSandbox: toStringRecord(obj.cvar_sandbox),
    bossHudSprite: normalizeHudSpriteConfig(obj.boss_hud_sprite, DEFAULT_BOSS_HUD_SPRITE),
    materiaHudSprite: normalizeHudSpriteConfig(obj.materia_hud_sprite, DEFAULT_MATERIA_HUD_SPRITE),
    privateAssets: normalizePrivateAssets(obj.private_assets),
  };
}

export function normalizeHudSpriteSpec(spec) {
  if (!isPlainObject(spec)) return null;
  const sprite = typeof spec.sprite === "string" ? spec.sprite.trim() : "";
  if (!sprite) return null;

  const colorObj = isPlainObject(spec.color) ? spec.color : null;
  const r = toByte(colorObj?.r ?? spec.r, 255);
  const g = toByte(colorObj?.g ?? spec.g, 255);
  const b = toByte(colorObj?.b ?? spec.b, 255);

  const channel = Math.max(0, Math.trunc(numOrUndef(spec.channel) ?? 0));
  const x = numOrUndef(spec.x) ?? 0.5;
  const y = numOrUndef(spec.y) ?? 0.5;
  const scaleX = Math.max(0, numOrUndef(spec.scaleX, spec.scale_x) ?? 1.0);
  const scaleY = Math.max(0, numOrUndef(spec.scaleY, spec.scale_y) ?? 1.0);
  const alpha = clamp(numOrUndef(spec.alpha) ?? 255, 0, 255);
  const renderMode = Math.trunc(clamp(numOrUndef(spec.renderMode, spec.render_mode) ?? 5, 0, 5));

  const out = {
    channel,
    sprite,
    x,
    y,
    scaleX,
    scaleY,
    r,
    g,
    b,
    color: { r, g, b },
    alpha,
    renderMode,
  };
  for (const extraKey of [
    "frame",
    "frameRate",
    "flags",
    "holdTime",
    "inTime",
    "outTime",
    "rectLeft",
    "rectTop",
    "rectRight",
    "rectBottom",
  ]) {
    const val = numOrUndef(spec[extraKey]);
    if (val !== undefined) out[extraKey] = val;
  }
  return out;
}

function lerpChannel(a, b, t) {
  return Math.round(a + (b - a) * t);
}

export function computeBossHpColor(ratio) {
  const r = clamp(Number(ratio) || 0, 0, 1);
  if (r > 0.5) {
    const t = (r - 0.5) / 0.5;
    return {
      r: lerpChannel(255, 60, t),
      g: lerpChannel(185, 235, t),
      b: lerpChannel(35, 80, t),
    };
  }
  const t = r / 0.5;
  return {
    r: lerpChannel(245, 255, t),
    g: lerpChannel(45, 185, t),
    b: lerpChannel(45, 35, t),
  };
}

export function extractUserMsgIds(rawStats) {
  if (!isPlainObject(rawStats)) return {};
  const nested =
    rawStats.userMsgIds || rawStats.userMsgs || rawStats.msgIds || rawStats.messages;
  if (isPlainObject(nested)) {
    const out = {};
    for (const [k, v] of Object.entries(nested)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    }
    return out;
  }
  const out = {};
  for (const [k, v] of Object.entries(rawStats)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    if (/msg|usermsg/i.test(k) && typeof v === "number" && Number.isFinite(v)) {
      out[k] = v;
    }
  }
  return out;
}

export function buildBossHudSpec(boss, spriteCfg) {
  const maxHp = Math.max(1, Number(boss.maxHp) || 1);
  const hp = clamp(Number(boss.hp) || 0, 0, maxHp);
  const ratio = clamp(hp / maxHp, 0.05, 1.0);
  const color = computeBossHpColor(hp / maxHp);
  return {
    channel: spriteCfg.channel,
    sprite: spriteCfg.sprite,
    x: spriteCfg.x,
    y: spriteCfg.y,
    scaleX: spriteCfg.scale_x * ratio,
    scaleY: spriteCfg.scale_y,
    r: color.r,
    g: color.g,
    b: color.b,
    color,
    alpha: spriteCfg.alpha,
    renderMode: spriteCfg.render_mode,
  };
}

export function buildMateriaHudSpec(carrier, spriteCfg) {
  const color = normalizeColor(carrier?.color, DEFAULT_MATERIA_COLOR);
  return {
    channel: spriteCfg.channel,
    sprite: spriteCfg.sprite,
    x: spriteCfg.x,
    y: spriteCfg.y,
    scaleX: spriteCfg.scale_x,
    scaleY: spriteCfg.scale_y,
    r: color.r,
    g: color.g,
    b: color.b,
    color,
    alpha: spriteCfg.alpha,
    renderMode: spriteCfg.render_mode,
  };
}

export function formatNextClientStatusLines(st, ncCfg) {
  const umEntries = Object.entries(st.userMsgIds);
  const umText = umEntries.length > 0
    ? umEntries.map(([k, v]) => `${k}=${v}`).join(" ")
    : "(unavailable)";
  const cvarEntries = Object.entries(st.cvarSandbox);
  const cvarText = cvarEntries.length > 0
    ? cvarEntries.map(([k, v]) => `${k}=${v}`).join(", ")
    : "(none)";

  const lines = [
    "=============== ReZE NextClient Status ===============",
    `Status       : ${st.enabled ? "ENABLED" : "DISABLED"} | Welcome: ${st.welcomeMessage ? "YES" : "NO"} | Bonus XP: ${st.bonusXpMult}x`,
    `Verified VIP : ${st.verifiedFreeVipFlags || "(none)"} | HWID Bans: ${st.hwidBansEnabled ? "ON" : "OFF"} (${st.hwidBanCount})`,
    `Boss HUD     : ${ncCfg.bossHudSprite.enabled ? "ON" : "OFF"} (ch=${ncCfg.bossHudSprite.channel}, sprite=${ncCfg.bossHudSprite.sprite || "-"})`,
    `Materia HUD  : ${ncCfg.materiaHudSprite.enabled ? "ON" : "OFF"} (ch=${ncCfg.materiaHudSprite.channel}, sprite=${ncCfg.materiaHudSprite.sprite || "-"})`,
    `UserMsg IDs  : ${umText}`,
    `PrivateAssets: registered=${st.privateAssetsRegistered} configured=${st.privateAssetsConfigured}`,
    `Sandbox Cvars: ${cvarText}`,
    `Active Clients (${st.activeCount}):`,
  ];
  if (st.players.length === 0) {
    lines.push("  (none)");
  } else {
    for (const p of st.players) {
      lines.push(
        `  #${p.id} ${p.name} version=${p.version || "-"} verified=${p.verified ? "yes" : "no"} platform=${p.platform || "-"} hwid=${p.hwid || "-"}`
      );
    }
  }
  lines.push("======================================================");
  return lines;
}
