import * as reze from "reze";
import { state } from "./state.js";
import { MAX_SLOTS, isValidPlayerId } from "./shared.js";

export function setModelPending(id, on) {
  const slot = state.modelQueue[id];
  const val = Boolean(on);
  if (slot.pending === val) return;
  slot.pending = val;
  state.pendingModelCount += val ? 1 : -1;
  if (state.pendingModelCount < 0) state.pendingModelCount = 0;
}

export function enqueueModelSet(id, model, updateIndex = false) {
  if (!isValidPlayerId(id)) return;
  const m = String(model || "").trim();
  if (!m) {
    enqueueModelReset(id, updateIndex);
    return;
  }
  const slot = state.modelQueue[id];
  setModelPending(id, true);
  slot.reset = false;
  slot.updateIndex = Boolean(updateIndex);
  slot.model = m;
}

export function enqueueModelReset(id, updateIndex = false) {
  if (!isValidPlayerId(id)) return;
  const slot = state.modelQueue[id];
  setModelPending(id, true);
  slot.reset = true;
  slot.updateIndex = Boolean(updateIndex);
  slot.model = "";
}

export function drainModelQueue() {
  if (state.pendingModelCount <= 0) return;
  const maxPlayers = Math.min(reze.server.maxPlayers, MAX_SLOTS - 1);
  if (maxPlayers <= 0) return;

  let processed = 0;
  let checked = 0;
  let id = state.modelQueueCursor;
  if (id < 1 || id > maxPlayers) id = 1;

  while (checked < maxPlayers && processed < state.cfgModelBatchPerTick) {
    const slot = state.modelQueue[id];
    if (slot.pending) {
      setModelPending(id, false);
      const p = reze.players.byId(id);
      if (p && p.connected) {
        if (slot.reset) {
          p.resetModel(slot.updateIndex);
          recordAppliedModel(id, "");
        } else if (slot.model) {
          p.setModel(slot.model, slot.updateIndex);
          recordAppliedModel(id, slot.model);
        }
        processed += 1;
      }
    }

    id += 1;
    if (id > maxPlayers) id = 1;
    checked += 1;
  }

  state.modelQueueCursor = id;
}

export function recordAppliedModel(id, model) {
  if (id < 1 || id >= MAX_SLOTS) return;
  state.appliedModel[id] = String(model || "");
}

export function getAppliedModel(id) {
  if (!isValidPlayerId(id)) return "";
  return state.appliedModel[id] || "";
}

export function clearPendingModelQueueSlot(id) {
  const slot = state.modelQueue[id];
  setModelPending(id, false);
  slot.reset = false;
  slot.updateIndex = false;
  slot.model = "";
}

const botModelTimers = Array.from({ length: MAX_SLOTS + 1 }, () => []);

export function cancelBotModelTimers(id) {
  if (!isValidPlayerId(id)) return;
  for (const tid of botModelTimers[id]) {
    if (tid > 0) reze.clearTimer(tid);
  }
  botModelTimers[id].length = 0;
}

function isNativeManagedBot(id) {
  return Boolean(reze.bots && typeof reze.bots.isManaged === "function" && reze.bots.isManaged(id));
}

export function applyModelForPlayer(p, model, updateIndex = false) {
  if (!p || !p.connected) return;
  cancelBotModelTimers(p.id);
  const m = String(model || "").trim();
  if (!m) {
    resetModelForPlayer(p, updateIndex);
    return;
  }
  if (p.bot) {
    p.setModel(m, false);
    recordAppliedModel(p.id, m);
    clearPendingModelQueueSlot(p.id);
    if (!isNativeManagedBot(p.id)) {
      scheduleBotModelReapply(p.id);
    }
  } else {
    enqueueModelSet(p.id, m, updateIndex);
  }
}

export function resetModelForPlayer(p, updateIndex = false) {
  if (!p || !p.connected) return;
  cancelBotModelTimers(p.id);
  if (p.bot) {
    p.resetModel(false);
    recordAppliedModel(p.id, "");
    clearPendingModelQueueSlot(p.id);
    if (!isNativeManagedBot(p.id)) {
      scheduleBotModelReapply(p.id);
    }
  } else {
    enqueueModelReset(p.id, updateIndex);
  }
}

const BOT_MODEL_REAPPLY_DELAYS_MS = [250, 1000];

function scheduleBotModelReapply(id) {
  if (!isValidPlayerId(id)) return;
  cancelBotModelTimers(id);
  for (const delay of BOT_MODEL_REAPPLY_DELAYS_MS) {
    const tid = reze.setTimeout(() => {
      const p = reze.players.byId(id);
      if (!p || !p.connected || !p.bot) return;
      const cid = state.playerClassId[id];
      const cls = cid >= 0 && cid < state.classList.length ? state.classList[cid] : null;
      if (cls && cls.model) {
        p.setModel(cls.model, false);
        recordAppliedModel(id, cls.model);
      } else {
        p.resetModel(false);
        recordAppliedModel(id, "");
      }
    }, delay);
    if (tid > 0) botModelTimers[id].push(tid);
  }
}

export function refreshPlayerModel(id) {
  if (!isValidPlayerId(id)) return;
  const p = reze.players.byId(id);
  if (!p || !p.connected) return;
  const cid = state.playerClassId[id];
  const cls = cid >= 0 && cid < state.classList.length ? state.classList[cid] : null;
  if (cls && cls.model) {
    applyModelForPlayer(p, cls.model, false);
  } else {
    resetModelForPlayer(p, false);
  }
}
