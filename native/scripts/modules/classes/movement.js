import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import { state } from "./state.js";
import { MAX_SLOTS, clamp } from "./shared.js";

export function syncDoubleJumpMask() {
  const maxPlayers = Math.min(reze.server.maxPlayers, MAX_SLOTS - 1);
  let mask = 0;

  if (state.cfgHumanDoubleJump && state.cfgDoubleJumpMaxAir > 0) {
    for (let id = 1; id <= maxPlayers; id++) {
      const p = reze.players.byId(id);
      if (p && p.connected && p.alive && core.isHuman(id)) {
        mask = (mask | (1 << (id - 1))) >>> 0;
      }
    }
  }

  reze.physics.setDoubleJump(
    state.cfgHumanDoubleJump && state.cfgDoubleJumpMaxAir > 0,
    state.cfgDoubleJumpVel,
    mask >>> 0,
    state.cfgDoubleJumpMaxAir
  );
}

export function applyMovementPolicy() {
  reze.physics.setFastBhop(state.cfgFastBhop, state.cfgBhopMaxSpeed > 0 ? state.cfgBhopMaxSpeed : 450.0);
  reze.physics.setNoJumpSlowdown(state.cfgNoJumpSlowdown);
  reze.server.setCvarFloat("sv_airaccelerate", state.cfgAirAccelerate);
  reze.server.setCvarFloat("sv_maxspeed", 900);
  reze.server.setCvarFloat("sv_autobunnyhopping", 0);
  reze.server.setCvarFloat("sv_enablebunnyhopping", state.cfgFastBhop ? 1 : 0);
  syncDoubleJumpMask();
}

export function refreshConfigSettings() {
  state.cfgModelBatchPerTick = clamp(Number(cfg.get("classes.model_batch_per_tick", 3)) || 3, 1, 8);
  state.cfgAllowMenu = Boolean(cfg.get("classes.allow_menu", true));
  state.cfgDefaultHumanKey = String(cfg.get("classes.default_human", "") || "");
  state.cfgDefaultZombieKey = String(cfg.get("classes.default_zombie", "zm_classic") || "zm_classic");
  state.cfgDefaultFirstZmKey = String(
    cfg.get("classes.default_first_zombie", "zm_mother") || "zm_mother"
  );
  state.cfgDefaultBossKey = String(cfg.get("classes.default_boss", "zm_nemesis") || "zm_nemesis");

  state.cfgHumanDoubleJump = Boolean(cfg.get("movement.human_double_jump", true));
  state.cfgDoubleJumpVel = clamp(
    Number(cfg.get("movement.double_jump_velocity", 285.0)) || 285.0,
    100.0,
    800.0
  );
  // Number.isFinite (not `|| 1`) so an explicit 0 (double jump disabled)
  // survives instead of being replaced by the default.
  const djMaxAir = Number(cfg.get("movement.double_jump_max_air", 1));
  state.cfgDoubleJumpMaxAir = clamp(
    Math.floor(Number.isFinite(djMaxAir) ? djMaxAir : 1),
    0,
    10
  );
  state.cfgAirAccelerate = clamp(
    Math.floor(Number(cfg.get("movement.air_accelerate", 100)) || 100),
    10,
    1000
  );
  state.cfgFastBhop = Boolean(cfg.get("movement.fast_bhop", true));
  state.cfgNoJumpSlowdown = Boolean(cfg.get("movement.no_jump_slowdown", true));
  state.cfgBhopMaxSpeed = Math.max(
    0.0,
    Number(cfg.get("movement.bhop_max_speed", 450.0)) || 0.0
  );
  state.cfgBotHumanSpeedMultiplier = clamp(
    Number(cfg.get("bots.behavior.human_speed_multiplier", 1.15)) || 1.15,
    1.0,
    2.0
  );

  applyMovementPolicy();
}
