import {
  clamp,
  fmtInt,
  getSafePlayerName,
  resolveClassName,
} from "./format.js";
import { HudPreset } from "./preferences.js";
import {
  clearNativeWidgetsForPlayer,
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

function findNextStageName(flow, currentStage) {
  if (!flow || !Array.isArray(flow.stages) || flow.stages.length === 0) return "";
  const cur = Number(currentStage) || 0;
  const sorted = flow.stages.slice().sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
  for (const st of sorted) {
    if ((Number(st.order) || 0) > cur) {
      return String(st.label || st.targetname || "").trim();
    }
  }
  return "";
}

function buildTopObjectiveText(snap, lang, i18n) {
  const tr = (key, vars) => (i18n ? i18n.t(lang, key, vars) : key);
  const objLines = [];
  if (snap.isWarmup) {
    objLines.push(
      snap.warmupSec > 0
        ? tr("hud.warmup_line", { seconds: snap.warmupSec })
        : tr("hud.warmup_restarting")
    );
  } else if (snap.countdownSec > 0) {
    if (snap.freezeUntil > 0 && snap.countdownSec > snap.freezeUntil) {
      objLines.push(
        tr("hud.get_ready_line", {
          ready: snap.countdownSec - snap.freezeUntil,
          sec: snap.countdownSec,
        })
      );
    } else {
      objLines.push(tr("hud.infection_in_line", { sec: snap.countdownSec }));
    }
  } else {
    if (snap.showStageHeader) {
      let line1 = tr("hud.stage_prefix", { stage: Math.max(1, snap.stage), total: snap.stageTotal });
      if (snap.stageName) line1 += ` - ${snap.stageName}`;
      if (snap.escTag) {
        line1 += `  |  ${snap.escTag}`;
      } else if (snap.nextStageName) {
        line1 += `   ${tr("hud.next_prefix", { label: snap.nextStageName })}`;
      }
      objLines.push(line1);
    } else if (snap.escTag) {
      objLines.push(snap.escTag);
    }
  }

  const objLine2Parts = [];
  if (snap.showDefendLine) {
    objLine2Parts.push(`${snap.defendLabel} ${Math.ceil(snap.defendLeft)}s`);
  }
  if (snap.boss) {
    const pct = Math.round(clamp(snap.boss.hp / snap.boss.maxHp, 0, 1) * 100);
    objLine2Parts.push(
      tr(snap.boss.enraged ? "hud.enraged_boss_bar" : "hud.boss_bar", {
        name: snap.boss.name,
        pct,
      })
    );
  }
  if (objLine2Parts.length > 0) {
    objLines.push(objLine2Parts.join("  |  "));
  }
  return objLines.join("\n");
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

function resolveEscalationSummary(runtime) {
  for (const fn of runtime.escalationSummaryProviders) {
    try {
      const esc = fn();
      if (esc && esc.stage > 0) return esc;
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

function collectStatusSegments(runtime, playerId) {
  const providers = runtime.statusSegmentProviders;
  if (!Array.isArray(providers) || providers.length === 0) return "";
  const parts = [];
  for (const fn of providers) {
    if (parts.length >= 3) break;
    try {
      const seg = fn(playerId);
      if (typeof seg === "string") {
        const trimmed = seg.trim();
        if (trimmed) parts.push(trimmed.slice(0, 24));
      }
    } catch (_err) {
      // ignore provider failure
    }
  }
  return parts.join("  |  ");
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
  const { reze, cfg, core, classes, director, econ, i18n } = runtime;
  const holdTime = runtime.refreshHz >= 2 ? 0.65 : 1.15;

  if (subTick === 0 || !runtime.cachedHudCycle) {
    const state = core.getState();
    const counts = core.getCounts();
    const aliveHumans = counts.aliveHumans;
    const aliveZombies = counts.aliveZombies;

    let isWarmup = false;
    let warmupSec = 0;
    let countdownSec = 0;
    let baseColor = null;
    if (state === core.State.WARMUP) {
      isWarmup = true;
      warmupSec = Math.ceil(core.getStateTimeLeft());
      baseColor = warmupSec <= 3 ? [80, 255, 130] : [255, 210, 75];
    } else if (runtime.countdownState && runtime.countdownState.active && runtime.countdownState.secondsLeft > 0) {
      countdownSec = runtime.countdownState.secondsLeft;
      if (runtime.freezeUntilSeconds > 0 && countdownSec > runtime.freezeUntilSeconds) {
        baseColor = [80, 215, 255];
      } else {
        baseColor = countdownSec <= 3 ? [255, 70, 60] : countdownSec <= 6 ? [255, 205, 55] : [90, 235, 130];
      }
    }

    const leaderId = director.getLeader();
    const leaderName = leaderId > 0 ? getSafePlayerName(leaderId, reze) : "";
    const stage = director.getStage();
    const stageName = String(director.getStageName() || "").trim();
    const flow = queryStageFlowSafe(director);
    const esc = resolveEscalationSummary(runtime);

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
    let escTag = "";
    if (esc) {
      escTag = `ESC ${esc.stage}/${esc.maxStage} ${esc.name}`;
      if (esc.eclipseStep >= 0) escTag += ` [${esc.eclipseStep + 1}/3]`;
    }
    const showStageHeader = stageHudEnabled && showStageLine && flow.total > 0;
    const nextStageName = !escTag && showNextStage ? findNextStageName(flow, stage) : "";
    const showDefendLine = defending && runtime.showDefendBar && stageHudShowDefend;

    let objColor = baseColor || [150, 205, 255];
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
      defendLabel,
      showDefendLine,
      isWarmup,
      warmupSec,
      countdownSec,
      freezeUntil: runtime.freezeUntilSeconds,
      stage,
      stageTotal: flow.total,
      stageName,
      escTag,
      showStageHeader,
      nextStageName,
      boss,
      isWarmupOrCountdown: Boolean(isWarmup || countdownSec > 0),
      hasTopObjective: Boolean(isWarmup || countdownSec > 0 || showStageHeader || escTag || showDefendLine || boss),
      topTextByLang: new Map(),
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
    const playerLang = i18n ? i18n.getPlayerLang(id) : "en";

    // CH 2: Unified Top Objective Bar
    if (snap.hasTopObjective && (!isMinimal || defending || snap.isWarmupOrCountdown)) {
      let topText = snap.topTextByLang.get(playerLang);
      if (topText === undefined) {
        topText = buildTopObjectiveText(snap, playerLang, i18n);
        snap.topTextByLang.set(playerLang, topText);
      }
      if (topText) {
        const [tr, tg, tb] = snap.topObjectiveColor;
        p.hud(
          {
            r: tr,
            g: tg,
            b: tb,
            x: -1.0,
            y: 0.02,
            holdTime,
            fadeIn: 0,
            fadeOut: 0.05,
            channel: runtime.objectiveChannel,
          },
          topText
        );
        runtime.hadTopObjective[id] = true;
      }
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
        const leaderSuffix =
          leaderId > 0
            ? i18n
              ? i18n.t(playerLang, "hud.leader_suffix", { name: leaderName })
              : `  |  Leader: ${leaderName}`
            : "";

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
    const classOverride = runtime.playerClassOverrides ? runtime.playerClassOverrides[tid] : null;
    const clsName = (classOverride && classOverride.name) || resolveClassName(tid, core, classes);
    const hp = Math.max(0, Math.round(target.health));
    const level = Math.max(1, econ.getLevel(tid));
    const xp = econ.getXp(tid);
    const nextXp = Math.max(1, econ.getNextLevelXp(tid));
    const xpPct = clamp(Math.round((xp / nextXp) * 100), 0, 100);
    const isTargetLeader = leaderId > 0 && tid === leaderId;
    const isZm = core.isZombie(tid);

    let [r, g, b] = runtime.colorHuman;
    if (classOverride && Array.isArray(classOverride.rgb) && classOverride.rgb.length === 3) {
      [r, g, b] = classOverride.rgb;
    } else if (isZm) {
      [r, g, b] = runtime.colorZombie;
    } else if (isTargetLeader) {
      r = 255;
      g = 215;
      b = 60;
    }

    const prefix = spectating
      ? i18n
        ? i18n.t(playerLang, "hud.spec_prefix", { name: target.name })
        : `[SPEC: ${target.name}] `
      : isTargetLeader
        ? i18n
          ? i18n.t(playerLang, "hud.leader_tag")
          : "[LEADER] "
        : "";
    const hpSegment = isZm || hp > 255 ? `  |  HP: ${fmtInt(hp)}` : "";
    const extraSegments = collectStatusSegments(runtime, tid);
    const extraSuffix = extraSegments ? `  |  ${extraSegments}` : "";
    const rawStatusLine = `${prefix}${clsName}${hpSegment}  |  Lv.${level} (${xpPct}%)  |  H:${aliveHumans} Z:${aliveZombies}${extraSuffix}`;
    const statusLine = rawStatusLine.length > 120 ? rawStatusLine.slice(0, 120) : rawStatusLine;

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
