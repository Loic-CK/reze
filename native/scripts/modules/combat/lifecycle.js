import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import { loadCombatConfig, precacheCombatAssets } from "./config.js";
import {
  handleHumanizePost,
  handleInfectPost,
  handleInfectPre,
  handlePlayerKilledPost,
  handlePlayerSpawnPost,
  handlePlayerTakeDamage,
  handlePlayerTakeDamageImpulse,
  handlePlayerTraceAttack,
  onPlayerBlind,
} from "./damage.js";
import {
  handleGrenadeExplode,
  handleGrenadeThrow,
  handleGrenadeTouch,
  setPlayerGrenade,
} from "./grenades.js";
import { resetPlayerCombatState, state } from "./state.js";
import { MAX_SLOTS } from "./shared.js";

function snapshotGrenadeBindings() {
  reze.state.set(
    "combat.playerGrenadeBinds",
    state.playerGrenades.map((row) =>
      row.map((gid) =>
        gid >= 0 && state.grenades[gid] ? state.grenades[gid].key : null
      )
    )
  );
}

function restoreGrenadeBindings() {
  const snap = reze.state.get("combat.playerGrenadeBinds");
  if (Array.isArray(snap)) {
    for (let id = 0; id < MAX_SLOTS && id < snap.length; id++) {
      const row = snap[id];
      if (!Array.isArray(row)) continue;
      for (let s = 0; s < row.length && s < 3; s++) {
        if (row[s]) setPlayerGrenade(id, s, row[s]);
      }
    }
  }
  if (typeof reze.state.delete === "function") {
    reze.state.delete("combat.playerGrenadeBinds");
  } else {
    reze.state.del("combat.playerGrenadeBinds");
  }
}

export function initCombat() {
  if (state.initialized) return;
  state.initialized = true;

  loadCombatConfig();
  precacheCombatAssets();

  cfg.onReload(() => {
    loadCombatConfig();
  });

  reze.on("map_start", () => {
    state.impactGrenadeEnts.clear();
    loadCombatConfig();
    precacheCombatAssets();
  });

  reze.on("player_putinserver", (p) => {
    if (p) resetPlayerCombatState(p.id, true);
  });

  reze.on("player_disconnect", (ev) => {
    const id = ev.playerId;
    resetPlayerCombatState(id, true);
    for (let i = 1; i < MAX_SLOTS; i++) {
      state.damageTo[i][id] = 0.0;
    }
  });

  core.on("round_start", () => {
    state.impactGrenadeEnts.clear();
    for (let id = 1; id < MAX_SLOTS; id++) {
      resetPlayerCombatState(id, false);
    }
  });

  reze.on("before_reload", snapshotGrenadeBindings);
  reze.on("after_reload", restoreGrenadeBindings);

  core.on("player_spawn_post", handlePlayerSpawnPost);
  core.on("infect_pre", handleInfectPre);
  core.on("infect_post", handleInfectPost);
  core.on("humanize_post", handleHumanizePost);
  core.on("player_killed_post", handlePlayerKilledPost);

  reze.on("player_trace_attack", handlePlayerTraceAttack);
  reze.on("player_take_damage_impulse", handlePlayerTakeDamageImpulse);
  reze.on("player_take_damage", handlePlayerTakeDamage);
  reze.on("player_blind", onPlayerBlind);

  reze.on("grenade_throw", handleGrenadeThrow);
  reze.on("entity_touch", handleGrenadeTouch);
  reze.on("grenade_explode", handleGrenadeExplode);
}
