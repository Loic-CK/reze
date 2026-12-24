/**
 * ReZE Native — Stage-Flow HUD (`modules/stagehud.js`)
 *
 * Publishes stage-change banners to `modules/hud.js`'s centralized priority
 * banner slot while preserving the pinned stage-formatting & state snapshot
 * contract. Live persistent rendering of the stage line and defend countdown
 * is owned by `modules/hud.js` (CH 2 Unified Top Objective Bar + native `BarTime2`).
 *
 * PINNED EXPORT CONTRACT (other modules import these exact signatures):
 *   initStageHud(): void
 *   isEnabled(): boolean                                   (cfg "stage_hud.enabled", default true)
 *   formatProgressBar(remaining, total, width): string     e.g. "[######--------] 32s"
 *   formatStageLine(stage, total, stageName): string       e.g. "STAGE 2/6 - HELIPAD"
 *   formatNextStage(profile, currentStage): string         "NEXT: <label>" or ""
 *   getStageHudState(): { enabled, stage, total, stageName, defendActive,
 *                         defendRemaining, defendTotal, nextLabel }
 */
import { createSubscriptions } from "../core/lifecycle.js";
import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as director from "./director.js";
import { BannerPriority, showBanner } from "./hud.js";

let initialized = false;

/**
 * Format a bounded `#`/`-` progress bar and rounded-up remaining seconds.
 * Invalid or non-positive totals produce an empty-bar shape with `0s`.
 */
export function formatProgressBar(remaining, total, width) {
  const w = Math.max(0, Math.floor(Number(width) || 0));
  const rem = Number(remaining);
  const tot = Number(total);

  let filled = 0;
  let secs = 0;
  if (tot > 0 && Number.isFinite(rem)) {
    filled = Math.round((rem / tot) * w);
    filled = Math.max(0, Math.min(w, filled));
    secs = Math.max(0, Math.ceil(rem));
  }

  const empty = w - filled;
  return "[" + "#".repeat(filled) + "-".repeat(empty) + "] " + secs + "s";
}

/**
 * Format a normalized `STAGE current/total` line, omitting the total and/or
 * trimmed name when they are unavailable.
 */
export function formatStageLine(stage, total, stageName) {
  const s = Math.max(1, Math.floor(Number(stage) || 1));
  const t = Math.floor(Number(total) || 0);
  const name = String(stageName || "").trim();
  const base = t > 0 ? `STAGE ${s}/${t}` : `STAGE ${s}`;
  return name ? `${base} - ${name}` : base;
}

/**
 * Return `NEXT: <label>` for the first stage ordered after `currentStage`.
 * Invalid profiles and stages without a label produce an empty string.
 */
export function formatNextStage(profile, currentStage) {
  if (!profile || !Array.isArray(profile.stages) || profile.stages.length === 0) return "";
  const cur = Number(currentStage) || 0;
  const stages = profile.stages
    .slice()
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
  for (const st of stages) {
    if ((Number(st.order) || 0) > cur) {
      const label = String(st.label || st.targetname || "").trim();
      return label ? `NEXT: ${label}` : "";
    }
  }
  return "";
}

/** Return whether the stage HUD is enabled in configuration. */
export function isEnabled() {
  return cfg.getBool("stage_hud.enabled", true);
}

function showBannerEnabled() {
  return cfg.getBool("stage_hud.show_banner", true);
}

function cfgNum(key, fallback) {
  const v = cfg.getFloat(key, fallback);
  return Number.isFinite(v) ? v : fallback;
}

function stageFlow() {
  return director.getStageFlow() || { total: 0, stages: [] };
}

// ============================================================================
// State snapshot
// ============================================================================

/**
 * Build the HUD-ready snapshot of stage, defend, and next-stage state.
 * This reads live director state on every call and does not mutate it.
 */
export function getStageHudState() {
  const d = director.getDefendState() || {};
  const flow = stageFlow();
  return {
    enabled: isEnabled(),
    stage: director.getStage(),
    total: flow.total,
    stageName: director.getStageName(),
    defendActive: Boolean(d.active),
    defendRemaining: Number(d.remaining) || 0,
    defendTotal: Number(d.total) || 0,
    nextLabel: formatNextStage(flow, director.getStage()),
  };
}

// ============================================================================
// Event Banner
// ============================================================================

function broadcastStageBanner(ev) {
  const line = formatStageLine(
    ev && ev.newStage,
    (ev && ev.totalStages) || 0,
    ev && ev.stageName
  );
  showBanner(0, line, {
    priority: BannerPriority.ROUND,
    r: 255,
    g: 170,
    b: 40,
    holdTime: cfgNum("stage_hud.banner_hold", 3.0),
    fadeIn: 0.1,
    fadeOut: 0.5,
  });
  reze.hud.chat(0, `^4[ReZE]^1 ${line}`);
}

// ============================================================================
// Init
// ============================================================================

const { track, drain } = createSubscriptions();

export function cleanupStageHud() {
  drain();
  initialized = false;
}

/**
 * Register the centralized stage-change banner listener. Repeated calls are no-ops.
 */
export function initStageHud() {
  if (initialized) return;
  drain();
  initialized = true;

  track(core.on("stage_changed", (ev) => {
    if (!isEnabled() || !showBannerEnabled()) return;
    broadcastStageBanner(ev);
  }));
}
