import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// Share one module cache per fixture so entry points see the same addon state.
export function moduleLoader(mocks) {
  const root = new URL("../native/scripts/", import.meta.url);
  const context = vm.createContext({});
  const cache = new Map();

  function link(path, parent) {
    const id = path === "reze" ? path : new URL(path, parent?.identifier ?? root).href;
    if (cache.has(id)) return cache.get(id);
    const mock = mocks[id === "reze" ? id : id.slice(root.href.length)];
    const options = { context, identifier: id };
    const mod = mock
      ? new vm.SyntheticModule(Object.keys(mock), function () {
          for (const [key, value] of Object.entries(mock)) this.setExport(key, value);
        }, options)
      : new vm.SourceTextModule(fs.readFileSync(new URL(id), "utf8"), options);
    cache.set(id, mod);
    return mod;
  }

  return async (path) => {
    const mod = link(path);
    if (mod.status === "unlinked") await mod.link(link);
    if (mod.status === "linked") await mod.evaluate();
    return mod.namespace;
  };
}

export function eventBus() {
  const handlers = new Map();
  return {
    on(name, fn) {
      if (!handlers.has(name)) handlers.set(name, new Set());
      const listeners = handlers.get(name);
      listeners.add(fn);
      return () => {
        assert.ok(listeners.delete(fn), "double unsubscribe: " + name);
        if (!listeners.size) handlers.delete(name);
      };
    },
    emit(name, event = {}) {
      assert.ok(handlers.has(name), "no listener: " + name);
      for (const fn of handlers.get(name)) fn(event);
      return event;
    },
    assertEmpty() {
      assert.deepEqual([...handlers.keys()], []);
    },
  };
}
