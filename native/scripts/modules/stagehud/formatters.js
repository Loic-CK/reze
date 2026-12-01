/**
 * Pure text formatters for the stage-flow HUD.
 */

/**
 * "[######------] 32s" — '#' filled, '-' empty, filled clamped to 0..width.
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
