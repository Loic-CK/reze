import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import {
  cancelBotModelTimers,
  drainModelQueue,
  refreshPlayerModel,
  setModelPending,
} from "./models.js";
import {
  ensureFallbackClasses,
  loadClassesFromConfig,
  onCanHavePlayerItem,
} from "./registry.js";
import { state } from "./state.js";
import { assignAndApplyClassForRole, openClassMenu } from "./selection.js";
import { clearModifiers, expireTimedModifiers, recomputeStats } from "./stats.js";
import {
  MAX_SLOTS,
  WEAPON_KNIFE,
  ZOMBIE_ALLOWED_ITEMS,
  isValidPlayerId,
  makeDefaultEffectiveStats,
  stripQuotes,
} from "./shared.js";
import {
  applyMovementPolicy,
  refreshConfigSettings,
  syncDoubleJumpMask,
} from "./movement.js";

function resetPlayerState(id, resetPrefs = true) {
  if (id < 1 || id >= MAX_SLOTS) return;
  state.playerClassId[id] = -1;
  state.switchedThisRound[id] = 0;
  if (resetPrefs) {
    state.playerNextClass[id][core.Team.HUMAN] = -1;
    state.playerNextClass[id][core.Team.ZOMBIE] = -1;
  }
  setModelPending(id, false);
  state.modelQueue[id].reset = false;
  state.modelQueue[id].model = "";
  state.appliedModel[id] = "";
  state.playerModifiers[id].length = 0;
  state.effectiveStats[id] = makeDefaultEffectiveStats();
}

export function initClasses() {
  if (state.initialized) return;
  state.initialized = true;

  state.canPrecache = true;
  refreshConfigSettings();
  loadClassesFromConfig();
  ensureFallbackClasses();
  state.canPrecache = false;

  cfg.onReload(() => {
    refreshConfigSettings();
    loadClassesFromConfig();
    ensureFallbackClasses();
    const maxPlayers = Math.min(reze.server.maxPlayers, MAX_SLOTS - 1);
    for (let id = 1; id <= maxPlayers; id++) {
      const p = reze.players.byId(id);
      if (p && p.connected) {
        recomputeStats(id, true);
      }
    }
  });

  reze.on("map_start", () => {
    for (let id = 1; id < MAX_SLOTS; id++) {
      cancelBotModelTimers(id);
    }
    state.precachedModels.clear();
    state.canPrecache = true;
    refreshConfigSettings();
    loadClassesFromConfig();
    ensureFallbackClasses();
    state.canPrecache = false;
  });

  reze.on("player_putinserver", (p) => {
    if (!p) return;
    resetPlayerState(p.id, true);
    syncDoubleJumpMask();
  });

  reze.on("player_disconnect", (ev) => {
    cancelBotModelTimers(ev.playerId);
    resetPlayerState(ev.playerId, true);
    syncDoubleJumpMask();
  });

  core.on("round_start_pre", () => {
    const maxPlayers = Math.min(reze.server.maxPlayers, MAX_SLOTS - 1);
    for (let id = 1; id <= maxPlayers; id++) {
      cancelBotModelTimers(id);
      state.switchedThisRound[id] = 0;
      clearModifiers(id, null, false);
    }
  });

  core.on("round_start", () => {
    applyMovementPolicy();
    const maxPlayers = Math.min(reze.server.maxPlayers, MAX_SLOTS - 1);
    for (let id = 1; id <= maxPlayers; id++) {
      const p = reze.players.byId(id);
      if (
        p &&
        p.connected &&
        !state.modelQueue[id].pending &&
        !state.appliedModel[id]
      ) {
        refreshPlayerModel(id);
      }
    }
    syncDoubleJumpMask();
  });

  core.on("state_changed", () => {
    syncDoubleJumpMask();
  });

  core.on("countdown_tick", () => {
    syncDoubleJumpMask();
  });

  core.on("player_spawn_post", ({ id, team, role }) => {
    if (!isValidPlayerId(id)) return;
    assignAndApplyClassForRole(id, team, role ?? core.getRole(id));
    syncDoubleJumpMask();
  });

  core.on("infect_post", ({ victim }) => {
    if (!isValidPlayerId(victim)) return;
    clearModifiers(victim, null, false);
    assignAndApplyClassForRole(victim, core.Team.ZOMBIE, core.getRole(victim));
    syncDoubleJumpMask();
  });

  core.on("humanize_post", ({ id }) => {
    if (!isValidPlayerId(id)) return;
    clearModifiers(id, null, false);
    assignAndApplyClassForRole(id, core.Team.HUMAN, core.getRole(id));
    syncDoubleJumpMask();
  });

  core.on("player_killed_post", () => {
    syncDoubleJumpMask();
  });

  core.on("tick_10hz", ({ gameTime }) => {
    state.cvarCheckTick = (state.cvarCheckTick + 1) % 10;
    if (
      state.cvarCheckTick === 0 &&
      Math.round(reze.server.getCvarFloat("sv_maxspeed")) !== 900
    ) {
      applyMovementPolicy();
    }
    drainModelQueue();
    expireTimedModifiers(gameTime);
  });

  reze.on("player_reset_maxspeed", (ev) => {
    const p = ev.player;
    if (!p || !p.alive || reze.server.freezePeriod) return;
    if (core.isCountdownHold()) return;

    const effSpeed = state.effectiveStats[p.id].speed;
    const speed = effSpeed > 0.0 ? effSpeed : 1.0;
    const botMultiplier = p.bot && core.isHuman(p.id)
      ? state.cfgBotHumanSpeedMultiplier
      : 1.0;
    ev.maxSpeed = Math.min(900.0, speed * botMultiplier);
    p.gravity = state.effectiveStats[p.id].gravity;
  });

  reze.on("weapon_deploy", (ev) => {
    const p = ev.player;
    if (!p || !p.alive) return;

    p.gravity = state.effectiveStats[p.id].gravity;

    if (ev.weaponId === WEAPON_KNIFE && core.isZombie(p.id)) {
      const cid = state.playerClassId[p.id];
      if (cid >= 0 && cid < state.classList.length) {
        const cls = state.classList[cid];
        if (cls.clawVModel) {
          ev.viewModel = cls.clawVModel;
          ev.weaponModel = cls.clawPModel || "";
        } else if (cls.clawPModel) {
          ev.weaponModel = cls.clawPModel;
        }
      }
    }
  });

  reze.on("has_restrict_item", (ev) => {
    const p = ev.player;
    if (!p || !core.isZombie(p.id)) return;
    if (ZOMBIE_ALLOWED_ITEMS.has(ev.itemId)) return;
    ev.restricted = true;
    ev.cancel();
  });

  reze.on("can_have_player_item", onCanHavePlayerItem);

  reze.on("player_jump_pre", (ev) => {
    if (
      !state.cfgFastBhop ||
      state.cfgBhopMaxSpeed <= 0.0 ||
      !ev.player ||
      !ev.player.alive
    ) {
      return;
    }
    const vx = ev.velocity.x;
    const vy = ev.velocity.y;
    const cur2D = Math.hypot(vx, vy);
    const cap = Math.max(state.cfgBhopMaxSpeed, state.effectiveStats[ev.player.id].speed);
    if (cur2D > cap && cur2D > 0.001) {
      const scale = cap / cur2D;
      ev.velocity = { x: vx * scale, y: vy * scale, z: ev.velocity.z };
    }
  });

  reze.on("client_command", (ev) => {
    const p = ev.player;
    if (!p || !p.connected) return;
    const cmd = String(ev.command || "").toLowerCase();

    if (cmd === "reze_class") {
      openClassMenu(p.id, core.Team.ZOMBIE);
      ev.cancel();
      return;
    }
    if (cmd === "reze_zclass") {
      openClassMenu(p.id, core.Team.ZOMBIE);
      ev.cancel();
      return;
    }
    if (cmd === "reze_hclass") {
      openClassMenu(p.id, core.Team.HUMAN);
      ev.cancel();
      return;
    }

    if (cmd === "say" || cmd === "say_team") {
      const text = stripQuotes(ev.args).toLowerCase();
      if (text === "/class" || text === "!class") {
        openClassMenu(p.id, core.Team.ZOMBIE);
        ev.cancel();
      } else if (text === "/zclass" || text === "!zclass") {
        openClassMenu(p.id, core.Team.ZOMBIE);
        ev.cancel();
      } else if (text === "/hclass" || text === "!hclass") {
        openClassMenu(p.id, core.Team.HUMAN);
        ev.cancel();
      }
    }
  });
}
