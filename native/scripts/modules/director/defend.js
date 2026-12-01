export function createDefendController({ reze, core, getDefaultLabel, sanitizeLabel }) {
  let active = false;
  let endTime = 0;
  let duration = 0;
  let label = "DEFEND";

  function start(nextLabel, seconds, activatorId = 0) {
    const secs = Number(seconds) || 0;
    if (secs <= 0) return;
    const dur = secs;
    active = true;
    duration = dur;
    endTime = reze.server.gameTime + dur;
    label = sanitizeLabel(
      nextLabel && String(nextLabel).trim() ? String(nextLabel) : getDefaultLabel()
    );

    core.emit("defend_start", {
      duration: dur,
      label,
      activatorId,
    });
  }

  function stop(completed = true) {
    if (!active) return;
    const completedLabel = label;
    active = false;
    endTime = 0;
    duration = 0;
    if (completed) {
      core.emit("defend_end", { label: completedLabel });
    }
  }

  function getState() {
    if (!active) {
      return { active: false, label: "", remaining: 0, total: 0 };
    }
    const remaining = Math.max(0, endTime - reze.server.gameTime);
    if (remaining <= 0) {
      return { active: false, label, remaining: 0, total: duration };
    }
    return {
      active: true,
      label,
      remaining,
      total: Math.max(duration, remaining),
    };
  }

  function tick(gameTime) {
    if (active && gameTime >= endTime) {
      stop(true);
    }
  }

  return { start, stop, getState, tick };
}
