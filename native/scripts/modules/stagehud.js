/**
 * ReZE Native v2 — Stage-Flow HUD (`modules/stagehud.js`)
 *
 * The "flow" layer on top of `modules/hud.js`'s per-player inline text: a
 * broadcast stage line (current stage + next stage), a defend countdown
 * progress bar, and a one-shot center banner on stage transitions. All output
 * goes through broadcast `reze.hud.dhud` (target 0 = all players) at 1 Hz plus
 * core-event-driven banners.
 *
 * Stage flow is OPT-IN per map: the stage line / banner / NEXT hint only appear
 * when the server owner defines stages in the map JSON
 * (`director.triggers.rules[].stage` / `stage_name`). The zero-config BSP map
 * profile never assigns stages (its rules carry stage=0), so on maps without
 * hand-written stages no stage UI is shown — only the defend bar remains.
 *
 * Config (all under `stage_hud.*` in core.json, defaults):
 *   enabled=true, show_banner=true, show_stage_line=true, show_next=true,
 *   show_defend_bar=true, bar_width=16, y_stage_line=0.10, y_defend_bar=0.16,
 *   y_banner=0.30, banner_hold=3.0
 *
 * Listeners are registered even when disabled so a config toggle + reze_reload
 * works without re-init; the renderers just no-op while `enabled=false`.
 *
 * PINNED EXPORT CONTRACT (other modules import these exact signatures):
 *   initStageHud(): void
 *   isEnabled(): boolean                                   (cfg "stage_hud.enabled", default true)
 *   formatProgressBar(remaining, total, width): string     e.g. "[######....] 32s"
 *   formatStageLine(stage, total, stageName): string       e.g. "STAGE 2/6 - HELIPAD"
 *   formatNextStage(profile, currentStage): string         "NEXT: <label>" or ""
 *   getStageHudState(): { enabled, stage, total, stageName, defendActive,
 *                         defendRemaining, defendTotal, nextLabel }
 */
import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as director from "./director.js";
import { isHudEnabled } from "./hud.js";

let initialized = false;

// Dirty flag set on defend_start; cleared on defend_end / round_start /
// stage_changed. The 1 Hz tick rebroadcasts the defend bar every second
// while active (it IS the countdown refresh); the flag only forces a
// refresh when the bar appears outside the tick cadence.
let defendBarDirty = false;

function cfgBool(key, fallback) {
  return Boolean(cfg.get(key, fallback));
}

function cfgNum(key, fallback) {
  const v = Number(cfg.get(key, fallback));
  return Number.isFinite(v) ? v : fallback;
}

export function isEnabled() {
  return cfgBool("stage_hud.enabled", true);
}

function showBanner() {
  return cfgBool("stage_hud.show_banner", true);
}

function showStageLine() {
  return cfgBool("stage_hud.show_stage_line", true);
}

function showNext() {
  return cfgBool("stage_hud.show_next", true);
}

function showDefendBar() {
  return cfgBool("stage_hud.show_defend_bar", true);
}

function barWidth() {
  return Math.max(1, Math.floor(cfgNum("stage_hud.bar_width", 16)));
}

// Stage flow is opt-in: only owner-configured stages (map JSON rules) count.
// The BSP map profile never drives the stage HUD (its rules carry stage=0).
function stageFlow() {
  return director.getStageFlow() || { total: 0, stages: [] };
}

function totalStages() {
  return stageFlow().total;
}

// ============================================================================
// Pure helpers (no reze calls — unit-testable)
// ============================================================================

/**
 * "[######....] 32s" — '#' filled, '-' empty, filled clamped to 0..width.
 * total <= 0 (or non-finite) -> all empty and "0s".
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
 * "STAGE 2/6 - HELIPAD" when total > 0, else "STAGE 2 - HELIPAD".
 * Trailing " - " is trimmed when stageName is empty.
 */
export function formatStageLine(stage, total, stageName) {
  const s = Math.max(1, Math.floor(Number(stage) || 1));
  const t = Math.floor(Number(total) || 0);
  const name = String(stageName || "").trim();
  const base = t > 0 ? `STAGE ${s}/${t}` : `STAGE ${s}`;
  return name ? `${base} - ${name}` : base;
}

/**
 * "NEXT: <label>" for the first profile stage whose order is greater than
 * currentStage (stages sorted by order). "" when there is no profile or no
 * later stage.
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

// ============================================================================
// State snapshot
// ============================================================================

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
// Renderers
// ============================================================================

// Per-player DHUD instead of broadcast target 0: skips bots/HLTV and honors
// each player's /hud toggle (hud.js isHudEnabled) so toggled-off players get
// no stage line, defend bar, or banner.
function broadcastDhudFiltered(params, text) {
  for (const p of reze.players.all()) {
    if (p && p.connected && !p.bot && !p.hltv && isHudEnabled(p.id)) {
      p.dhud(params, text);
    }
  }
}

function broadcastStageBanner(ev) {
  const line = formatStageLine(
    ev && ev.newStage,
    (ev && ev.totalStages) || 0,
    ev && ev.stageName
  );
  broadcastDhudFiltered(
    {
      r: 255,
      g: 170,
      b: 40,
      x: -1,
      y: cfgNum("stage_hud.y_banner", 0.3),
      holdTime: cfgNum("stage_hud.banner_hold", 3.0),
      fadeIn: 0.1,
      fadeOut: 0.5,
    },
    line
  );
  reze.hud.chat(0, `^4[ReZE]^1 ${line}`);
}

function renderTick() {
  if (!isEnabled()) return;

  const stage = director.getStage();
  const flow = stageFlow();

  // Stage line only when the server owner configured stages for this map
  // (map JSON rules with stage > 0) — never from the BSP profile alone.
  if (showStageLine() && flow.total > 0) {
    let text = formatStageLine(stage, flow.total, director.getStageName());
    if (showNext()) {
      const next = formatNextStage(flow, stage);
      if (next) text += "   " + next;
    }
    broadcastDhudFiltered(
      {
        r: 150,
        g: 200,
        b: 255,
        x: -1,
        y: cfgNum("stage_hud.y_stage_line", 0.1),
        holdTime: 1.2,
        fadeIn: 0.05,
        fadeOut: 0.15,
      },
      text
    );
  }

  if (showDefendBar()) {
    const d = director.getDefendState();
    if (d && d.active) {
      // Countdown refresh: rebroadcast every 1 Hz tick while the defend runs
      broadcastDhudFiltered(
        {
          r: 255,
          g: 180,
          b: 40,
          x: -1,
          y: cfgNum("stage_hud.y_defend_bar", 0.16),
          holdTime: 1.2,
          fadeIn: 0.05,
          fadeOut: 0.15,
        },
        `${d.label || "DEFEND"} ${formatProgressBar(d.remaining, d.total, barWidth())}`
      );
      defendBarDirty = false;
    } else if (defendBarDirty) {
      // Defend ended between ticks — one final refresh so the bar clears
      defendBarDirty = false;
    }
  }
}

// ============================================================================
// Init
// ============================================================================

export function initStageHud() {
  if (initialized) return;
  initialized = true;

  core.on("stage_changed", (ev) => {
    defendBarDirty = false; // reset defend bar state on stage transition
    if (!isEnabled() || !showBanner()) return;
    broadcastStageBanner(ev);
  });

  core.on("defend_start", () => {
    defendBarDirty = true;
  });

  core.on("defend_end", () => {
    defendBarDirty = false;
  });

  core.on("round_start", () => {
    defendBarDirty = false;
  });

  reze.on("tick_1hz", () => {
    renderTick();
  });
}
