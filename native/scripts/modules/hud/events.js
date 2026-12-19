import { getSafePlayerName } from "./format.js";
import {
  BannerPriority,
  clearAllBanners,
  showBanner,
  showToast,
  syncDefendBarTime,
  syncPlayerMoney,
} from "./banners.js";

export function createHudEventHandlers(runtime) {
  const { reze, core, i18n } = runtime;
  const tr = (target, key, vars) => (i18n ? i18n.t(target, key, vars) : key);

  return {
    onEconomyLevelUp(ev) {
      if (!ev || !ev.playerId) return;
      showToast(runtime, ev.playerId, tr(ev.playerId, "hud.level_up", { level: ev.newLevel }), 3.0);
    },

    onCreditsChanged(ev) {
      if (!ev || !ev.playerId) return;
      const p = reze.players.byId(ev.playerId);
      if (!p || !p.connected || p.bot || p.hltv) return;
      syncPlayerMoney(runtime, p, ev.newAmount, ev.delta !== 0, false);
    },

    onPlayerSpawn(p) {
      if (!p || !p.connected || p.bot || p.hltv) return;
      const pid = p.id;
      const sendFirstHint = Boolean(
        runtime.firstJoinHintSent &&
          !runtime.firstJoinHintSent.has(pid) &&
          runtime.core.isHuman(pid)
      );
      if (sendFirstHint) runtime.firstJoinHintSent.add(pid);
      reze.setTimeout(() => {
        const cur = reze.players.byId(pid);
        if (!cur || !cur.connected || cur.bot || cur.hltv) return;
        syncPlayerMoney(runtime, cur, runtime.econ.getCredits(pid), false, true);
        if (sendFirstHint && typeof cur.chat === "function") {
          cur.chat(tr(pid, "main.first_join_hint"));
        }
      }, 60);
    },

    onStateChanged(ev) {
      if (!ev) return;
      if (
        ev.oldState === core.State.WARMUP &&
        ev.newState !== core.State.WARMUP &&
        ev.newState !== core.State.WAITING &&
        !runtime.shownWarmupRestarting
      ) {
        runtime.shownWarmupRestarting = true;
        showBanner(runtime, 0, (p) => tr(p, "hud.warmup_banner"), {
          priority: BannerPriority.ROUND,
          r: 80,
          g: 255,
          b: 130,
          holdTime: 2.0,
          fadeIn: 0.05,
          fadeOut: 0.3,
        });
      }
      if (ev.newState !== core.State.COUNTDOWN) {
        runtime.countdownState = { active: false, secondsLeft: 0 };
      }
      if (ev.newState === core.State.WARMUP) {
        runtime.shownWarmupRestarting = false;
      }
      runtime.refreshNow?.();
    },

    onRoundStart() {
      runtime.defendTotal = 0.0;
      runtime.lastInfectBanner = 0.0;
      runtime.shownWarmupRestarting = false;
      runtime.countdownState = { active: false, secondsLeft: 0 };
      clearAllBanners(runtime);
      syncDefendBarTime(runtime, reze.players.all(), false, 0, 0, false);
      runtime.refreshNow?.();
    },

    onCountdownTick(ev) {
      if (!ev) return;
      const sec = Math.max(0, Math.round(Number(ev.secondsLeft) || 0));
      runtime.countdownState = { active: sec > 0, secondsLeft: sec };
      runtime.refreshNow?.();

      if (runtime.freezeUntilSeconds > 0 && sec === runtime.freezeUntilSeconds) {
        showBanner(runtime, 0, (p) => tr(p, "hud.go_run"), {
          priority: BannerPriority.ROUND,
          r: 80,
          g: 255,
          b: 120,
          holdTime: 1.0,
          fadeIn: 0.05,
          fadeOut: 0.2,
        });
      }
    },

    onModeStart(ev) {
      runtime.countdownState = { active: false, secondsLeft: 0 };
      runtime.refreshNow?.();
      const modeName = ev && ev.mode && ev.mode.name ? ev.mode.name : "Zombie Escape";
      showBanner(runtime, 0, (p) => tr(p, "hud.mode_released", { mode: modeName }), {
        priority: BannerPriority.ROUND,
        r: 255,
        g: 80,
        b: 40,
        holdTime: 2.4,
        fadeIn: 0.08,
        fadeOut: 0.3,
      });
    },

    onInfectPost(ev) {
      if (!ev) return;
      const victimId = ev.victim;
      const attackerId = ev.attacker || 0;
      const victimName = getSafePlayerName(victimId, reze);

      if (ev.reason === core.InfectReason.FIRST_ZOMBIE || ev.firstZm) {
        const now = reze.server.gameTime;
        if (now - runtime.lastInfectBanner >= runtime.infectThrottle) {
          runtime.lastInfectBanner = now;
          showToast(runtime, 0, (p) => tr(p, "hud.first_zombie_toast", { name: victimName }), 3.0);
        }
        return;
      }

      if (attackerId >= 1 && attackerId <= runtime.maxSlots && attackerId !== victimId) {
        const attacker = reze.players.byId(attackerId);
        if (attacker && attacker.connected) {
          showBanner(runtime, victimId, tr(victimId, "hud.infected_by_banner", { attacker: attacker.name }), {
            priority: BannerPriority.SURVIVAL,
            r: 230,
            g: 40,
            b: 40,
            holdTime: 2.0,
            fadeIn: 0.05,
            fadeOut: 0.3,
          });
          showToast(runtime, attackerId, tr(attackerId, "hud.infected_victim_toast", { victim: victimName }), 2.0);
        }
      }
    },

    onDefendStart(ev) {
      if (!ev) return;
      runtime.cachedHudCycle = null;
      const dur = Number(ev.duration) || 1;
      runtime.defendTotal = dur > 0 ? dur : 1.0;
      const label = ev.label || "DEFEND";
      syncDefendBarTime(
        runtime,
        reze.players.all(),
        Boolean(runtime.cfg.getBool("stage_hud.show_defend_bar", true)),
        dur,
        runtime.defendTotal,
        true
      );
      showBanner(runtime, 0, (p) => tr(p, "hud.defend_start_banner", { label, seconds: Math.ceil(dur) }), {
        priority: BannerPriority.OBJECTIVE,
        r: 255,
        g: 210,
        b: 40,
        holdTime: 2.5,
        fadeIn: 0.1,
        fadeOut: 0.4,
      });
      runtime.refreshNow?.();
    },

    onDefendEnd(ev) {
      runtime.defendTotal = 0.0;
      runtime.cachedHudCycle = null;
      syncDefendBarTime(runtime, reze.players.all(), false, 0, 0, false);
      const label = ev && ev.label ? ev.label : "DEFEND";
      showBanner(runtime, 0, (p) => tr(p, "hud.defend_end_banner", { label }), {
        priority: BannerPriority.OBJECTIVE,
        r: 80,
        g: 255,
        b: 120,
        holdTime: 2.5,
        fadeIn: 0.1,
        fadeOut: 0.4,
      });
      runtime.refreshNow?.();
    },

    onBossSpawn(ev) {
      runtime.cachedHudCycle = null;
      if (!ev) return;
      const name = ev.name || "Boss";
      const maxHp = Math.round(Number(ev.maxHp) || 0);
      showBanner(runtime, 0, (p) => tr(p, "hud.boss_appeared_banner", { name, hp: maxHp }), {
        priority: BannerPriority.OBJECTIVE,
        r: 255,
        g: 50,
        b: 90,
        holdTime: 3.5,
        fadeIn: 0.1,
        fadeOut: 0.5,
      });
    },

    onBossKilled(ev) {
      runtime.cachedHudCycle = null;
      if (!ev) return;
      const name = ev.name || "Boss";
      const killerId = ev.killerId || 0;
      const killer = killerId > 0 ? reze.players.byId(killerId) : null;
      const msgFn =
        killer && killer.connected
          ? (p) => tr(p, "hud.boss_defeated_by_banner", { name, killer: killer.name })
          : (p) => tr(p, "hud.boss_defeated_banner", { name });
      showBanner(runtime, 0, msgFn, {
        priority: BannerPriority.OBJECTIVE,
        r: 90,
        g: 255,
        b: 130,
        holdTime: 3.5,
        fadeIn: 0.1,
        fadeOut: 0.5,
      });
    },

    onEscapeTriggered(ev) {
      const actId = ev ? ev.activatorId || 0 : 0;
      const act = actId > 0 ? reze.players.byId(actId) : null;
      const msgFn =
        act && act.connected
          ? (p) => tr(p, "hud.escape_triggered_by_banner", { name: act.name })
          : (p) => tr(p, "hud.humans_have_escaped_banner");
      showBanner(runtime, 0, msgFn, {
        priority: BannerPriority.ROUND,
        r: 60,
        g: 200,
        b: 255,
        holdTime: 3.5,
        fadeIn: 0.1,
        fadeOut: 0.5,
      });
    },

    onRoundEnd(ev) {
      runtime.defendTotal = 0.0;
      runtime.cachedHudCycle = null;
      syncDefendBarTime(runtime, reze.players.all(), false, 0, 0, false);

      const reason = ev ? ev.reason : core.WinReason.DRAW;
      switch (reason) {
        case core.WinReason.HUMANS_ESCAPED:
          showBanner(runtime, 0, (p) => tr(p, "hud.humans_escaped_banner"), {
            priority: BannerPriority.ROUND, r: 60, g: 210, b: 255, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6,
          });
          break;
        case core.WinReason.HUMANS_SURVIVED:
          showBanner(runtime, 0, (p) => tr(p, "hud.humans_survived_banner"), {
            priority: BannerPriority.ROUND, r: 80, g: 230, b: 160, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6,
          });
          break;
        case core.WinReason.HUMANS_ELIMINATED_ZM:
          showBanner(runtime, 0, (p) => tr(p, "hud.zombies_eliminated_banner"), {
            priority: BannerPriority.ROUND, r: 80, g: 220, b: 255, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6,
          });
          break;
        case core.WinReason.ZOMBIES_INFECTED_ALL:
          showBanner(runtime, 0, (p) => tr(p, "hud.zombies_won_banner"), {
            priority: BannerPriority.ROUND, r: 255, g: 50, b: 50, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6,
          });
          break;
        default:
          showBanner(runtime, 0, (p) => tr(p, "hud.round_draw_banner"), {
            priority: BannerPriority.ROUND, r: 200, g: 200, b: 200, holdTime: 3.5, fadeIn: 0.1, fadeOut: 0.5,
          });
          break;
      }
    },
  };
}
