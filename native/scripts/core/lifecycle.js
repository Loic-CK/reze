// Each module owns its unsubscribe stack, including partial initialization.
export function createSubscriptions() {
  const unsubs = [];
  function track(unsub) {
    if (typeof unsub === "function") unsubs.push(unsub);
  }
  function drain() {
    while (unsubs.length) unsubs.pop()();
  }
  return { track, drain };
}

function describeError(error) {
  return error instanceof Error ? error.message : String(error);
}

export function createLifecycleRegistry({ onDiagnostic = null } = {}) {
  const modules = new Map();
  const initializationOrder = [];

  function report(module, phase, detail = "") {
    if (typeof onDiagnostic !== "function") return;
    try {
      onDiagnostic({ module: module?.id || "", phase, detail });
    } catch {
      // Diagnostics must never change lifecycle behavior.
    }
  }

  function register(definition) {
    if (!definition || typeof definition !== "object") {
      throw new TypeError("Lifecycle definition must be an object");
    }
    const id = String(definition.id || "").trim();
    if (!id) throw new TypeError("Lifecycle definition requires an id");
    if (modules.has(id)) throw new Error(`Duplicate lifecycle module '${id}'`);
    if (typeof definition.initialize !== "function") {
      throw new TypeError(`Lifecycle module '${id}' requires initialize()`);
    }

    const dependencies = Array.isArray(definition.dependencies)
      ? definition.dependencies.map((value) => String(value).trim()).filter(Boolean)
      : [];
    if (dependencies.includes(id)) {
      throw new Error(`Lifecycle module '${id}' cannot depend on itself`);
    }

    modules.set(id, {
      id,
      dependencies: [...new Set(dependencies)],
      initialize: definition.initialize,
      snapshot: definition.snapshot || null,
      restore: definition.restore || null,
      cleanup: definition.cleanup || null,
      initialized: false,
      initializing: false,
      snapshotComplete: false,
      restored: false,
      error: "",
    });
    return definition;
  }

  function getModule(id) {
    const module = modules.get(id);
    if (!module) throw new Error(`Unknown lifecycle module '${id}'`);
    return module;
  }

  function orderedModules() {
    const ordered = [];
    const visited = new Set();
    const visiting = new Set();

    const visit = (module) => {
      if (visited.has(module.id)) return;
      if (visiting.has(module.id)) {
        throw new Error(`Lifecycle dependency cycle involving '${module.id}'`);
      }
      visiting.add(module.id);
      for (const dependencyId of module.dependencies) {
        if (!modules.has(dependencyId)) {
          throw new Error(
            `Lifecycle module '${module.id}' depends on unknown '${dependencyId}'`
          );
        }
        visit(modules.get(dependencyId));
      }
      visiting.delete(module.id);
      visited.add(module.id);
      ordered.push(module);
    };

    for (const module of modules.values()) visit(module);
    return ordered;
  }

  function cleanupModule(module) {
    if (typeof module.cleanup !== "function") return;
    try {
      module.cleanup();
      report(module, "cleanup");
    } catch (error) {
      module.error = describeError(error);
      report(module, "cleanup-error", module.error);
    }
  }

  function initializeAll() {
    const ordered = orderedModules();
    const started = [];
    const orderStart = initializationOrder.length;

    try {
      for (const module of ordered) {
        if (module.initialized) continue;
        module.initializing = true;
        started.push(module);
        module.error = "";
        report(module, "initialize");
        try {
          module.initialize();
          module.initialized = true;
          module.initializing = false;
          module.snapshotComplete = false;
          module.restored = false;
          initializationOrder.push(module.id);
        } catch (error) {
          module.initializing = false;
          module.error = describeError(error);
          report(module, "initialize-error", module.error);
          throw error;
        }
      }
    } catch (error) {
      for (let i = started.length - 1; i >= 0; i--) {
        const module = started[i];
        cleanupModule(module);
        module.initialized = false;
      }
      initializationOrder.splice(orderStart);
      throw error;
    }
  }

  function snapshotAll() {
    let completed = 0;
    for (const module of orderedModules()) {
      if (!module.initialized || typeof module.snapshot !== "function") continue;
      try {
        module.snapshot();
        module.snapshotComplete = true;
        completed++;
        report(module, "snapshot");
      } catch (error) {
        module.error = describeError(error);
        module.snapshotComplete = false;
        report(module, "snapshot-error", module.error);
        throw error;
      }
    }
    return completed;
  }

  function restoreAll() {
    let completed = 0;
    for (const module of orderedModules()) {
      if (!module.initialized || typeof module.restore !== "function" || module.restored) {
        continue;
      }
      try {
        module.restore();
        module.restored = true;
        completed++;
        report(module, "restore");
      } catch (error) {
        module.error = describeError(error);
        report(module, "restore-error", module.error);
        throw error;
      }
    }
    return completed;
  }

  function cleanupAll() {
    const ordered = orderedModules();
    for (let i = ordered.length - 1; i >= 0; i--) {
      const module = ordered[i];
      if (!module.initialized) continue;
      cleanupModule(module);
      module.initialized = false;
    }
  }

  function diagnostics() {
    return {
      initializationOrder: [...initializationOrder],
      modules: orderedModules().map((module) => ({
        id: module.id,
        dependencies: [...module.dependencies],
        initialized: module.initialized,
        snapshotComplete: module.snapshotComplete,
        restored: module.restored,
        error: module.error,
      })),
    };
  }

  return {
    register,
    initializeAll,
    snapshotAll,
    restoreAll,
    cleanupAll,
    diagnostics,
    get(id) {
      const module = getModule(id);
      return { ...module, dependencies: [...module.dependencies] };
    },
  };
}
