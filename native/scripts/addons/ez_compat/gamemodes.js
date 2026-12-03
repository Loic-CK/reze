import * as reze from "reze";
import * as core from "../../core/engine.js";
import { ZE_GAME_INVALID, ZE_STOP, ezState } from "./state.js";

function ezModeKey(ezGameId) {
  return `ez_mode_${ezGameId}`;
}

export function syncAllEzGamemodes() {
  const snap = reze.ezCompat.getGamemodes();
  if (!snap || !Array.isArray(snap.list)) return;

  for (let i = 0; i < snap.list.length; i++) {
    const name = snap.list[i];
    if (!name || ezState.modeKeyByEzId.has(i)) continue;
    const key = ezModeKey(i);
    ezState.modeKeyByEzId.set(i, key);
    ezState.ezModeIdByRezeKey.set(key, i);

    core.registerMode({
      key,
      name,
      minPlayers: 2,
      weight: 0, // Third-party EZ modes start via ze_gamemode_start / ze_gamemode_set_next
      allowRespawn: true,
      allowShop: true,
    });
  }

  if (snap.nextId >= 0 && ezState.modeKeyByEzId.has(snap.nextId)) {
    core.setNextMode(ezState.modeKeyByEzId.get(snap.nextId));
  }
}

export function startEzGamemode(ezGameId, target = 0) {
  const snap = reze.ezCompat.getGamemodes();
  if (!snap || ezGameId < 0 || ezGameId >= snap.list.length) return 0;

  const pre = reze.ezCompat.fireForward("ze_gamemode_chosen_pre", ezGameId, target, 1);
  if (Number(pre) >= ZE_STOP) return 0;

  reze.ezCompat.setGamemodeState(ezGameId, ZE_GAME_INVALID);
  reze.ezCompat.fireForward("ze_gamemode_chosen", ezGameId, target);
  return 1;
}

export function resolveEzGamemodeIdForRezeMode(mode) {
  if (!mode) return ZE_GAME_INVALID;
  if (ezState.ezModeIdByRezeKey.has(mode.key)) {
    return ezState.ezModeIdByRezeKey.get(mode.key);
  }
  const snap = reze.ezCompat.getGamemodes();
  if (snap && snap.defaultId >= 0) return snap.defaultId;
  return ZE_GAME_INVALID;
}
