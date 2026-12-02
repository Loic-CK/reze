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
  const { reze, core } = runtime;

  return {
    onEconomyLevelUp(ev) {
      if (!ev || !ev.playerId) return;
      showToast(runtime, ev.playerId, `LEVEL UP! Reached Level ${ev.newLevel}`, 3.0);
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
      reze.setTimeout(() => {
        const cur = reze.players.byId(pid);
        if (!cur || !cur.connected || cur.bot || cur.hltv) return;
        syncPlayerMoney(runtime, cur, runtime.econ.getCredits(pid), false, true);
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
        showBanner(runtime, 0, "WARMUP COMPLETE\nRestarting round...", {
          priority: BannerPriority.ROUND,
          r: 80,
          g: 255,
          b: 130,
          holdTime: 2.0,
          fadeIn: 0.05,
          fadeOut: 0.3,
        });
      }
      if (ev.newState === core.State.WARMUP) {
        runtime.lastWarmupDhudSec = -1;
        runtime.shownWarmupRestarting = false;
      }
    },

    onRoundStart() {
      runtime.defendTotal = 0.0;
      runtime.lastInfectBanner = 0.0;
      runtime.lastWarmupDhudSec = -1;
      runtime.shownWarmupRestarting = false;
      runtime.cachedHudCycle = null;
      clearAllBanners(runtime);
      syncDefendBarTime(runtime, reze.players.all(), false, 0, 0, false);
    },

    onCountdownTick(ev) {
      if (!ev) return;
      const sec = Math.max(0, Math.round(Number(ev.secondsLeft) || 0));

      if (runtime.freezeUntilSeconds > 0 && sec > runtime.freezeUntilSeconds) {
        const moveIn = sec - runtime.freezeUntilSeconds;
        showBanner(runtime, 0, `GET READY — MOVE IN ${moveIn}s\nINFECTION IN ${sec}s`, {
          priority: BannerPriority.ROUND,
          r: 80,
          g: 210,
          b: 255,
          holdTime: 1.0,
          fadeIn: 0.05,
          fadeOut: 0.15,
        });
        return;
      }

      if (runtime.freezeUntilSeconds > 0 && sec === runtime.freezeUntilSeconds) {
        showBanner(runtime, 0, `GO! RUN!\nINFECTION IN ${sec}...`, {
          priority: BannerPriority.ROUND,
          r: 80,
          g: 255,
          b: 120,
          holdTime: 1.05,
          fadeIn: 0.05,
          fadeOut: 0.15,
        });
        return;
      }

      let r = 80;
      let g = 220;
      let b = 120;
      if (sec <= 3) {
        r = 255;
        g = 60;
        b = 60;
      } else if (sec <= 6) {
        r = 255;
        g = 200;
        b = 50;
      }

      showBanner(runtime, 0, `INFECTION IN ${sec}...`, {
        priority: BannerPriority.ROUND,
        r,
        g,
        b,
        holdTime: 1.0,
        fadeIn: 0.05,
        fadeOut: 0.15,
      });
    },

    onModeStart(ev) {
      const modeName = ev && ev.mode && ev.mode.name ? ev.mode.name : "Zombie Escape";
      showBanner(runtime, 0, `[ ${modeName} ]\nZOMBIES HAVE BEEN RELEASED!`, {
        priority: BannerPriority.ROUND,
        r: 255,
        g: 80,
        b: 40,
        holdTime: 3.5,
        fadeIn: 0.1,
        fadeOut: 0.5,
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
          showBanner(runtime, 0, `${victimName} IS THE FIRST ZOMBIE!`, {
            priority: BannerPriority.ROUND,
            r: 220,
            g: 40,
            b: 40,
            holdTime: 2.5,
            fadeIn: 0.1,
            fadeOut: 0.4,
          });
        }
        return;
      }

      if (attackerId >= 1 && attackerId <= runtime.maxSlots && attackerId !== victimId) {
        const attacker = reze.players.byId(attackerId);
        if (attacker && attacker.connected) {
          showBanner(runtime, victimId, `INFECTED BY ${attacker.name}!`, {
            priority: BannerPriority.SURVIVAL,
            r: 230,
            g: 40,
            b: 40,
            holdTime: 2.0,
            fadeIn: 0.05,
            fadeOut: 0.3,
          });
          showToast(runtime, attackerId, `Infected ${victimName}!`, 2.0);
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
      showBanner(runtime, 0, `>> ${label} (${Math.ceil(dur)}s) <<`, {
        priority: BannerPriority.OBJECTIVE,
        r: 255,
        g: 210,
        b: 40,
        holdTime: 2.5,
        fadeIn: 0.1,
        fadeOut: 0.4,
      });
    },

    onDefendEnd(ev) {
      runtime.defendTotal = 0.0;
      runtime.cachedHudCycle = null;
      syncDefendBarTime(runtime, reze.players.all(), false, 0, 0, false);
      const label = ev && ev.label ? ev.label : "DEFEND";
      showBanner(runtime, 0, `${label} COMPLETE — FALL BACK!`, {
        priority: BannerPriority.OBJECTIVE,
        r: 80,
        g: 255,
        b: 120,
        holdTime: 2.5,
        fadeIn: 0.1,
        fadeOut: 0.4,
      });
    },

    onBossSpawn(ev) {
      runtime.cachedHudCycle = null;
      if (!ev) return;
      const name = ev.name || "Boss";
      const maxHp = Math.round(Number(ev.maxHp) || 0);
      showBanner(runtime, 0, `BOSS APPEARED: ${name} (${maxHp} HP)`, {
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
      const msg =
        killer && killer.connected
          ? `BOSS DEFEATED: ${name} (slain by ${killer.name})`
          : `BOSS DEFEATED: ${name}!`;
      showBanner(runtime, 0, msg, {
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
      const msg =
        act && act.connected ? `ESCAPE TRIGGERED BY ${act.name}!` : "HUMANS HAVE ESCAPED!";
      showBanner(runtime, 0, msg, {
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
          showBanner(runtime, 0, "HUMANS ESCAPED!", {
            priority: BannerPriority.ROUND, r: 60, g: 210, b: 255, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6,
          });
          break;
        case core.WinReason.HUMANS_SURVIVED:
          showBanner(runtime, 0, "HUMANS SURVIVED THE HORDE!", {
            priority: BannerPriority.ROUND, r: 80, g: 230, b: 160, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6,
          });
          break;
        case core.WinReason.HUMANS_ELIMINATED_ZM:
          showBanner(runtime, 0, "ALL ZOMBIES ELIMINATED!", {
            priority: BannerPriority.ROUND, r: 80, g: 220, b: 255, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6,
          });
          break;
        case core.WinReason.ZOMBIES_INFECTED_ALL:
          showBanner(runtime, 0, "ZOMBIES TOOK OVER THE WORLD!", {
            priority: BannerPriority.ROUND, r: 255, g: 50, b: 50, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6,
          });
          break;
        default:
          showBanner(runtime, 0, "ROUND DRAW", {
            priority: BannerPriority.ROUND, r: 200, g: 200, b: 200, holdTime: 3.5, fadeIn: 0.1, fadeOut: 0.5,
          });
          break;
      }
    },
  };
}
