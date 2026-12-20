import * as reze from "reze";
import * as cfg from "../config.js";
import * as i18n from "../i18n.js";
import {
  State,
  Team,
  Role,
  WinReason,
  ITEM_TYPE_BUYING,
  MENU_CHOOSE_CT,
  VGUI_MENU_TEAM,
  VGUI_MENU_CLASS_T,
  VGUI_MENU_CLASS_CT,
  VGUI_MENU_BUY_MIN,
  VGUI_MENU_BUY_MAX,
  ROUND_GAME_COMMENCE,
  ROUND_GAME_RESTART,
  CS_BUY_COMMANDS,
  live,
  emit,
  refreshCoreConfig,
  applyTeamPolicyCvars,
  precacheCoreSounds,
  cacheMapSpawns,
  deleteLiveSnapshotKey,
  saveLiveSnapshot,
  restoreLiveSnapshot,
  resetPlayerSlot,
  setGameState,
  recalcCounts,
  recomputePendingCounters,
  clearAllFirstZmFreezes,
  applyCountdownHoldPlayer,
  applyCountdownHoldAll,
  releaseCountdownHoldAll,
  applyHumanDefaults,
  applyZombieEquipment,
  unfreezePlayer,
  setPendingAutoJoin,
  setFirstZmFreeze,
  setRespawnAt,
} from "./state.js";
import {
  getCurrentMode,
  isCountdownHold,
  isFirstZombieFrozen,
  isRoundExpireEvent,
  playWinAudio,
  respawn,
  endRound,
  updateStateMachine1Hz,
} from "./gameplay.js";

let coreUnsubs = [];

function trackSub(unsub) {
  if (typeof unsub === "function") coreUnsubs.push(unsub);
}

export function initCore() {
  if (live.initialized) return;
  live.initialized = true;
  coreUnsubs = [];

  cfg.loadConfig();
  refreshCoreConfig();
  precacheCoreSounds();
  applyTeamPolicyCvars();
  cacheMapSpawns();

  trackSub(cfg.onReload(() => {
    refreshCoreConfig();
    applyTeamPolicyCvars();
  }));

  trackSub(reze.on("map_start", () => {
    // New map invalidates any persisted live snapshot
    deleteLiveSnapshotKey();
    cfg.reloadConfig();
    refreshCoreConfig();
    precacheCoreSounds();
    applyTeamPolicyCvars();
    cacheMapSpawns();
    live.warmupDone = false;
    live.roundNumber = 0;
    live.roundEnded = false;
    live.countdownHold = false;
    live.stateEndTime = 0;
    live.roundStartTime = 0;
    live.currentModeId = -1;
    live.nextModeId = -1;
    live.lastCountdownSec = -1;
    live.lastWarmupSec = -1;
    live.roundStartPreRan = false;
    // Full slot reset so stale firstZmFreezeUntil/pendingAutoJoin/respawnAt
    // from the previous map never leak across map changes.
    for (let id = 1; id <= 32; id++) {
      resetPlayerSlot(id);
    }
    recomputePendingCounters();
    recalcCounts();
    setGameState(State.WAITING);
  }));

  trackSub(reze.on("player_putinserver", (p) => {
    resetPlayerSlot(p.id);
    recalcCounts();
  }));

  trackSub(reze.on("player_disconnect", (ev) => {
    const id = ev.playerId;
    const wasHuman = live.playerTeam[id] === Team.HUMAN;
    const wasZombie = live.playerTeam[id] === Team.ZOMBIE;
    resetPlayerSlot(id);
    recalcCounts();

    if (live.gameState === State.ACTIVE && !live.roundEnded) {
      if (wasHuman && live.countsCache.aliveHumans === 0 && live.countsCache.active > 0) {
        endRound(WinReason.ZOMBIES_INFECTED_ALL);
      } else if (wasZombie && live.countsCache.aliveZombies === 0 && live.countsCache.aliveHumans > 0) {
        endRound(WinReason.HUMANS_ELIMINATED_ZM);
      } else if (
        live.countsCache.active === 0 ||
        (live.countsCache.active < live.settings.minPlayers &&
          !(live.countsCache.aliveHumans > 0 && live.countsCache.aliveZombies > 0))
      ) {
        // No playable teams remain (or far too few to continue): drop cleanly
        // back to WAITING instead of soft-locking in ACTIVE with 0 players.
        live.stateEndTime = 0;
        live.roundEnded = false;
        setGameState(State.WAITING);
      }
    } else if (live.countsCache.active < live.settings.minPlayers && live.gameState !== State.WAITING) {
      live.stateEndTime = 0;
      setGameState(State.WAITING);
    }
  }));

  // Runs on round_start_pre, i.e. BEFORE the engine's RestartRound callNext()
  // respawns players, so per-round tables are already clean when
  // player_spawn / player_spawn_post fire.
  function beginNewRoundPre(completeReset) {
    live.roundNumber = (completeReset || live.roundNumber <= 0) ? 1 : live.roundNumber + 1;
    live.roundEnded = false;
    live.endingByCore = false;
    live.countdownHold = false;
    live.spawnCursor = 0;
    clearAllFirstZmFreezes();
    releaseCountdownHoldAll();
    live.currentModeId = -1;
    live.lastCountdownSec = -1;
    live.lastWarmupSec = -1;
    live.roundStartTime = reze.server.gameTime;
    applyTeamPolicyCvars();
    // Non-ACTIVE state so player_spawn during callNext() never sees ACTIVE.
    setGameState(State.WAITING);

    for (let id = 1; id <= 32; id++) {
      setRespawnAt(id, 0);
      live.pendingRespawnTeam[id] = Team.NONE;
      live.infectTime[id] = 0;
      live.roundSpawnOrigin[id] = null;
      live.roundSpawnAngles[id] = null;
    }

    for (const p of reze.players.all()) {
      const t = p.team;
      if (t === reze.CsTeam.CT || t === reze.CsTeam.Terrorist) {
        live.playerTeam[p.id] = Team.HUMAN;
        live.playerRole[p.id] = Role.HUMAN;
        if (t !== reze.CsTeam.CT) {
          p.setTeam(reze.CsTeam.CT, true, false);
        }
      } else {
        live.playerTeam[p.id] = Team.NONE;
        live.playerRole[p.id] = Role.NONE;
      }
    }

    emit("round_start_pre", { roundNumber: live.roundNumber, completeReset });
  }

  trackSub(reze.on("round_start_pre", (ev) => {
    live.roundStartPreRan = true;
    beginNewRoundPre(Boolean(ev && ev.completeReset));
  }));

  trackSub(reze.on("round_start", (ev) => {
    const completeReset = Boolean(ev && ev.completeReset);
    if (!live.roundStartPreRan) {
      // Native pre-event missed (e.g. hook bypassed); keep tables consistent.
      beginNewRoundPre(completeReset);
    }
    live.roundStartPreRan = false;

    // The engine may have moved players to CT/T during callNext() (between
    // round_start_pre and round_start); sync the team store with reality.
    // live.respawnAt/live.pendingRespawnTeam/live.infectTime/roundSpawn* were already reset
    // in beginNewRoundPre BEFORE those spawns fired — do not clear them here.
    for (const p of reze.players.all()) {
      const t = p.team;
      if (t === reze.CsTeam.CT || t === reze.CsTeam.Terrorist) {
        live.playerTeam[p.id] = Team.HUMAN;
        live.playerRole[p.id] = Role.HUMAN;
        if (t !== reze.CsTeam.CT) {
          p.setTeam(reze.CsTeam.CT, true, false);
        }
      } else {
        live.playerTeam[p.id] = Team.NONE;
        live.playerRole[p.id] = Role.NONE;
      }
    }

    recalcCounts();

    if (live.countsCache.active < live.settings.minPlayers) {
      live.stateEndTime = 0;
      setGameState(State.WAITING);
    } else if (!live.warmupDone && live.settings.warmupSeconds > 0) {
      live.stateEndTime = live.roundStartTime + live.settings.warmupSeconds;
      live.lastWarmupSec = -1;
      setGameState(State.WARMUP);
      i18n.broadcastChat("core.warmup_active", { seconds: Math.ceil(live.settings.warmupSeconds) });
    } else {
      live.warmupDone = true;
      live.stateEndTime = live.roundStartTime + live.settings.countdownSeconds;
      setGameState(State.COUNTDOWN);

      // Hold movement for the start of countdown until freeze_until_seconds remain
      // (default 10: hold 15s->10s, release at 10s; 0 = hold for full countdown).
      live.countdownHold = live.settings.freezeUntilSeconds < live.settings.countdownSeconds;
      if (live.countdownHold) {
        applyCountdownHoldAll();
      }
    }

    emit("round_start", { roundNumber: live.roundNumber, completeReset: ev.completeReset });
  }));

  trackSub(reze.on("check_win_conditions", (ev) => {
    if (live.endingByCore) {
      return;
    }
    if (!reze.server.gameStarted && live.gameState === State.WAITING) {
      return;
    }
    ev.cancel();
  }));

  trackSub(reze.on("round_end", (ev) => {
    if (live.endingByCore) return;

    if (ev.scenarioEvent === ROUND_GAME_COMMENCE || ev.scenarioEvent === ROUND_GAME_RESTART) {
      if (ev.scenarioEvent === ROUND_GAME_RESTART) {
        live.warmupDone = false;
      }
      if (live.roundNumber > 0 && !live.roundEnded) {
        live.roundEnded = true;
        setGameState(State.ROUND_END);
        emit("round_end", { reason: WinReason.DRAW, modeId: live.currentModeId, mode: getCurrentMode() });
      }
      return;
    }

    if (isRoundExpireEvent(ev.scenarioEvent)) {
      if (live.gameState === State.ACTIVE && !live.roundEnded) {
        // AMXX RG_RoundEnd_Pre (reze_core.sma:525-535): engine-terminated round uses core.round_end_delay
        ev.delay = live.settings.roundEndDelay;
        const reason = live.countsCache.aliveHumans > 0 ? WinReason.HUMANS_SURVIVED : WinReason.ZOMBIES_INFECTED_ALL;
        live.roundEnded = true;
        setGameState(State.ROUND_END);
        playWinAudio(reason);
        emit("round_end", { reason, modeId: live.currentModeId, mode: getCurrentMode() });
        return;
      }
      if (live.gameState === State.WAITING || live.gameState === State.WARMUP || live.gameState === State.COUNTDOWN) {
        ev.cancel();
        return;
      }
    }

    if (!live.roundEnded && live.gameState === State.ACTIVE) {
      let reason = WinReason.DRAW;
      if (ev.status === reze.WinStatus.CTs) reason = WinReason.HUMANS_ESCAPED;
      else if (ev.status === reze.WinStatus.Terrorists) reason = WinReason.ZOMBIES_INFECTED_ALL;

      live.roundEnded = true;
      setGameState(State.ROUND_END);
      emit("round_end", { reason, modeId: live.currentModeId, mode: getCurrentMode() });
    }
  }));

  trackSub(reze.on("player_can_respawn", (ev) => {
    const id = ev.player.id;
    if (live.gameState === State.WAITING || live.gameState === State.WARMUP || live.gameState === State.COUNTDOWN) {
      ev.canRespawn = true;
      ev.cancel();
      return;
    }
    if (live.gameState === State.ACTIVE) {
      if (live.pendingRespawnTeam[id] !== Team.NONE) {
        ev.canRespawn = true;
        ev.cancel();
      }
    }
  }));

  trackSub(reze.on("player_spawn", (p) => {
    if (!p.alive) return;
    const csTeam = p.team;
    if (csTeam !== reze.CsTeam.CT && csTeam !== reze.CsTeam.Terrorist) {
      return; // Skip pre-team-select connect spawn (YaPB-safe)
    }

    const id = p.id;
    setRespawnAt(id, 0);

    let targetTeam = Team.HUMAN;
    if (live.pendingRespawnTeam[id] !== Team.NONE) {
      targetTeam = live.pendingRespawnTeam[id];
      live.pendingRespawnTeam[id] = Team.NONE;
    } else if (live.gameState === State.ACTIVE && live.playerTeam[id] === Team.ZOMBIE) {
      targetTeam = Team.ZOMBIE;
    }

    live.playerTeam[id] = targetTeam;
    if (targetTeam === Team.ZOMBIE) {
      if (live.playerRole[id] !== Role.FIRST_ZOMBIE && live.playerRole[id] !== Role.BOSS) {
        live.playerRole[id] = Role.ZOMBIE;
      }
      if (csTeam !== reze.CsTeam.Terrorist) {
        p.setTeam(reze.CsTeam.Terrorist, true, false);
      }
      applyZombieEquipment(p, live.playerRole[id] === Role.FIRST_ZOMBIE);
    } else {
      if (live.playerRole[id] !== Role.HERO) {
        live.playerRole[id] = Role.HUMAN;
      }
      if (csTeam !== reze.CsTeam.CT) {
        p.setTeam(reze.CsTeam.CT, true, false);
      }
      applyHumanDefaults(p);

      // Capture personal round spawn origin & angles for First-Zombie teleport_spawn
      if (!live.roundSpawnOrigin[id] || live.gameState !== State.ACTIVE) {
        live.roundSpawnOrigin[id] = { ...p.origin };
        live.roundSpawnAngles[id] = { ...p.viewAngles };
      }
    }

    if (live.frozenByCore[id]) {
      unfreezePlayer(p);
    }

    recalcCounts();
    emit("player_spawn_post", { id, player: p, team: live.playerTeam[id], role: live.playerRole[id] });

    if (isCountdownHold()) {
      applyCountdownHoldPlayer(p, true);
    }
  }));

  trackSub(reze.on("player_killed", (ev) => {
    const victim = ev.victim.id;
    if (live.firstZmFreezeUntil[victim] > 0) {
      setFirstZmFreeze(victim, 0);
      unfreezePlayer(ev.victim);
    }

    recalcCounts();
    emit("player_killed_post", {
      victim,
      attacker: ev.attacker ? ev.attacker.id : 0,
      inflictor: ev.inflictor,
      headshot: ev.headshot,
    });

    const now = reze.server.gameTime;
    if (
      live.gameState === State.WAITING ||
      live.gameState === State.WARMUP ||
      live.gameState === State.COUNTDOWN
    ) {
      live.pendingRespawnTeam[victim] = Team.HUMAN;
      setRespawnAt(victim, now + 2.0);
      return;
    }

    if (live.gameState === State.ACTIVE && !live.roundEnded) {
      if (live.playerTeam[victim] === Team.ZOMBIE) {
        if (live.countsCache.aliveZombies === 0) {
          endRound(WinReason.HUMANS_ELIMINATED_ZM);
        }
      } else if (live.playerTeam[victim] === Team.HUMAN) {
        if (live.countsCache.aliveHumans === 0) {
          endRound(WinReason.ZOMBIES_INFECTED_ALL);
        }
      }
    }
  }));

  // Countdown look/jump hold (maxSpeed = 1.0, allowing 360° look + jump in place, blocking walk & damage)
  trackSub(reze.on("player_reset_maxspeed", (ev) => {
    if (isCountdownHold()) {
      ev.maxSpeed = 1.0;
      ev.cancel();
    }
  }));

  trackSub(reze.on("player_take_damage", (ev) => {
    if (isCountdownHold()) {
      ev.damage = 0;
      ev.cancel();
      return;
    }
    if (ev.attacker && isFirstZombieFrozen(ev.attacker.id)) {
      ev.damage = 0;
      ev.cancel();
    }
  }));

  // Auto-join, team-switch lock, M Main Menu, and CS buyzone lockdown
  trackSub(reze.on("show_vgui_menu", (ev) => {
    if (live.settings.disableCsBuyzone && ev.menuId >= VGUI_MENU_BUY_MIN && ev.menuId <= VGUI_MENU_BUY_MAX) {
      ev.cancel();
      return;
    }
    if (ev.player && ev.player.bot) return;
    const onTeam = ev.player.team === reze.CsTeam.CT || ev.player.team === reze.CsTeam.Terrorist;
    const isTeamOrClassMenu =
      ev.menuId === VGUI_MENU_TEAM || ev.menuId === VGUI_MENU_CLASS_T || ev.menuId === VGUI_MENU_CLASS_CT;
    // AMXX RG_ShowVGUIMenu_Pre (reze_core.sma:2260-2304): on-team blockTeamChange forces Menu_OFF
    if (onTeam && live.settings.blockTeamChange && isTeamOrClassMenu) {
      ev.menuId = 0; // Menu_OFF
      ev.cancel();
      return;
    }
    if (live.settings.autoJoinTeam && isTeamOrClassMenu) {
      ev.cancel();
      // AMXX sets g_bPendingAutoJoin (reze_core.sma:2295-2299); drained on next 10Hz tick
      if (!onTeam) setPendingAutoJoin(ev.player.id, 1);
    }
  }));

  trackSub(reze.on("choose_team", (ev) => {
    if (ev.player && ev.player.bot) return;
    const t = ev.player.team;
    const onTeam = t === reze.CsTeam.CT || t === reze.CsTeam.Terrorist;
    if (onTeam) {
      if (live.settings.blockTeamChange) ev.cancel();
      return;
    }
    // AMXX RG_HandleMenu_ChooseTeam_Pre (reze_core.sma:2325-2329): force CT slot when auto-joining
    if (live.settings.autoJoinTeam && ev.slot !== MENU_CHOOSE_CT) {
      ev.slot = MENU_CHOOSE_CT;
    }
    if (live.settings.autoJoinTeam) {
      setPendingAutoJoin(ev.player.id, 1);
    }
  }));

  trackSub(reze.on("has_restrict_item", (ev) => {
    if (live.settings.disableCsBuyzone && ev.restType === ITEM_TYPE_BUYING) {
      ev.restricted = true;
      ev.cancel();
    }
  }));

  trackSub(reze.on("client_command", (ev) => {
    const cmd = String(ev.command || "").toLowerCase();
    const p = ev.player;

    // Block CS buy commands for everyone (including bots so YaPB never buys Kevlar)
    if (live.settings.disableCsBuyzone && CS_BUY_COMMANDS.has(cmd)) {
      ev.cancel();
      return;
    }

    // Do not block bot joinclass/jointeam flow (YaPB uses joinclass after team select to spawn)
    if (p.bot) return;

    if (live.settings.blockTeamChange) {
      const onTeam = p.team === reze.CsTeam.CT || p.team === reze.CsTeam.Terrorist;
      if (cmd === "chooseteam" && onTeam) {
        ev.cancel();
        if (live.openMainMenuHandler) {
          live.openMainMenuHandler(p.id);
        } else {
          emit("open_main_menu", { id: p.id, player: p });
        }
        return;
      }
      if (cmd === "jointeam" && onTeam) {
        ev.cancel();
        return;
      }
      if (cmd === "joinclass" && onTeam && p.joined) {
        ev.cancel();
        return;
      }
    }

    // AMXX ClCmd_ChooseTeam (reze_core.sma:2343-2350): queue pending auto-join to CT
    if (live.settings.autoJoinTeam && cmd === "chooseteam" && p.team !== reze.CsTeam.CT && p.team !== reze.CsTeam.Terrorist) {
      setPendingAutoJoin(p.id, 1);
    }
  }));

  // Consolidated 10Hz & 1Hz ticks
  trackSub(reze.on("tick_10hz", (now) => {
    const perfTok = reze.perf.begin("core.tick_10hz");
    const maxSlots = Math.min(32, reze.server.maxPlayers || 32);
    // O(1) guard: skip the slot sweep when no pending work exists.
    if (live.pendingAutoJoinCount > 0 || live.firstZmFreezeCount > 0 || live.respawnCount > 0) {
      for (let id = 1; id <= maxSlots; id++) {
        if (
          live.pendingAutoJoinCount === 0 &&
          live.firstZmFreezeCount === 0 &&
          live.respawnCount === 0
        ) {
          break;
        }
        // AMXX Task_CoreTick pending auto-join (reze_core.sma:769-783): force-join CT
        if (live.pendingAutoJoin[id]) {
          setPendingAutoJoin(id, 0);
          const pj = reze.players.byId(id);
          if (
            pj &&
            pj.connected &&
            (!pj.joined || (pj.team !== reze.CsTeam.CT && pj.team !== reze.CsTeam.Terrorist))
          ) {
            const canSpawnNow =
              live.gameState === State.WAITING ||
              live.gameState === State.WARMUP ||
              live.gameState === State.COUNTDOWN;
            pj.forceJoinTeam(reze.CsTeam.CT, canSpawnNow);
            recalcCounts();
          }
        }

        if (live.firstZmFreezeUntil[id] > 0 && now >= live.firstZmFreezeUntil[id]) {
          setFirstZmFreeze(id, 0);
          const p = reze.players.byId(id);
          if (p) {
            unfreezePlayer(p);
            if (p.alive) p.chat(i18n.t(p.id, "core.first_zm_unfrozen"));
          }
          if (live.firstZmFreezeCount === 0) {
            emit("zombie_release", {});
          }
        }

        if (live.respawnAt[id] > 0 && now >= live.respawnAt[id]) {
          setRespawnAt(id, 0);
          const p = reze.players.byId(id);
          if (p && p.connected && !p.alive) {
            const t = p.team;
            if (t === reze.CsTeam.CT || t === reze.CsTeam.Terrorist) {
              const target = live.pendingRespawnTeam[id] !== Team.NONE ? live.pendingRespawnTeam[id] : Team.HUMAN;
              respawn(id, target === Team.ZOMBIE);
            }
          }
        }
      }
    }

    emit("tick_10hz", { gameTime: now });

    if (isCountdownHold()) {
      // Slot-indexed loop instead of a players.alive() array allocation.
      for (let id = 1; id <= maxSlots; id++) {
        const p = reze.players.byId(id);
        if (p && p.connected && p.alive) applyCountdownHoldPlayer(p, false);
      }
    }
    reze.perf.end(perfTok);
  }));

  trackSub(reze.on("tick_1hz", (now) => {
    const perfTok = reze.perf.begin("core.tick_1hz");
    updateStateMachine1Hz(now);
    emit("tick_1hz", { gameTime: now });
    reze.perf.end(perfTok);
  }));

  // AMXX `reze_perf [reset]` console command (reze_core.sma:1755-1792, ADMIN_RCON)
  reze.registerCommand("reze_perf", (args) => {
    if (args && String(args[0] || "").trim().toLowerCase() === "reset") {
      if (typeof reze.perf.reset === "function") reze.perf.reset();
      reze.server.print("[ReZE Perf] Micro-profiler samples reset.");
      return;
    }
    const snap = reze.perf.snapshot();
    // Sort by total time descending; fall back to avgMs*calls when the native
    // build does not expose totalMs yet (backwards compatible).
    const keys = Object.keys(snap).sort(
      (a, b) =>
        (snap[b].totalMs ?? snap[b].avgMs * snap[b].calls) -
        (snap[a].totalMs ?? snap[a].avgMs * snap[a].calls)
    );
    reze.server.print("================ ReZE Core Micro-Profiler ================");
    if (keys.length === 0) {
      reze.server.print("  (no samples yet)");
    }
    for (const key of keys) {
      const m = snap[key] || {};
      const calls = Number(m.calls || 0);
      const totalMs = Number(m.totalMs ?? (Number(m.avgMs || 0) * calls));
      const avgMs = Number(m.avgMs ?? (calls > 0 ? totalMs / calls : 0));
      const p95Ms = Number(m.p95Ms || 0);
      const p99Ms = Number(m.p99Ms || 0);
      const maxMs = Number(m.maxMs || 0);
      reze.server.print(
        `  ${key.padEnd(28)} calls=${String(calls).padEnd(6)} totalMs=${totalMs.toFixed(2)} avgMs=${avgMs.toFixed(3)} p95Ms=${p95Ms.toFixed(3)} p99Ms=${p99Ms.toFixed(3)} maxMs=${maxMs.toFixed(3)}`
      );
    }
    reze.server.print("  (usage: reze_perf [reset] — labels sampled via reze.perf)");
    reze.server.print("==========================================================");
  });

  reze.server.log(`[ReZE Core] Native JS Core initialized (config rev ${cfg.getRevision()}).`);
}

export function cleanupCore() {
  while (coreUnsubs.length > 0) {
    const fn = coreUnsubs.pop();
    if (typeof fn === "function") fn();
  }
  live.initialized = false;
}

export function snapshotCoreLifecycle() {
  saveLiveSnapshot();
}

export function restoreCoreLifecycle() {
  restoreLiveSnapshot();
}
