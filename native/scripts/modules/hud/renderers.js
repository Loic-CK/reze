import {
  buildSegmentedBar,
  clamp,
  getGameStateLabel,
  getSafePlayerName,
  resolveClassName,
  resolveRoleBadge,
} from "./format.js";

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

export function renderSpeedometers(runtime, humans, sim = false) {
  const {
    reze,
    playerHudOn,
    playerSpeedometer,
    speedometerEnabledCount,
    lastSpeedSent,
    speedFreshTicks,
    speedChannel,
  } = runtime;

  if (!sim && speedometerEnabledCount <= 0) return;
  for (let i = 0; i < humans.length; i++) {
    const p = humans[i];
    const hudOn = playerHudOn[p.id] || (sim && Boolean(p.bot));
    if (!hudOn || !playerSpeedometer[p.id]) continue;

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
    const curMode = core.getCurrentMode();

    let modeName = "";
    if (state === core.State.WARMUP) {
      const warmupSec = Math.ceil(core.getStateTimeLeft());
      if (warmupSec > 0) {
        modeName = `Warmup (Restart in ${warmupSec}s)`;
        if (runtime.showDhud && warmupSec !== runtime.lastWarmupDhudSec) {
          runtime.lastWarmupDhudSec = warmupSec;
          const wr = warmupSec <= 3 ? 80 : 255;
          const wg = warmupSec <= 3 ? 255 : 200;
          const wb = warmupSec <= 3 ? 130 : 50;
          reze.hud.dhud(
            0,
            { r: wr, g: wg, b: wb, x: -1.0, y: 0.24, holdTime: 1.05, fadeIn: 0.05, fadeOut: 0.15 },
            `WARMUP — Game restarting in ${warmupSec} ${warmupSec === 1 ? "second" : "seconds"}...`
          );
        }
      } else {
        modeName = "Warmup (Restarting...)";
        if (runtime.showDhud && runtime.lastWarmupDhudSec > 0 && !runtime.shownWarmupRestarting) {
          runtime.shownWarmupRestarting = true;
          reze.hud.dhud(
            0,
            { r: 80, g: 255, b: 130, x: -1.0, y: 0.24, holdTime: 2.0, fadeIn: 0.05, fadeOut: 0.3 },
            "WARMUP COMPLETE\nRestarting round..."
          );
        }
      }
    } else if (curMode && curMode.name) {
      modeName = curMode.name;
    } else {
      modeName = getGameStateLabel(state, core);
    }

    const leaderId = director.getLeader();
    const leaderName = leaderId > 0 ? getSafePlayerName(leaderId, reze) : "";
    const stage = director.getStage();
    const stageName = director.getStageName();
    const flow = director.getStageFlow();

    const stageHudOwnsDefend =
      Boolean(cfg.get("stage_hud.enabled", true)) &&
      Boolean(cfg.get("stage_hud.show_defend_bar", true));

    let defending = false;
    let defendLeft = 0;
    let defendMsg = "";
    if (runtime.showDefendBar && !stageHudOwnsDefend) {
      const def = director.getDefendState();
      if (def && def.active && def.remaining > 0) {
        defending = true;
        defendLeft = def.remaining;
        const total = Math.max(runtime.defendTotal, def.total || def.remaining, 1);
        runtime.defendTotal = total;
        const label = def.label || "DEFEND";
        const bar = buildSegmentedBar(runtime.hudBarSegments, defendLeft / total);
        defendMsg = `[ ${label}: ${Math.ceil(defendLeft)}s ]\n[${bar}]`;
      }
    }

    let bossActive = false;
    let bossMsg = "";
    if (runtime.showBossBar) {
      const boss = director.getBossState();
      if (boss && boss.active && boss.hp > 0 && boss.maxHp > 0) {
        bossActive = true;
        const ratio = clamp(boss.hp / boss.maxHp, 0, 1);
        const bar = buildSegmentedBar(runtime.hudBarSegments, ratio);
        bossMsg = `[ BOSS: ${boss.name || "Boss"} | ${Math.round(boss.hp)} / ${Math.round(boss.maxHp)} (${Math.round(ratio * 100)}%) ]\n[${bar}]`;
      }
    }

    runtime.cachedHudCycle = {
      state,
      counts,
      aliveHumans,
      aliveZombies,
      modeName,
      leaderId,
      leaderName,
      stage,
      stageName,
      flow,
      stageHudOwnsDefend,
      defending,
      defendLeft,
      defendMsg,
      bossActive,
      bossMsg,
    };
  }

  const snap = runtime.cachedHudCycle;
  const aliveHumans = snap.aliveHumans;
  const aliveZombies = snap.aliveZombies;
  const modeName = snap.modeName;
  const leaderId = snap.leaderId;
  const leaderName = snap.leaderName;
  const stage = snap.stage;
  const stageName = snap.stageName;
  const flow = snap.flow;
  const defending = snap.defending;
  const defendLeft = snap.defendLeft;
  const defendMsg = snap.defendMsg;
  const bossActive = snap.bossActive;
  const bossMsg = snap.bossMsg;

  for (let i = 0; i < humans.length; i++) {
    if (((i + subTick) % stride) !== 0) continue;
    const p = humans[i];
    const id = p.id;
    const hudOn = runtime.playerHudOn[id] || (sim && Boolean(p.bot));
    if (!hudOn) continue;

    if (defending) {
      const dr = 255;
      const dg = defendLeft <= 5.0 ? 80 : 220;
      const db = defendLeft <= 5.0 ? 50 : 60;
      p.hud(
        { r: dr, g: dg, b: db, x: -1.0, y: 0.08, holdTime, fadeIn: 0, fadeOut: 0.05, channel: runtime.defendChannel },
        defendMsg
      );
    }

    if (bossActive) {
      p.hud(
        {
          r: 255,
          g: 60,
          b: 100,
          x: -1.0,
          y: defending ? 0.15 : 0.08,
          holdTime,
          fadeIn: 0,
          fadeOut: 0.05,
          channel: runtime.bossChannel,
        },
        bossMsg
      );
    }

    let target = p;
    let spectating = false;
    if (!p.alive) {
      const spec = getSpectatedTarget(p, runtime);
      if (spec) {
        target = spec;
        spectating = true;
      } else {
        const credits = econ.getCredits(id);
        const level = Math.max(1, econ.getLevel(id));
        const xp = econ.getXp(id);
        const nextXp = Math.max(1, econ.getNextLevelXp(id));
        const xpBar = buildSegmentedBar(runtime.hudXpBarSegments, xp / nextXp);
        const leaderSuffix = leaderId > 0 ? `  |  Leader: ${leaderName}` : "";

        p.hud(
          { r: 190, g: 210, b: 230, x: 0.02, y: 0.80, holdTime, fadeIn: 0, fadeOut: 0.05, channel: runtime.statusChannel },
          `ReZE | ${modeName}\n${runtime.currencyName}: ${credits}  |  Level ${level}  |  XP: ${xp}/${nextXp} [${xpBar}]\nHumans: ${aliveHumans}  |  Zombies: ${aliveZombies}${leaderSuffix}`
        );
        continue;
      }
    }

    const tid = target.id;
    const roleTag = resolveRoleBadge(tid, core);
    const clsName = resolveClassName(tid, core, classes);
    const hp = Math.max(0, Math.round(target.health));
    const armor = Math.max(0, Math.round(target.armor));
    const credits = econ.getCredits(tid);
    const level = Math.max(1, econ.getLevel(tid));
    const xp = econ.getXp(tid);
    const nextXp = Math.max(1, econ.getNextLevelXp(tid));
    const xpBar = buildSegmentedBar(runtime.hudXpBarSegments, xp / nextXp);
    const isTargetLeader = leaderId > 0 && tid === leaderId;

    let [r, g, b] = runtime.colorHuman;
    if (core.isZombie(tid)) {
      [r, g, b] = runtime.colorZombie;
    } else if (isTargetLeader) {
      r = 255;
      g = 215;
      b = 60;
    }

    if (runtime.playerHudCompact[id]) {
      let line = "";
      if (spectating) {
        line = `[SPEC: ${target.name}${isTargetLeader ? " [LEADER]" : ""}] [${roleTag}] ${clsName} | HP:${hp} AP:${armor} | ${runtime.currencyName}:${credits} | Lv.${level} (${xp}/${nextXp}) | H:${aliveHumans} Z:${aliveZombies}`;
      } else {
        line = `${isTargetLeader ? "[LEADER] " : ""}[${roleTag}] ${clsName} | HP:${hp} AP:${armor} | ${runtime.currencyName}:${credits} | Lv.${level} (${xp}/${nextXp}) | H:${aliveHumans} Z:${aliveZombies} | ${modeName}`;
      }
      p.hud(
        { r, g, b, x: 0.02, y: 0.90, holdTime, fadeIn: 0, fadeOut: 0.05, channel: runtime.statusChannel },
        line
      );
    } else {
      let text = "";
      if (spectating) {
        text += `Spectating: ${target.name}${isTargetLeader ? " [LEADER]" : ""}\n`;
      } else if (isTargetLeader) {
        text += "[ TEAM LEADER ]\n";
      }

      text += `[${roleTag}] ${clsName}  |  HP: ${hp}  |  AP: ${armor}\n`;
      text += `${runtime.currencyName}: ${credits}  |  Level ${level}  |  XP: ${xp}/${nextXp} [${xpBar}]\n`;
      text += `Humans: ${aliveHumans} vs Zombies: ${aliveZombies}  |  ${modeName}`;

      if (flow && flow.total > 0) {
        if (stageName) {
          text += `  |  Stage ${stage}: ${stageName}`;
        } else if (stage > 1) {
          text += `  |  Stage ${stage}`;
        }
      }

      if (leaderId > 0 && !isTargetLeader) {
        text += `\nLeader: ${leaderName}`;
      }

      p.hud(
        { r, g, b, x: 0.02, y: 0.78, holdTime, fadeIn: 0, fadeOut: 0.05, channel: runtime.statusChannel },
        text
      );
    }
  }
}
