import * as reze from "reze";
import * as i18n from "../i18n.js";
import {
  State,
  Team,
  Role,
  InfectReason,
  HumanReason,
  WinReason,
  ROUND_CTS_WIN,
  ROUND_TERRORISTS_WIN,
  ROUND_END_DRAW,
  ROUND_TARGET_SAVED,
  ROUND_HOSTAGE_NOT_RESCUED,
  ROUND_TERRORISTS_NOT_ESCAPED,
  ROUND_VIP_NOT_ESCAPED,
  ROUND_GAME_COMMENCE,
  live,
  emit,
  makeCancellable,
  setGameState,
  recalcCounts,
  clearAllFirstZmFreezes,
  applyCountdownHoldAll,
  releaseCountdownHoldAll,
  applyHumanDefaults,
  applyZombieEquipment,
  applyFirstZombieSpawnMode,
  unfreezePlayer,
  setFirstZmFreeze,
  setRespawnAt,
} from "./state.js";

export function playWinAudio(reason) {
  if (reason === WinReason.HUMANS_ESCAPED || reason === WinReason.HUMANS_SURVIVED || reason === WinReason.HUMANS_ELIMINATED_ZM) {
    if (live.settings.soundEscapeWin) reze.sound.sendAudio(0, live.settings.soundEscapeWin, 100);
  } else if (reason === WinReason.ZOMBIES_INFECTED_ALL) {
    if (live.settings.soundZombieWin) reze.sound.sendAudio(0, live.settings.soundZombieWin, 100);
  }
}

export function isRoundExpireEvent(ev) {
  return (
    ev === ROUND_TARGET_SAVED ||
    ev === ROUND_HOSTAGE_NOT_RESCUED ||
    ev === ROUND_TERRORISTS_NOT_ESCAPED ||
    ev === ROUND_VIP_NOT_ESCAPED
  );
}

export function scheduleDeferredRoundStart() {
  live.endingByCore = true;
  setGameState(State.ROUND_END);
  reze.server.endRound(reze.WinStatus.Draw, ROUND_GAME_COMMENCE, 0.1, "", "");
  live.endingByCore = false;
}

export function selectRoundMode() {
  if (live.modes.length === 0) return -1;

  // Forced next mode always wins (if not vetoed)
  if (live.nextModeId >= 0 && live.nextModeId < live.modes.length) {
    const forced = live.nextModeId;
    live.nextModeId = -1;
    const pre = emit("mode_select_pre", makeCancellable({ modeId: forced, mode: live.modes[forced] }));
    if (!pre.cancelled) return forced;
  }

  // If special live.modes are disabled, prefer "classic"
  if (!live.settings.specialModesEnabled && live.modeByKey.has("classic")) {
    const classicId = live.modeByKey.get("classic");
    const pre = emit("mode_select_pre", makeCancellable({ modeId: classicId, mode: live.modes[classicId] }));
    if (!pre.cancelled) return classicId;
  }

  const active = live.countsCache.active;
  const pool = [];
  let weightSum = 0;

  for (let i = 0; i < live.modes.length; i++) {
    const m = live.modes[i];
    if (m.weight <= 0) continue;
    if (active < m.minPlayers) continue;
    if (!live.settings.specialModesEnabled && m.key !== "classic") continue;
    pool.push({ id: i, weight: m.weight });
    weightSum += m.weight;
  }

  while (pool.length > 0 && weightSum > 0) {
    let roll = Math.random() * weightSum;
    let pickIdx = 0;
    for (let i = 0; i < pool.length; i++) {
      roll -= pool[i].weight;
      if (roll <= 0) {
        pickIdx = i;
        break;
      }
    }
    const chosen = pool[pickIdx].id;
    const pre = emit("mode_select_pre", makeCancellable({ modeId: chosen, mode: live.modes[chosen] }));
    if (!pre.cancelled) return chosen;

    weightSum -= pool[pickIdx].weight;
    pool.splice(pickIdx, 1);
  }

  return -1;
}

export function selectClassicFirstZombies() {
  const fresh = [];
  const fallback = [];

  for (const p of reze.players.alive()) {
    if (live.playerTeam[p.id] !== Team.HUMAN) continue;
    if (live.lastFirstZmRound[p.id] > 0 && live.lastFirstZmRound[p.id] === live.roundNumber - 1) {
      fallback.push(p.id);
    } else {
      fresh.push(p.id);
    }
  }

  const totalAlive = fresh.length + fallback.length;
  if (totalAlive <= 1) return;

  let target = Math.round(totalAlive * live.settings.firstZombieRatio);
  target = Math.max(live.settings.firstZombieMin, Math.min(target, Math.min(live.settings.firstZombieMax, totalAlive - 1)));

  let infected = 0;
  const appeared = [];
  const pickFrom = (arr) => {
    while (infected < target && arr.length > 0) {
      const idx = Math.floor(Math.random() * arr.length);
      const id = arr.splice(idx, 1)[0];
      if (infect(id, 0, InfectReason.FIRST_ZOMBIE, true, false)) {
        infected += 1;
        appeared.push(id);
      }
    }
  };

  pickFrom(fresh);
  pickFrom(fallback);
  if (appeared.length > 0) {
    emit("zombie_appear", { zombies: appeared });
  }
}

const isNoInfectTest = () => reze.state?.get?.("bots.test_no_infect") === true;

export function beginActiveRound() {
  live.stateEndTime = 0;
  live.lastCountdownSec = 0;
  setGameState(State.ACTIVE);

  const noInfect = isNoInfectTest();
  const chosen = noInfect ? -1 : selectRoundMode();
  live.currentModeId = chosen;

  if (chosen !== -1) {
    const mode = live.modes[chosen];
    emit("mode_start", { modeId: chosen, mode });
    if (typeof mode.onStart === "function") {
      try {
        mode.onStart();
      } catch (err) {
        reze.server.error(`[ReZE Core] Mode '${mode.key}' onStart error: ${err}`);
      }
    }
  }

  recalcCounts();
  if (noInfect) return;
  if (live.countsCache.aliveZombies === 0 && live.countsCache.aliveHumans >= live.settings.minPlayers && !live.roundEnded) {
    selectClassicFirstZombies();
  }

  // Never linger in ACTIVE with zero zombies (e.g. every infection was
  // cancelled): drop back to WAITING when too few humans remain, otherwise
  // end the round cleanly as a draw.
  if (!live.roundEnded && live.gameState === State.ACTIVE && live.countsCache.aliveZombies === 0) {
    if (live.countsCache.aliveHumans < 2) {
      live.stateEndTime = 0;
      live.roundEnded = false;
      setGameState(State.WAITING);
    } else {
      endRound(WinReason.DRAW);
    }
  }
}

export function updateStateMachine1Hz(now) {
  recalcCounts();

  switch (live.gameState) {
    case State.WAITING: {
      if (live.countsCache.active >= live.settings.minPlayers) {
        if (!live.warmupDone && live.settings.warmupSeconds > 0) {
          live.stateEndTime = now + live.settings.warmupSeconds;
          live.lastWarmupSec = -1;
          setGameState(State.WARMUP);
          i18n.broadcastChat("core.warmup_active", { seconds: Math.ceil(live.settings.warmupSeconds) });
        } else {
          live.warmupDone = true;
          scheduleDeferredRoundStart();
        }
      }
      break;
    }

    case State.WARMUP: {
      if (live.countsCache.active < live.settings.minPlayers) {
        live.stateEndTime = 0;
        setGameState(State.WAITING);
      } else if (now >= live.stateEndTime) {
        live.warmupDone = true;
        live.stateEndTime = 0;
        i18n.broadcastChat("core.warmup_complete");
        scheduleDeferredRoundStart();
      } else {
        const left = Math.ceil(live.stateEndTime - now);
        if (left > 0 && left !== live.lastWarmupSec) {
          live.lastWarmupSec = left;
          if (left <= 5) {
            i18n.broadcastChat("core.round_starting", { seconds: left });
          }
        }
      }
      break;
    }

    case State.COUNTDOWN: {
      if (live.countsCache.active < live.settings.minPlayers) {
        live.stateEndTime = 0;
        setGameState(State.WAITING);
        return;
      }

      const secsLeft = Math.ceil(live.stateEndTime - now);
      if (live.countdownHold) {
        // freezeUntilSeconds defaults to 10: hold movement from 15s down to 10s,
        // and release (resetMaxSpeed) when secsLeft <= freezeUntilSeconds (10s left).
        if (isNoInfectTest() || secsLeft <= live.settings.freezeUntilSeconds) {
          live.countdownHold = false;
          releaseCountdownHoldAll();
          i18n.broadcastChat("core.countdown_go", { seconds: Math.max(0, secsLeft) });
        } else {
          applyCountdownHoldAll();
        }
      }

      if (secsLeft > 0) {
        if (secsLeft !== live.lastCountdownSec) {
          live.lastCountdownSec = secsLeft;
          if (live.settings.countdownSounds && secsLeft <= 10 && live.settings.soundCountdown) {
            reze.sound.sendAudio(0, live.settings.soundCountdown, 100);
          }
          emit("countdown_tick", { secondsLeft: secsLeft });
        }
      } else {
        beginActiveRound();
      }
      break;
    }

    case State.ACTIVE: {
      // Soft-lock guard: with no players left (or fewer than minPlayers while
      // the round is live) the round cannot continue — reset cleanly to WAITING.
      if (live.roundEnded) break;
      if (
        live.countsCache.active === 0 ||
        live.countsCache.active < live.settings.minPlayers
      ) {
        live.stateEndTime = 0;
        live.roundEnded = false;
        setGameState(State.WAITING);
      }
      break;
    }

    default:
      break;
  }
}

// ============================================================================
// Public Core API
// ============================================================================

export function getState() {
  return live.gameState;
}

export function getStateTimeLeft() {
  if (live.stateEndTime <= 0) return 0;
  return Math.max(0, live.stateEndTime - reze.server.gameTime);
}

export function getRoundNumber() {
  return live.roundNumber;
}

export function getRoundElapsed() {
  if (live.roundStartTime <= 0) return 0;
  return Math.max(0, reze.server.gameTime - live.roundStartTime);
}

export function getTeam(id) {
  if (id < 1 || id > 32) return Team.NONE;
  return live.playerTeam[id];
}

export function getRole(id) {
  if (id < 1 || id > 32) return Role.NONE;
  return live.playerRole[id];
}

export function setRole(id, role) {
  if (id < 1 || id > 32) return false;
  live.playerRole[id] = role;
  // AMXX Native_SetPlayerRole (reze_core.sma:1990-2022): sync logical team from role + recalc counts
  if (role === Role.HUMAN || role === Role.HERO) {
    live.playerTeam[id] = Team.HUMAN;
  } else if (role === Role.ZOMBIE || role === Role.FIRST_ZOMBIE || role === Role.BOSS) {
    live.playerTeam[id] = Team.ZOMBIE;
  }
  recalcCounts();
  return true;
}

export function isZombie(id) {
  return id >= 1 && id <= 32 && live.playerTeam[id] === Team.ZOMBIE;
}

export function isHuman(id) {
  return id >= 1 && id <= 32 && live.playerTeam[id] === Team.HUMAN;
}

export function isFirstZombie(id) {
  return id >= 1 && id <= 32 && live.playerRole[id] === Role.FIRST_ZOMBIE;
}

export function isBoss(id) {
  return id >= 1 && id <= 32 && live.playerRole[id] === Role.BOSS;
}

export function isHero(id) {
  return id >= 1 && id <= 32 && live.playerRole[id] === Role.HERO;
}

export function isCountdownHold() {
  return live.gameState === State.COUNTDOWN && live.countdownHold;
}

export function isFirstZombieFrozen(id) {
  return id >= 1 && id <= 32 && live.firstZmFreezeUntil[id] > reze.server.gameTime;
}

export function isPendingRespawn(id) {
  return id >= 1 && id <= 32 && live.respawnAt[id] > 0;
}

export function getCounts() {
  return { ...live.countsCache };
}

export function setOpenMainMenuHandler(fn) {
  live.openMainMenuHandler = typeof fn === "function" ? fn : null;
}

export function infect(id, attacker = 0, reason = InfectReason.API, firstZm = false, silent = false) {
  const p = reze.players.byId(id);
  if (!p || !p.alive) return false;
  if (live.playerTeam[id] === Team.ZOMBIE) return false;

  // Block infection from a First Zombie locked in in_place_freeze
  if (attacker >= 1 && attacker <= 32 && isFirstZombieFrozen(attacker)) {
    return false;
  }

  const effectiveReason = firstZm ? InfectReason.FIRST_ZOMBIE : reason;
  const pre = emit("infect_pre", makeCancellable({
    victim: id,
    attacker,
    reason: effectiveReason,
    firstZm: Boolean(firstZm || effectiveReason === InfectReason.FIRST_ZOMBIE),
    silent,
  }));
  if (pre.cancelled) return false;

  const isFirst = Boolean(firstZm || effectiveReason === InfectReason.FIRST_ZOMBIE);
  live.playerTeam[id] = Team.ZOMBIE;
  live.playerRole[id] = isFirst ? Role.FIRST_ZOMBIE : Role.ZOMBIE;
  live.infectTime[id] = reze.server.gameTime;

  if (isFirst) {
    live.lastFirstZmRound[id] = live.roundNumber;
  }

  if (p.team !== reze.CsTeam.Terrorist) {
    p.setTeam(reze.CsTeam.Terrorist, true, false);
  }

  applyZombieEquipment(p, isFirst);

  if (isFirst) {
    applyFirstZombieSpawnMode(p, silent);
  }

  if (attacker >= 1 && attacker <= 32 && attacker !== id) {
    const att = reze.players.byId(attacker);
    if (att && att.connected) {
      att.frags = att.frags + 1;
      if (!silent) {
        reze.hud.deathMessage(attacker, id, false, "infection");
      }
    }
  }

  if (!silent && live.settings.soundInfect) {
    reze.sound.emit(id, 0, 2, live.settings.soundInfect, 1.0, 0.8, 0, 100);
  }

  recalcCounts();
  emit("infect_post", { victim: id, attacker, reason: effectiveReason, firstZm: isFirst, silent });

  if (live.gameState === State.ACTIVE && !live.roundEnded && live.countsCache.aliveHumans === 0) {
    endRound(WinReason.ZOMBIES_INFECTED_ALL);
  }

  return true;
}

export function humanize(id, reason = HumanReason.API, silent = false) {
  const p = reze.players.byId(id);
  if (!p || !p.alive) return false;
  if (live.playerTeam[id] === Team.HUMAN) return false;

  const pre = emit("humanize_pre", makeCancellable({ id, reason, silent }));
  if (pre.cancelled) return false;

  if (live.firstZmFreezeUntil[id] > 0 || live.frozenByCore[id]) {
    setFirstZmFreeze(id, 0);
    unfreezePlayer(p);
  }

  live.playerTeam[id] = Team.HUMAN;
  live.playerRole[id] = Role.HUMAN;
  live.infectTime[id] = 0; // AMXX HumanizePlayerInternal (reze_core.sma:1204)

  if (p.team !== reze.CsTeam.CT) {
    p.setTeam(reze.CsTeam.CT, true, false);
  }

  applyHumanDefaults(p);

  if (!silent && live.settings.soundHumanize) {
    reze.sound.emit(id, 0, 2, live.settings.soundHumanize, 1.0, 0.8, 0, 100);
  }

  recalcCounts();
  emit("humanize_post", { id, reason, silent });

  // All zombies eliminated -> humans win
  if (live.gameState === State.ACTIVE && !live.roundEnded && live.countsCache.aliveZombies === 0) {
    endRound(WinReason.HUMANS_ELIMINATED_ZM);
  }
  return true;
}

export function respawn(id, asZombie = true) {
  const p = reze.players.byId(id);
  if (!p || !p.connected) return false;
  const target = asZombie ? Team.ZOMBIE : Team.HUMAN;
  live.pendingRespawnTeam[id] = target;
  // AMXX RespawnPlayerInternal (reze_core.sma:1238-1268): set team+role immediately, before rg_round_respawn
  live.playerTeam[id] = target;
  if (target === Team.ZOMBIE) {
    if (live.playerRole[id] !== Role.FIRST_ZOMBIE && live.playerRole[id] !== Role.BOSS) {
      live.playerRole[id] = Role.ZOMBIE;
    }
  } else if (live.playerRole[id] !== Role.HERO) {
    live.playerRole[id] = Role.HUMAN;
  }
  recalcCounts();
  const targetCs = target === Team.ZOMBIE ? reze.CsTeam.Terrorist : reze.CsTeam.CT;
  if (p.team !== targetCs) {
    p.setTeam(targetCs, true, false);
  }
  return p.respawn();
}

export function setSpectator(id, silentKill = true) {
  if (id < 1 || id > 32) return false;
  const p = reze.players.byId(id);
  if (!p || !p.connected) return false;

  // Clear logical team/role & pending respawn BEFORE p.kill() so player_killed
  // does not treat this player as still active.
  live.playerTeam[id] = Team.NONE;
  live.playerRole[id] = Role.NONE;
  live.pendingRespawnTeam[id] = Team.NONE;
  setRespawnAt(id, 0);
  setFirstZmFreeze(id, 0);
  if (live.frozenByCore[id]) {
    unfreezePlayer(p);
  }

  if (p.alive) {
    p.kill(silentKill);
  }
  p.setTeam(reze.CsTeam.Spectator, true, false);
  recalcCounts();

  if (live.gameState === State.ACTIVE && !live.roundEnded) {
    if (live.countsCache.aliveHumans === 0 && live.countsCache.active > 0) {
      endRound(WinReason.ZOMBIES_INFECTED_ALL);
    } else if (
      live.countsCache.aliveZombies === 0 &&
      live.countsCache.aliveHumans > 0
    ) {
      endRound(WinReason.HUMANS_ELIMINATED_ZM);
    } else if (
      live.countsCache.active === 0 ||
      (live.countsCache.active < live.settings.minPlayers &&
        !(live.countsCache.aliveHumans > 0 && live.countsCache.aliveZombies > 0))
    ) {
      // Identical ACTIVE soft-lock guard as player_disconnect: no playable
      // teams remain, so drop cleanly back to WAITING.
      live.stateEndTime = 0;
      live.roundEnded = false;
      setGameState(State.WAITING);
    }
  }
  return true;
}

export function registerMode(spec) {
  if (!spec || !spec.key) return -1;
  const key = String(spec.key).toLowerCase();
  const entry = {
    id: live.modeByKey.has(key) ? live.modeByKey.get(key) : live.modes.length,
    key,
    name: String(spec.name || key),
    minPlayers: Math.max(1, Number(spec.minPlayers ?? 2)),
    weight: Math.max(0, Number(spec.weight ?? 100)),
    allowShop: spec.allowShop !== false,
    onStart: typeof spec.onStart === "function" ? spec.onStart : null,
  };

  if (live.modeByKey.has(key)) {
    live.modes[entry.id] = entry;
  } else {
    live.modes.push(entry);
    live.modeByKey.set(key, entry.id);
  }
  return entry.id;
}

export function getModes() {
  return live.modes.slice();
}

// AMXX reze_core.inc mode query natives (reze_core.sma:1948-2110)
export function findMode(keyOrId) {
  if (typeof keyOrId === "number") {
    return keyOrId >= 0 && keyOrId < live.modes.length ? keyOrId : -1;
  }
  const key = String(keyOrId || "").toLowerCase();
  return live.modeByKey.has(key) ? live.modeByKey.get(key) : -1;
}

export function getModeCount() {
  return live.modes.length;
}

export function getModeKey(modeId) {
  return modeId >= 0 && modeId < live.modes.length ? live.modes[modeId].key : "";
}

export function getModeName(modeId) {
  return modeId >= 0 && modeId < live.modes.length ? live.modes[modeId].name : "";
}

export function isModeShopAllowed(modeId) {
  if (modeId < 0 || modeId >= live.modes.length) return true;
  return live.modes[modeId].allowShop !== false;
}

export function getCurrentMode() {
  return live.currentModeId >= 0 && live.currentModeId < live.modes.length ? live.modes[live.currentModeId] : null;
}

export function getNextMode() {
  return live.nextModeId >= 0 && live.nextModeId < live.modes.length ? live.modes[live.nextModeId] : null;
}

export function setNextMode(idOrKey) {
  if (idOrKey === null || idOrKey === undefined || idOrKey === -1 || idOrKey === "") {
    live.nextModeId = -1;
    return true;
  }
  if (typeof idOrKey === "number") {
    if (idOrKey >= 0 && idOrKey < live.modes.length) {
      live.nextModeId = idOrKey;
      return true;
    }
    return false;
  }
  const key = String(idOrKey).toLowerCase();
  if (live.modeByKey.has(key)) {
    live.nextModeId = live.modeByKey.get(key);
    return true;
  }
  return false;
}

export function endRound(winnerOrReason, reasonOverride = null, delayOverride = null) {
  if (live.roundEnded) return false;

  let reason = WinReason.DRAW;
  if (typeof reasonOverride === "number") {
    reason = reasonOverride;
  } else if (typeof winnerOrReason === "number") {
    reason = winnerOrReason;
  } else if (typeof winnerOrReason === "string") {
    const w = winnerOrReason.toLowerCase();
    if (w === "humans" || w === "ct" || w === "escape") reason = WinReason.HUMANS_ESCAPED;
    else if (w === "survive") reason = WinReason.HUMANS_SURVIVED;
    else if (w === "zombies" || w === "t") reason = WinReason.ZOMBIES_INFECTED_ALL;
    else reason = WinReason.DRAW;
  }

  let winStatus = reze.WinStatus.Draw;
  let scenEv = ROUND_END_DRAW;
  if (reason === WinReason.HUMANS_ESCAPED) {
    winStatus = reze.WinStatus.CTs;
    scenEv = ROUND_CTS_WIN;
  } else if (reason === WinReason.HUMANS_SURVIVED) {
    winStatus = reze.WinStatus.CTs;
    scenEv = ROUND_CTS_WIN;
  } else if (reason === WinReason.HUMANS_ELIMINATED_ZM) {
    winStatus = reze.WinStatus.CTs;
    scenEv = ROUND_CTS_WIN;
  } else if (reason === WinReason.ZOMBIES_INFECTED_ALL) {
    winStatus = reze.WinStatus.Terrorists;
    scenEv = ROUND_TERRORISTS_WIN;
  }
  // Distinct banner text per reason (AMXX EndRoundInternal reze_core.sma:1281-1324)
  const bannerText =
    reason === WinReason.HUMANS_ESCAPED ? "Humans Escaped!" :
    reason === WinReason.HUMANS_SURVIVED ? "Humans Survived!" :
    reason === WinReason.HUMANS_ELIMINATED_ZM ? "All Zombies Eliminated!" :
    reason === WinReason.ZOMBIES_INFECTED_ALL ? "Zombies Infected All Humans!" :
    "Round Draw";

  const delay = delayOverride !== null ? Number(delayOverride) : live.settings.roundEndDelay;

  live.roundEnded = true;
  live.endingByCore = true;
  live.stateEndTime = 0; // AMXX EndRoundInternal (reze_core.sma:1277)
  clearAllFirstZmFreezes(); // AMXX (reze_core.sma:1278)
  setGameState(State.ROUND_END);
  playWinAudio(reason);

  // AMXX fires reze_fw_round_end BEFORE rg_round_end (reze_core.sma:1327-1331)
  emit("round_end", { reason, modeId: live.currentModeId, mode: getCurrentMode() });
  reze.server.endRound(winStatus, scenEv, delay, bannerText, "");
  live.endingByCore = false;
  return true;
}
