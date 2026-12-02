import {
  clamp,
  fmtInt,
  getSafePlayerName,
  resolveClassName,
} from "./format.js";
import { HudPreset } from "./preferences.js";
import {
  BannerPriority,
  clearNativeWidgetsForPlayer,
  showBanner,
  syncDefendBarTime,
  syncPlayerMoney,
  syncPlayerStatusIcons,
} from "./banners.js";

function getSpectatedTarget(player, runtime) {
  const ent = runtime.reze.entities.byId(player.id);
  if (!ent || !ent.valid) return null;
  const specId = ent.getIntUser(2);
  if (specId >= 1 && specId <= runtime.maxSlots && specId !== player.id) {
    const target = runtime.reze.players.byId(specId);
    if (target && target.connected && target.alive) {
      return target;
    }
  }
  return null;
}

function queryStageFlowSafe(director) {
  try {
    return director.getStageFlow() || { total: 0, stages: [] };
  } catch (_err) {
    return { total: 0, stages: [] };
  }
}

function formatNextStageLabel(flow, currentStage) {
  if (!flow || !Array.isArray(flow.stages) || flow.stages.length === 0) return "";
  const cur = Number(currentStage) || 0;
  const sorted = flow.stages.slice().sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
  for (const st of sorted) {
    if ((Number(st.order) || 0) > cur) {
      const label = String(st.label || st.targetname || "").trim();
      return label ? `NEXT: ${label}` : "";
    }
  }
  return "";
}

function resolveActiveBossSummary(runtime) {
  const dirBoss = runtime.director.getBossState();
  if (dirBoss && dirBoss.active && dirBoss.hp > 0 && dirBoss.maxHp > 0) {
    return {
      name: dirBoss.name || "Boss",
      hp: dirBoss.hp,
      maxHp: dirBoss.maxHp,
      enraged: false,
    };
  }
  for (const fn of runtime.bossSummaryProviders) {
    try {
      const b = fn();
      if (b && b.active && b.hp > 0 && b.maxHp > 0) {
        return b;
      }
    } catch (_err) {
      // ignore provider failure
    }
  }
  return null;
}

function collectStatusEffects(runtime, playerId) {
  const out = {
    burning: false,
    frozen: false,
    isLeader: runtime.cachedHudCycle ? runtime.cachedHudCycle.leaderId === playerId : false,
    materia: null,
  };
  for (const fn of runtime.statusEffectProviders) {
    try {
      const res = fn(playerId);
      if (!res || typeof res !== "object") continue;
      if (res.burning) out.burning = true;
      if (res.frozen) out.frozen = true;
      if (res.materia) out.materia = res.materia;
    } catch (_err) {
      // ignore provider failure
    }
  }
  return out;
}

export function clearChannelForPlayer(player, channel) {
  if (!player || !player.connected || player.bot || player.hltv) return;
  player.hud(
    { r: 0, g: 0, b: 0, x: 0, y: 0, holdTime: 0.01, fadeIn: 0, fadeOut: 0, channel },
    " "
  );
}

export function renderSpeedometers(runtime, humans, sim = false) {
  const {
    reze,
    slotPrefs,
    speedometerEnabledCount,
    lastSpeedSent,
    speedFreshTicks,
    speedChannel,
  } = runtime;

  if (!sim && speedometerEnabledCount <= 0) return;
  for (let i = 0; i < humans.length; i++) {
    const p = humans[i];
    const pref = slotPrefs[p.id];
    const active = pref && pref.preset !== HudPreset.OFF && (pref.speed || (sim && Boolean(p.bot)));
    if (!active) continue;

    let target = p;
    if (!p.alive) {
      target = getSpectatedTarget(p, runtime);
      if (!target) continue;
    }

    const speed = Math.round(reze.vec.length2D(target.velocity));
    if (speed === lastSpeedSent[p.id] && speedFreshTicks[p.id] < 4) {
      speedFreshTicks[p.id]++;
      continue;
    }
    lastSpeedSent[p.id] = speed;
    speedFreshTicks[p.id] = 0;

    let r = 230;
    let g = 230;
    let b = 230;
    if (speed >= 420) {
      r = 255;
      g = 215;
      b = 50;
    } else if (speed >= 340) {
      r = 80;
      g = 255;
      b = 110;
    } else if (speed >= 260) {
      r = 80;
      g = 220;
      b = 255;
    }

    p.hud(
      {
        r,
        g,
        b,
        x: -1.0,
        y: 0.78,
        effects: 0,
        fxTime: 0.0,
        holdTime: 0.55,
        fadeIn: 0.0,
        fadeOut: 0.04,
        channel: speedChannel,
      },
      `${speed} u/s`
    );
  }
}

export function renderAllHuds(runtime, humans, sim = false, subTick = 0, stride = 1) {
  const { reze, cfg, core, classes, director, econ } = runtime;
  const holdTime = runtime.refreshHz >= 2 ? 0.65 : 1.15;

  if (subTick === 0 || !runtime.cachedHudCycle) {
    const state = core.getState();
    const counts = core.getCounts();
    const aliveHumans = counts.aliveHumans;
    const aliveZombies = counts.aliveZombies;

    let warmupLine = "";
    if (state === core.State.WARMUP) {
      const warmupSec = Math.ceil(core.getStateTimeLeft());
      if (warmupSec > 0) {
        warmupLine = `WARMUP — Restart in ${warmupSec}s`;
        if (runtime.showDhud && warmupSec !== runtime.lastWarmupDhudSec) {
          runtime.lastWarmupDhudSec = warmupSec;
          const wr = warmupSec <= 3 ? 80 : 255;
          const wg = warmupSec <= 3 ? 255 : 200;
          const wb = warmupSec <= 3 ? 130 : 50;
          showBanner(
            runtime,
            0,
            `WARMUP — Game restarting in ${warmupSec} ${warmupSec === 1 ? "second" : "seconds"}...`,
            { priority: BannerPriority.ROUND, r: wr, g: wg, b: wb, holdTime: 1.05, fadeIn: 0.05, fadeOut: 0.15 }
          );
        }
      } else {
        warmupLine = "WARMUP COMPLETE — Restarting...";
      }
    }

    const leaderId = director.getLeader();
    const leaderName = leaderId > 0 ? getSafePlayerName(leaderId, reze) : "";
    const stage = director.getStage();
    const stageName = director.getStageName();
    const flow = queryStageFlowSafe(director);

    const stageHudEnabled = Boolean(cfg.getBool("stage_hud.enabled", true));
    const showStageLine = Boolean(cfg.getBool("stage_hud.show_stage_line", true));
    const showNextStage = Boolean(cfg.getBool("stage_hud.show_next", true));
    const stageHudShowDefend = Boolean(cfg.getBool("stage_hud.show_defend_bar", true));

    let defending = false;
    let defendLeft = 0;
    let defendTotal = 0;
    let defendLabel = "DEFEND";
    const def = director.getDefendState();
    if (def && def.active && def.remaining > 0) {
      defending = true;
      defendLeft = def.remaining;
      defendTotal = Math.max(runtime.defendTotal, def.total || def.remaining, 1);
      runtime.defendTotal = defendTotal;
      defendLabel = def.label || "DEFEND";
    }

    const boss = runtime.showBossBar ? resolveActiveBossSummary(runtime) : null;

    // Unified Top Objective Bar (CH 2, max 2 lines)
    const objLines = [];
    if (warmupLine) {
      objLines.push(warmupLine);
    } else if (stageHudEnabled && showStageLine && flow.total > 0) {
      const namePart = String(stageName || "").trim();
      let line1 = `STAGE ${Math.max(1, stage)}/${flow.total}`;
      if (namePart) line1 += ` - ${namePart}`;
      if (showNextStage) {
        const nxt = formatNextStageLabel(flow, stage);
        if (nxt) line1 += `   ${nxt}`;
      }
      objLines.push(line1);
    }

    const objLine2Parts = [];
    if (defending && runtime.showDefendBar && stageHudShowDefend) {
      objLine2Parts.push(`${defendLabel} ${Math.ceil(defendLeft)}s`);
    }
    if (boss) {
      const pct = Math.round(clamp(boss.hp / boss.maxHp, 0, 1) * 100);
      objLine2Parts.push(`${boss.enraged ? "ENRAGED " : ""}BOSS: ${boss.name} ${pct}%`);
    }
    if (objLine2Parts.length > 0) {
      objLines.push(objLine2Parts.join("  |  "));
    }

    let objColor = [150, 205, 255];
    if (boss && boss.enraged) {
      objColor = [255, 70, 50];
    } else if (defending && defendLeft <= 5.0) {
      objColor = [255, 95, 60];
    } else if (defending) {
      objColor = [255, 200, 65];
    } else if (boss) {
      objColor = [255, 110, 120];
    }

    runtime.cachedHudCycle = {
      aliveHumans,
      aliveZombies,
      leaderId,
      leaderName,
      defending,
      defendLeft,
      defendTotal,
      topObjectiveText: objLines.join("\n"),
      topObjectiveColor: objColor,
    };
  }

  const snap = runtime.cachedHudCycle;
  const { aliveHumans, aliveZombies, leaderId, leaderName, defending, defendLeft, defendTotal } = snap;

  for (let i = 0; i < humans.length; i++) {
    if (((i + subTick) % stride) !== 0) continue;
    const p = humans[i];
    const id = p.id;
    const pref = runtime.slotPrefs[id];
    const hudOn = runtime.hudEnabled && pref && (pref.preset !== HudPreset.OFF || (sim && Boolean(p.bot)));

    if (!hudOn) {
      if (runtime.hadTopObjective[id]) {
        clearChannelForPlayer(p, runtime.objectiveChannel);
        runtime.hadTopObjective[id] = false;
      }
      clearNativeWidgetsForPlayer(runtime, p);
      continue;
    }

    const isMinimal = pref.preset === HudPreset.MINIMAL;

    // CH 2: Unified Top Objective Bar
    if (snap.topObjectiveText && (!isMinimal || defending)) {
      const [tr, tg, tb] = snap.topObjectiveColor;
      p.hud(
        {
          r: tr,
          g: tg,
          b: tb,
          x: -1.0,
          y: 0.03,
          holdTime,
          fadeIn: 0,
          fadeOut: 0.05,
          channel: runtime.objectiveChannel,
        },
        snap.topObjectiveText
      );
      runtime.hadTopObjective[id] = true;
    } else if (runtime.hadTopObjective[id]) {
      clearChannelForPlayer(p, runtime.objectiveChannel);
      runtime.hadTopObjective[id] = false;
    }

    // Native Money & StatusIcon & BarTime2 sync
    const selfCredits = econ.getCredits(id);
    syncPlayerMoney(runtime, p, selfCredits, false, false);
    const fxState = collectStatusEffects(runtime, id);
    syncPlayerStatusIcons(runtime, p, pref, fxState);

    // CH 1: Compact Player Status Strip (bottom-left, y=0.86)
    let target = p;
    let spectating = false;
    if (!p.alive) {
      const spec = getSpectatedTarget(p, runtime);
      if (spec) {
        target = spec;
        spectating = true;
      } else {
        const level = Math.max(1, econ.getLevel(id));
        const xp = econ.getXp(id);
        const nextXp = Math.max(1, econ.getNextLevelXp(id));
        const xpPct = clamp(Math.round((xp / nextXp) * 100), 0, 100);
        const leaderSuffix = leaderId > 0 ? `  |  Leader: ${leaderName}` : "";

        p.hud(
          {
            r: 190,
            g: 210,
            b: 230,
            x: 0.02,
            y: 0.86,
            holdTime,
            fadeIn: 0,
            fadeOut: 0.05,
            channel: runtime.statusChannel,
          },
          `Lv.${level} (${xpPct}%)  |  H:${aliveHumans} Z:${aliveZombies}${leaderSuffix}`
        );
        continue;
      }
    }

    const tid = target.id;
    const clsName = resolveClassName(tid, core, classes);
    const hp = Math.max(0, Math.round(target.health));
    const level = Math.max(1, econ.getLevel(tid));
    const xp = econ.getXp(tid);
    const nextXp = Math.max(1, econ.getNextLevelXp(tid));
    const xpPct = clamp(Math.round((xp / nextXp) * 100), 0, 100);
    const isTargetLeader = leaderId > 0 && tid === leaderId;
    const isZm = core.isZombie(tid);

    let [r, g, b] = runtime.colorHuman;
    if (isZm) {
      [r, g, b] = runtime.colorZombie;
    } else if (isTargetLeader) {
      r = 255;
      g = 215;
      b = 60;
    }

    const prefix = spectating
      ? `[SPEC: ${target.name}] `
      : isTargetLeader
        ? "[LEADER] "
        : "";
    const hpSegment = isZm || hp > 255 ? `  |  HP: ${fmtInt(hp)}` : "";
    const statusLine = `${prefix}${clsName}${hpSegment}  |  Lv.${level} (${xpPct}%)  |  H:${aliveHumans} Z:${aliveZombies}`;

    p.hud(
      {
        r,
        g,
        b,
        x: 0.02,
        y: 0.86,
        holdTime,
        fadeIn: 0,
        fadeOut: 0.05,
        channel: runtime.statusChannel,
      },
      statusLine
    );
  }

  // Sync native BarTime2 for active defend state on the 0th slice of each cycle
  if (subTick === 0) {
    syncDefendBarTime(
      runtime,
      humans,
      defending && Boolean(cfg.getBool("stage_hud.show_defend_bar", true)),
      defendLeft,
      defendTotal,
      false
    );
  }
}
