import * as reze from "reze";
import * as core from "../../core/engine.js";
import {
  ZE_AUTH_BOT,
  ZE_AUTH_CLIENT,
  ZE_AUTH_PROXY,
  ZE_BREAK,
  ZE_GAME_INVALID,
  ZE_STOP,
  ZE_TEAM_HUMAN,
  ZE_TEAM_UNA,
  ZE_TEAM_ZOMBIE,
  ezState,
  resetPlayerSlot,
} from "./state.js";
import { resolveEzGamemodeIdForRezeMode } from "./gamemodes.js";

function pushXVars() {
  if (!reze.ezCompat.isAttached()) return;
  const st = core.getState();
  const isStarted = st === core.State.COUNTDOWN || st === core.State.ACTIVE ? 1 : 0;
  const isChosen = st === core.State.ACTIVE ? 1 : 0;
  let anyFrozen = 0;
  for (const p of reze.players.alive()) {
    if (core.isFirstZombieFrozen(p.id)) {
      anyFrozen = 1;
      break;
    }
  }
  reze.ezCompat.syncXVars({
    roundNum: core.getRoundNumber(),
    roundTime: Math.floor(core.getRoundElapsed()),
    gameStarted: isStarted,
    gameChosen: isChosen,
    respawnAsZombie: 0,
    freezeZombie: anyFrozen,
  });
}

function checkLastSurvivors() {
  if (!reze.ezCompat.isAttached()) return;
  if (core.getState() !== core.State.ACTIVE) return;

  let humanId = 0;
  let humanCount = 0;
  let zombieId = 0;
  let zombieCount = 0;

  for (const p of reze.players.alive()) {
    if (core.isHuman(p.id)) {
      humanId = p.id;
      humanCount += 1;
    } else if (core.isZombie(p.id)) {
      zombieId = p.id;
      zombieCount += 1;
    }
  }

  if (humanCount === 1 && humanId !== ezState.lastHumanAnnounced) {
    ezState.lastHumanAnnounced = humanId;
    reze.ezCompat.fireForward("ze_user_last_human", humanId);
  } else if (humanCount !== 1) {
    ezState.lastHumanAnnounced = 0;
  }

  if (zombieCount === 1 && zombieId !== ezState.lastZombieAnnounced) {
    ezState.lastZombieAnnounced = zombieId;
    reze.ezCompat.fireForward("ze_user_last_zombie", zombieId);
  } else if (zombieCount !== 1) {
    ezState.lastZombieAnnounced = 0;
  }
}

export function clearAmbienceTimer() {
  if (ezState.ambienceTimerId) {
    reze.clearTimer(ezState.ambienceTimerId);
    ezState.ambienceTimerId = 0;
  }
}

export function registerEzEventForwarders() {
  const unsubs = [];
  const track = (unsub) => {
    if (typeof unsub === "function") unsubs.push(unsub);
  };

  track(
    reze.on("player_putinserver", (p) => {
      if (!p) return;
      resetPlayerSlot(p.id);
      ezState.playerLastName[p.id] = p.name || "";
      ezState.playerJoinTime[p.id] = reze.server.gameTime;

      if (!reze.ezCompat.isAttached()) return;
      const authId = p.authId || "";
      const clientType = p.hltv ? ZE_AUTH_PROXY : p.bot ? ZE_AUTH_BOT : ZE_AUTH_CLIENT;
      const unauthorized =
        !authId || authId === "STEAM_ID_PENDING" || authId === "VALVE_ID_PENDING" ? 1 : 0;
      reze.ezCompat.fireForward("ze_user_authorized", p.id, authId, clientType, unauthorized, 0.0);
    })
  );

  track(
    reze.on("player_disconnect", (ev) => {
      const id = ev.playerId;
      if (reze.ezCompat.isAttached()) {
        reze.ezCompat.fireForward("ze_user_disconnected", id);
      }
      resetPlayerSlot(id);
      checkLastSurvivors();
    })
  );

  track(
    core.on("round_start_pre", () => {
      ezState.lastHumanAnnounced = 0;
      ezState.lastZombieAnnounced = 0;
      ezState.playerIsNemesis.fill(0);
      ezState.playerIsSurvivor.fill(0);
      clearAmbienceTimer();
      if (!reze.ezCompat.isAttached()) return;
      reze.ezCompat.setGamemodeState(ZE_GAME_INVALID, reze.ezCompat.getGamemodes().nextId);
      reze.ezCompat.fireForward("ze_game_started_pre");
      pushXVars();
    })
  );

  // Stop looping ambience playback when the map ends
  track(
    reze.on("map_end", () => {
      clearAmbienceTimer();
    })
  );

  track(
    core.on("round_start", () => {
      if (!reze.ezCompat.isAttached()) return;
      pushXVars();
      reze.ezCompat.fireForward("ze_game_started");
    })
  );

  track(
    core.on("state_changed", () => {
      pushXVars();
    })
  );

  track(
    core.on("round_end", (ev) => {
      if (!reze.ezCompat.isAttached()) return;
      pushXVars();
      let winTeam = ZE_TEAM_UNA;
      const r = ev ? ev.reason : core.WinReason.DRAW;
      if (
        r === core.WinReason.HUMANS_ESCAPED ||
        r === core.WinReason.HUMANS_SURVIVED ||
        r === core.WinReason.HUMANS_ELIMINATED_ZM
      ) {
        winTeam = ZE_TEAM_HUMAN;
      } else if (r === core.WinReason.ZOMBIES_INFECTED_ALL) {
        winTeam = ZE_TEAM_ZOMBIE;
      }
      reze.ezCompat.fireForward("ze_roundend", winTeam);
    })
  );

  track(
    core.on("player_spawn_post", (ev) => {
      if (!reze.ezCompat.isAttached() || !ev || !ev.id) return;
      reze.ezCompat.fireForward("ze_user_spawn_post", ev.id);
    })
  );

  track(
    core.on("player_killed_post", (ev) => {
      if (!reze.ezCompat.isAttached() || !ev) return;
      reze.ezCompat.fireForward(
        "ze_user_killed_post",
        ev.victim,
        ev.attacker || 0,
        ev.gibMode ?? (ev.headshot ? 1 : 0)
      );
      checkLastSurvivors();
    })
  );

  track(
    core.on("infect_pre", (ev) => {
      if (!reze.ezCompat.isAttached() || ezState.suppressInfectForward || !ev) return;
      const ret = Number(
        reze.ezCompat.fireForward("ze_user_infected_pre", ev.victim, ev.attacker || 0, 0.0)
      );
      if (ret === ZE_STOP || ret === ZE_BREAK) {
        ev.cancel();
      }
    })
  );

  track(
    core.on("infect_post", (ev) => {
      if (!reze.ezCompat.isAttached() || !ev) return;
      ezState.playerIsSurvivor[ev.victim] = 0;
      reze.ezCompat.fireForward("ze_user_infected", ev.victim, ev.attacker || 0);
      reze.ezCompat.fireForward("ze_user_infected_ex", ev.victim, ev.attacker || 0, 0);
      pushXVars();
      checkLastSurvivors();
    })
  );

  track(
    core.on("humanize_pre", (ev) => {
      if (!reze.ezCompat.isAttached() || ezState.suppressHumanizeForward || !ev) return;
      const ret = Number(reze.ezCompat.fireForward("ze_user_humanized_pre", ev.id));
      if (ret >= ZE_STOP) {
        ev.cancel();
      }
    })
  );

  track(
    core.on("humanize_post", (ev) => {
      if (!reze.ezCompat.isAttached() || !ev) return;
      ezState.playerIsNemesis[ev.id] = 0;
      reze.ezCompat.fireForward("ze_user_humanized", ev.id);
      pushXVars();
      checkLastSurvivors();
    })
  );

  track(
    core.on("zombie_appear", (ev) => {
      if (!reze.ezCompat.isAttached() || !ev || !Array.isArray(ev.zombies)) return;
      pushXVars();
      reze.ezCompat.fireForward("ze_zombie_appear", ev.zombies);
    })
  );

  track(
    core.on("zombie_release", () => {
      if (!reze.ezCompat.isAttached()) return;
      pushXVars();
      reze.ezCompat.fireForward("ze_zombie_release");
    })
  );

  track(
    core.on("frost_freeze_pre", (ev) => {
      if (!reze.ezCompat.isAttached() || !ev) return;
      if (Number(reze.ezCompat.fireForward("ze_frost_freeze_start", ev.id)) >= ZE_STOP) {
        ev.cancel();
      }
    })
  );

  track(
    core.on("frost_freeze_end_pre", (ev) => {
      if (!reze.ezCompat.isAttached() || !ev) return;
      if (Number(reze.ezCompat.fireForward("ze_frost_freeze_end", ev.id)) >= ZE_STOP) {
        ev.cancel();
      }
    })
  );

  track(
    core.on("fire_burn_pre", (ev) => {
      if (!reze.ezCompat.isAttached() || !ev) return;
      if (Number(reze.ezCompat.fireForward("ze_fire_burn_start", ev.id)) >= ZE_STOP) {
        ev.cancel();
      }
    })
  );

  track(
    core.on("fire_burn_end_pre", (ev) => {
      if (!reze.ezCompat.isAttached() || !ev) return;
      if (Number(reze.ezCompat.fireForward("ze_fire_burn_end", ev.id)) >= ZE_STOP) {
        ev.cancel();
      }
    })
  );

  track(
    core.on("grenade_exploded", (ev) => {
      if (!reze.ezCompat.isAttached() || !ev) return;
      reze.ezCompat.fireForward(
        "ze_grenade_exploded",
        ev.entId || 0,
        ev.nadeType || 0,
        ev.origin || { x: 0, y: 0, z: 0 }
      );
    })
  );

  track(
    core.on("knockback_pre", (ev) => {
      if (!reze.ezCompat.isAttached() || !ev || !ev.velocity) return;
      const orig = ev.velocity;
      const res = reze.ezCompat.fireForward("ze_take_knockback", ev.victimId, ev.attackerId, orig);
      if (res && typeof res === "object") {
        if (Number(res.result) >= ZE_STOP) {
          ev.cancel();
          return;
        }
        if (res.velocity) {
          const nv = res.velocity;
          if (
            Math.abs(nv.x - orig.x) > 0.01 ||
            Math.abs(nv.y - orig.y) > 0.01 ||
            Math.abs(nv.z - orig.z) > 0.01
          ) {
            ev.velocity = nv;
            ev.velocityOverridden = true;
          }
        }
      }
    })
  );

  track(
    core.on("mode_select_pre", (ev) => {
      if (!reze.ezCompat.isAttached() || !ev || !ev.mode) return;
      const ezId = resolveEzGamemodeIdForRezeMode(ev.mode);
      if (ezId < 0) return;
      if (Number(reze.ezCompat.fireForward("ze_gamemode_chosen_pre", ezId, 0, 0)) >= ZE_STOP) {
        ev.cancel();
      }
    })
  );

  track(
    core.on("mode_start", (ev) => {
      if (!reze.ezCompat.isAttached() || !ev || !ev.mode) return;
      const ezId = resolveEzGamemodeIdForRezeMode(ev.mode);
      if (ezId < 0) return;
      reze.ezCompat.setGamemodeState(ezId, ZE_GAME_INVALID);
      reze.ezCompat.fireForward("ze_gamemode_chosen", ezId, 0);
      pushXVars();
    })
  );

  // Periodic 1Hz name-change detector + XVar roundTime sync
  track(
    core.on("tick_1hz", () => {
      if (!reze.ezCompat.isAttached()) return;
      for (const p of reze.players.all()) {
        if (!p.connected) continue;
        const curName = p.name || "";
        const prevName = ezState.playerLastName[p.id] || "";
        if (prevName && curName && curName !== prevName) {
          ezState.playerLastName[p.id] = curName;
          reze.ezCompat.fireForward("ze_user_namechanged", p.id, curName, prevName);
        } else if (!prevName && curName) {
          ezState.playerLastName[p.id] = curName;
        }
      }
      pushXVars();
    })
  );

  return () => {
    for (const unsub of unsubs) unsub();
    unsubs.length = 0;
  };
}
