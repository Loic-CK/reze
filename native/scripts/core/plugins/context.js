import * as reze from "reze";
import * as cfg from "../config.js";
import * as core from "../engine.js";
import * as commands from "../commands.js";

export function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cloneSimple(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(cloneSimple);
  const copy = {};
  for (const key of Object.keys(value)) {
    copy[key] = cloneSimple(value[key]);
  }
  return copy;
}

/**
 * Create an isolated, resource-tracked context for one custom plugin.
 */
export function createPluginContext(pluginId, deps = {}) {
  const r = deps.reze || reze;
  const c = deps.cfg || cfg;
  const eng = deps.core || core;
  const cmdReg = deps.commands || commands;

  const unsubs = [];
  const timers = new Set();
  const cleanups = [];
  const playerStores = [];
  let disconnectHooked = false;

  function ensureDisconnectHook() {
    if (disconnectHooked) return;
    disconnectHooked = true;
    const unsub = r.on("player_disconnect", (ev) => {
      if (!ev || !ev.playerId) return;
      for (const store of playerStores) {
        store.delete(ev.playerId);
      }
    });
    unsubs.push(unsub);
  }

  const configPrefix = `custom.${pluginId}`;
  const statePrefix = `plugin.${pluginId}.`;
  const storageNs = `plugin_${pluginId.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

  const scopedConfig = {
    get(path, fallback = undefined) {
      const full = path ? `${configPrefix}.${path}` : configPrefix;
      return c.get(full, fallback);
    },
    getInt(path, fallback = 0) {
      const full = path ? `${configPrefix}.${path}` : configPrefix;
      return c.getInt(full, fallback);
    },
    getFloat(path, fallback = 0.0) {
      const full = path ? `${configPrefix}.${path}` : configPrefix;
      return c.getFloat(full, fallback);
    },
    getBool(path, fallback = false) {
      const full = path ? `${configPrefix}.${path}` : configPrefix;
      return c.getBool(full, fallback);
    },
    getString(path, fallback = "") {
      const full = path ? `${configPrefix}.${path}` : configPrefix;
      return c.getString(full, fallback);
    },
    all(fallback = {}) {
      return c.get(configPrefix, fallback);
    },
    onReload(fn) {
      if (typeof fn !== "function") return () => {};
      const unsub = c.onReload((rev) => {
        try {
          fn(rev, scopedConfig);
        } catch (err) {
          r.server.error(`[Plugin:${pluginId}] Config reload error: ${err}`);
        }
      });
      unsubs.push(unsub);
      return unsub;
    },
  };

  const ctx = {
    id: pluginId,
    reze: r,
    log: {
      info(msg) {
        r.server.print(`[Plugin:${pluginId}] ${msg}\n`);
      },
      warn(msg) {
        r.server.print(`[Plugin:${pluginId} WARN] ${msg}\n`);
      },
      error(msg) {
        r.server.error(`[Plugin:${pluginId} ERROR] ${msg}`);
      },
    },
    on(event, fn) {
      if (typeof fn !== "function") return () => {};
      const wrapped = (...args) => {
        try {
          return fn(...args);
        } catch (err) {
          r.server.error(`[Plugin:${pluginId}] Event '${event}' error: ${err}`);
          return undefined;
        }
      };
      const unsub = r.on(event, wrapped);
      unsubs.push(unsub);
      return unsub;
    },
    onCore(event, fn) {
      if (typeof fn !== "function") return () => {};
      const wrapped = (...args) => {
        try {
          return fn(...args);
        } catch (err) {
          r.server.error(`[Plugin:${pluginId}] Core event '${event}' error: ${err}`);
          return undefined;
        }
      };
      const unsub = eng.on(event, wrapped);
      unsubs.push(unsub);
      return unsub;
    },
    setTimeout(fn, delayMs) {
      if (typeof fn !== "function") return 0;
      let tid = 0;
      tid = r.setTimeout(() => {
        timers.delete(tid);
        try {
          fn();
        } catch (err) {
          r.server.error(`[Plugin:${pluginId}] Timer error: ${err}`);
        }
      }, delayMs);
      if (tid > 0) timers.add(tid);
      return tid;
    },
    setInterval(fn, intervalMs) {
      if (typeof fn !== "function") return 0;
      const tid = r.setInterval(() => {
        try {
          fn();
        } catch (err) {
          r.server.error(`[Plugin:${pluginId}] Interval error: ${err}`);
        }
      }, intervalMs);
      if (tid > 0) timers.add(tid);
      return tid;
    },
    clearTimer(tid) {
      if (!tid) return;
      timers.delete(tid);
      r.clearTimer(tid);
    },
    registerCommand(spec) {
      const unsub = cmdReg.registerCommand({
        ...spec,
        pluginId,
      });
      cleanups.push(unsub);
      return unsub;
    },
    config: scopedConfig,
    state: {
      get(key) {
        return r.state.get(`${statePrefix}${key}`);
      },
      set(key, value) {
        r.state.set(`${statePrefix}${key}`, value);
      },
      del(key) {
        return r.state.del(`${statePrefix}${key}`);
      },
      has(key) {
        return r.state.has(`${statePrefix}${key}`);
      },
    },
    storage: {
      load(key) {
        return r.storage.load(storageNs, key);
      },
      save(key, value) {
        return r.storage.save(storageNs, key, value);
      },
      remove(key) {
        return r.storage.remove(storageNs, key);
      },
    },
    playerState(defaultFactory = () => ({})) {
      ensureDisconnectHook();
      const store = new Map();
      playerStores.push(store);
      const makeDefault = (playerId) =>
        typeof defaultFactory === "function"
          ? defaultFactory(playerId)
          : cloneSimple(defaultFactory);

      return {
        get(playerId) {
          if (!store.has(playerId)) {
            store.set(playerId, makeDefault(playerId));
          }
          return store.get(playerId);
        },
        set(playerId, value) {
          store.set(playerId, value);
          return value;
        },
        patch(playerId, partial) {
          const cur = this.get(playerId);
          if (isPlainObject(cur) && isPlainObject(partial)) {
            const next = { ...cur, ...partial };
            store.set(playerId, next);
            return next;
          }
          store.set(playerId, partial);
          return partial;
        },
        reset(playerId) {
          return store.delete(playerId);
        },
        clearAll() {
          store.clear();
        },
        entries() {
          return [...store.entries()];
        },
      };
    },
    registerCleanup(fn) {
      if (typeof fn !== "function") return () => {};
      let active = true;
      const wrapped = () => {
        if (!active) return;
        active = false;
        fn();
      };
      cleanups.push(wrapped);
      return () => {
        active = false;
      };
    },
  };

  function dispose() {
    for (let i = cleanups.length - 1; i >= 0; i--) {
      try {
        cleanups[i]();
      } catch (err) {
        r.server.error(`[Plugin:${pluginId}] Cleanup callback error: ${err}`);
      }
    }
    cleanups.length = 0;

    for (const tid of [...timers]) {
      try {
        r.clearTimer(tid);
      } catch {
        // ignore timer teardown failure
      }
    }
    timers.clear();

    for (let i = unsubs.length - 1; i >= 0; i--) {
      try {
        unsubs[i]();
      } catch {
        // ignore listener teardown failure
      }
    }
    unsubs.length = 0;

    for (const store of playerStores) {
      store.clear();
    }
    playerStores.length = 0;
  }

  return { ctx, dispose };
}
