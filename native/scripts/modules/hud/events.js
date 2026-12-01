import { getSafePlayerName } from "./format.js";

export function createHudEventHandlers(runtime) {
  const { reze, core } = runtime;

  return {
    onEconomyLevelUp(ev) {
      if (!runtime.hudEnabled || !runtime.showDhud || !ev) return;
      const id = ev.playerId;
      const p = reze.players.byId(id);
      if (!p || !p.connected || p.bot || p.hltv) return;
      p.dhud(
        { r: 255, g: 215, b: 40, x: -1.0, y: 0.28, holdTime: 3.2, fadeIn: 0.08, fadeOut: 0.4 },
        `LEVEL UP!\nYou reached Level ${ev.newLevel}!`
      );
    },

    onStateChanged(ev) {
      if (!ev) return;
      if (
        ev.oldState === core.State.WARMUP &&
        ev.newState !== core.State.WARMUP &&
        ev.newState !== core.State.WAITING &&
        !runtime.shownWarmupRestarting &&
        runtime.hudEnabled &&
        runtime.showDhud
      ) {
        runtime.shownWarmupRestarting = true;
        reze.hud.dhud(
          0,
          { r: 80, g: 255, b: 130, x: -1.0, y: 0.24, holdTime: 2.0, fadeIn: 0.05, fadeOut: 0.3 },
          "WARMUP COMPLETE\nRestarting round..."
        );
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
    },

    onCountdownTick(ev) {
      if (!runtime.hudEnabled || !runtime.showDhud || !ev) return;
      const sec = Math.max(0, Math.round(Number(ev.secondsLeft) || 0));

      if (runtime.freezeUntilSeconds > 0 && sec > runtime.freezeUntilSeconds) {
        const moveIn = sec - runtime.freezeUntilSeconds;
        reze.hud.dhud(
          0,
          { r: 80, g: 210, b: 255, x: -1.0, y: 0.24, holdTime: 1.0, fadeIn: 0.05, fadeOut: 0.15 },
          `GET READY — MOVE IN ${moveIn}s\nINFECTION IN ${sec}s`
        );
        return;
      }

      if (runtime.freezeUntilSeconds > 0 && sec === runtime.freezeUntilSeconds) {
        reze.hud.dhud(
          0,
          { r: 80, g: 255, b: 120, x: -1.0, y: 0.24, holdTime: 1.05, fadeIn: 0.05, fadeOut: 0.15 },
          `GO! RUN!\nINFECTION IN ${sec}...`
        );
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

      reze.hud.dhud(
        0,
        { r, g, b, x: -1.0, y: 0.24, holdTime: 1.0, fadeIn: 0.05, fadeOut: 0.15 },
        `INFECTION IN ${sec}...`
      );
    },

    onModeStart(ev) {
      if (!runtime.hudEnabled || !runtime.showDhud) return;
      const modeName = ev && ev.mode && ev.mode.name ? ev.mode.name : "Zombie Escape";
      reze.hud.dhud(
        0,
        { r: 255, g: 80, b: 40, x: -1.0, y: 0.22, holdTime: 3.5, fadeIn: 0.1, fadeOut: 0.5 },
        `[ ${modeName} ]\nZOMBIES HAVE BEEN RELEASED!`
      );
    },

    onInfectPost(ev) {
      if (!runtime.hudEnabled || !runtime.showDhud || !ev) return;
      const victimId = ev.victim;
      const attackerId = ev.attacker || 0;
      const victimName = getSafePlayerName(victimId, reze);

      if (ev.reason === core.InfectReason.FIRST_ZOMBIE || ev.firstZm) {
        const now = reze.server.gameTime;
        if (now - runtime.lastInfectBanner >= runtime.infectThrottle) {
          runtime.lastInfectBanner = now;
          reze.hud.dhud(
            0,
            { r: 220, g: 40, b: 40, x: -1.0, y: 0.30, holdTime: 2.5, fadeIn: 0.1, fadeOut: 0.4 },
            `${victimName} IS THE FIRST ZOMBIE!`
          );
        }
        return;
      }

      if (attackerId >= 1 && attackerId <= runtime.maxSlots && attackerId !== victimId) {
        const victim = reze.players.byId(victimId);
        const attacker = reze.players.byId(attackerId);
        if (attacker && attacker.connected) {
          if (victim && victim.connected && !victim.bot && !victim.hltv) {
            victim.dhud(
              { r: 230, g: 40, b: 40, x: -1.0, y: 0.32, holdTime: 2.0, fadeIn: 0.05, fadeOut: 0.3 },
              `INFECTED BY ${attacker.name}!`
            );
          }
          if (!attacker.bot && !attacker.hltv) {
            attacker.dhud(
              { r: 80, g: 255, b: 80, x: -1.0, y: 0.32, holdTime: 1.5, fadeIn: 0.05, fadeOut: 0.25 },
              `YOU INFECTED ${victimName}!`
            );
          }
        }
      }
    },

    onDefendStart(ev) {
      if (!ev) return;
      runtime.cachedHudCycle = null;
      const dur = Number(ev.duration) || 1;
      runtime.defendTotal = dur > 0 ? dur : 1.0;
      if (!runtime.hudEnabled || !runtime.showDhud) return;
      const label = ev.label || "DEFEND";
      reze.hud.dhud(
        0,
        { r: 255, g: 210, b: 40, x: -1.0, y: 0.16, holdTime: 2.5, fadeIn: 0.1, fadeOut: 0.4 },
        `>> ${label} (${Math.ceil(dur)}s) <<`
      );
    },

    onDefendEnd(ev) {
      runtime.defendTotal = 0.0;
      runtime.cachedHudCycle = null;
      if (!runtime.hudEnabled || !runtime.showDhud) return;
      const label = ev && ev.label ? ev.label : "DEFEND";
      reze.hud.dhud(
        0,
        { r: 80, g: 255, b: 120, x: -1.0, y: 0.16, holdTime: 2.5, fadeIn: 0.1, fadeOut: 0.4 },
        `${label} COMPLETE — FALL BACK!`
      );
    },

    onBossSpawn(ev) {
      runtime.cachedHudCycle = null;
      if (!runtime.hudEnabled || !runtime.showDhud || !ev) return;
      const name = ev.name || "Boss";
      const maxHp = Math.round(Number(ev.maxHp) || 0);
      reze.hud.dhud(
        0,
        { r: 255, g: 50, b: 90, x: -1.0, y: 0.20, holdTime: 3.5, fadeIn: 0.1, fadeOut: 0.5 },
        `BOSS APPEARED: ${name} (${maxHp} HP)`
      );
    },

    onBossKilled(ev) {
      runtime.cachedHudCycle = null;
      if (!runtime.hudEnabled || !runtime.showDhud || !ev) return;
      const name = ev.name || "Boss";
      const killerId = ev.killerId || 0;
      const killer = killerId > 0 ? reze.players.byId(killerId) : null;
      const msg =
        killer && killer.connected
          ? `BOSS DEFEATED: ${name} (slain by ${killer.name})`
          : `BOSS DEFEATED: ${name}!`;
      reze.hud.dhud(
        0,
        { r: 90, g: 255, b: 130, x: -1.0, y: 0.20, holdTime: 3.5, fadeIn: 0.1, fadeOut: 0.5 },
        msg
      );
    },

    onEscapeTriggered(ev) {
      if (!runtime.hudEnabled || !runtime.showDhud) return;
      const actId = ev ? ev.activatorId || 0 : 0;
      const act = actId > 0 ? reze.players.byId(actId) : null;
      const msg =
        act && act.connected ? `ESCAPE TRIGGERED BY ${act.name}!` : "HUMANS HAVE ESCAPED!";
      reze.hud.dhud(
        0,
        { r: 60, g: 200, b: 255, x: -1.0, y: 0.24, holdTime: 3.5, fadeIn: 0.1, fadeOut: 0.5 },
        msg
      );
    },

    onRoundEnd(ev) {
      runtime.defendTotal = 0.0;
      runtime.cachedHudCycle = null;
      if (!runtime.hudEnabled || !runtime.showDhud) return;

      const reason = ev ? ev.reason : core.WinReason.DRAW;
      switch (reason) {
        case core.WinReason.HUMANS_ESCAPED:
          reze.hud.dhud(
            0,
            { r: 60, g: 210, b: 255, x: -1.0, y: 0.26, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6 },
            "HUMANS ESCAPED!"
          );
          break;
        case core.WinReason.HUMANS_SURVIVED:
          reze.hud.dhud(
            0,
            { r: 80, g: 230, b: 160, x: -1.0, y: 0.26, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6 },
            "HUMANS SURVIVED THE HORDE!"
          );
          break;
        case core.WinReason.HUMANS_ELIMINATED_ZM:
          reze.hud.dhud(
            0,
            { r: 80, g: 220, b: 255, x: -1.0, y: 0.26, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6 },
            "ALL ZOMBIES ELIMINATED!"
          );
          break;
        case core.WinReason.ZOMBIES_INFECTED_ALL:
          reze.hud.dhud(
            0,
            { r: 255, g: 50, b: 50, x: -1.0, y: 0.26, holdTime: 4.5, fadeIn: 0.1, fadeOut: 0.6 },
            "ZOMBIES TOOK OVER THE WORLD!"
          );
          break;
        default:
          reze.hud.dhud(
            0,
            { r: 200, g: 200, b: 200, x: -1.0, y: 0.26, holdTime: 3.5, fadeIn: 0.1, fadeOut: 0.5 },
            "ROUND DRAW"
          );
          break;
      }
    },
  };
}
