/**
 * ReZE Native — Upgrade-Safe Custom Plugin Loader & Scoped Context (`core/plugins.js`)
 *
 * Discovers, validates, dependency-orders, and isolates owner-authored plugins
 * under `addons/reze/scripts/custom/` so server owners never need to edit core
 * files or lose customizations during ReZE upgrades.
 */

import * as reze from "reze";
import * as cfg from "./config.js";
import * as commands from "./commands.js";
import { createPluginContext } from "./plugins/context.js";
import { isPlainObject } from "./utils.js";

export { createPluginContext };

const SAFE_PLUGIN_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const DEFAULT_CUSTOM_DIR = "addons/reze/scripts/custom";
const SCRIPTS_PREFIX = "addons/reze/scripts/";

const pluginRecords = new Map();
const executionOrder = [];

function describeError(err) {
  return err instanceof Error ? err.message : String(err);
}

function computeRelativeBase(customDir) {
  const clean = String(customDir || DEFAULT_CUSTOM_DIR).replace(/\/+$/, "");
  if (clean === DEFAULT_CUSTOM_DIR) return "../custom";
  if (clean.startsWith(SCRIPTS_PREFIX)) {
    return `../${clean.slice(SCRIPTS_PREFIX.length)}`;
  }
  return clean;
}

/**
 * Define and validate a custom plugin descriptor.
 */
export function definePlugin(def) {
  if (!isPlainObject(def)) {
    throw new TypeError("definePlugin(def) requires a plain object");
  }
  const id = String(def.id || "").trim();
  if (!SAFE_PLUGIN_ID_RE.test(id)) {
    throw new TypeError(
      `Plugin id '${id}' must match ${SAFE_PLUGIN_ID_RE}`
    );
  }
  if (typeof def.setup !== "function") {
    throw new TypeError(`Plugin '${id}' requires a setup(ctx) function`);
  }

  const dependencies = Array.isArray(def.dependencies)
    ? [...new Set(def.dependencies.map((d) => String(d || "").trim()).filter(Boolean))]
    : [];
  if (dependencies.includes(id)) {
    throw new Error(`Plugin '${id}' cannot depend on itself`);
  }

  return {
    __rezePluginDef: true,
    id,
    name: String(def.name || id).trim() || id,
    version: String(def.version || "1.0.0").trim(),
    description: String(def.description || "").trim(),
    dependencies,
    configSchema: isPlainObject(def.configSchema) ? def.configSchema : null,
    setup: def.setup,
    cleanup: typeof def.cleanup === "function" ? def.cleanup : null,
    snapshot: typeof def.snapshot === "function" ? def.snapshot : null,
    restore: typeof def.restore === "function" ? def.restore : null,
  };
}

/**
 * Discover custom plugin entrypoints under `customDir`, honoring an optional
 * `plugins.json` manifest (`autoDiscover`, `order`, `disabled`, `entries`).
 */
export function discoverCustomPlugins(customDir = DEFAULT_CUSTOM_DIR) {
  const relBase = computeRelativeBase(customDir);
  const manifestPath = `${customDir}/plugins.json`;
  let manifest = {};

  if (reze.server?.fileExists?.(manifestPath)) {
    const raw = reze.server.readFile(manifestPath);
    if (raw && raw.trim() !== "") {
      try {
        const parsed = JSON.parse(raw);
        if (isPlainObject(parsed)) {
          manifest = parsed;
        } else {
          reze.server.error(`[ReZE Plugins] ${manifestPath}: manifest must be a JSON object; ignored.`);
        }
      } catch (err) {
        reze.server.error(`[ReZE Plugins] Failed to parse ${manifestPath}: ${err}`);
      }
    }
  }

  const autoDiscover = manifest.autoDiscover !== false;
  const disabledSet = new Set(
    Array.isArray(manifest.disabled)
      ? manifest.disabled.map((v) => String(v || "").trim()).filter(Boolean)
      : []
  );

  const bySpecifier = new Map();
  const addEntry = (specifier, defaultId) => {
    if (!specifier || !defaultId || bySpecifier.has(specifier)) return;
    bySpecifier.set(specifier, {
      specifier,
      defaultId,
      disabled: disabledSet.has(defaultId) || disabledSet.has(specifier),
      disabledSet,
    });
  };

  if (Array.isArray(manifest.entries)) {
    for (const rawEntry of manifest.entries) {
      const item = String(rawEntry || "").trim().replace(/^\.\//, "");
      if (!item || item.includes("..")) continue;
      if (item.endsWith(".js")) {
        const base = item.split("/").pop().slice(0, -3);
        const dirId = item.includes("/") ? item.split("/")[0] : base;
        addEntry(`${relBase}/${item}`, base === "index" ? dirId : base);
      } else {
        const indexPath = `${customDir}/${item}/index.js`;
        const filePath = `${customDir}/${item}.js`;
        if (reze.server?.fileExists?.(indexPath)) {
          addEntry(`${relBase}/${item}/index.js`, item);
        } else if (reze.server?.fileExists?.(filePath)) {
          addEntry(`${relBase}/${item}.js`, item);
        }
      }
    }
  }

  if (autoDiscover && typeof reze.server?.listDir === "function") {
    const names = (reze.server.listDir(customDir) || []).slice().sort();
    for (const name of names) {
      if (typeof name !== "string" || !name) continue;
      if (name.startsWith(".") || name.startsWith("_")) continue;
      if (name === "plugins.json" || name === "AGENTS.md") continue;
      if (name.endsWith(".test.js")) continue;

      if (name.endsWith(".js")) {
        const defaultId = name.slice(0, -3);
        if (SAFE_PLUGIN_ID_RE.test(defaultId)) {
          addEntry(`${relBase}/${name}`, defaultId);
        }
      } else if (!name.includes(".") && SAFE_PLUGIN_ID_RE.test(name)) {
        const indexPath = `${customDir}/${name}/index.js`;
        if (reze.server?.fileExists?.(indexPath)) {
          addEntry(`${relBase}/${name}/index.js`, name);
        }
      }
    }
  }

  const discovered = [...bySpecifier.values()];
  if (Array.isArray(manifest.order) && manifest.order.length > 0) {
    const priority = new Map();
    manifest.order.forEach((key, idx) => {
      const k = String(key || "").trim();
      if (k && !priority.has(k)) priority.set(k, idx);
    });
    discovered.sort((a, b) => {
      const pa = priority.has(a.defaultId)
        ? priority.get(a.defaultId)
        : priority.has(a.specifier)
          ? priority.get(a.specifier)
          : Number.MAX_SAFE_INTEGER;
      const pb = priority.has(b.defaultId)
        ? priority.get(b.defaultId)
        : priority.has(b.specifier)
          ? priority.get(b.specifier)
          : Number.MAX_SAFE_INTEGER;
      if (pa !== pb) return pa - pb;
      return a.defaultId.localeCompare(b.defaultId);
    });
  }

  // Exposed so loadCustomPlugins can re-apply manifest order/disabled against
  // each plugin's explicit def.id (which may differ from its filename).
  discovered.manifestOrder = Array.isArray(manifest.order)
    ? manifest.order.map((key) => String(key || "").trim()).filter(Boolean)
    : [];

  return discovered;
}

function extractPluginDef(mod, defaultId) {
  if (!mod || typeof mod !== "object") {
    throw new Error("Plugin module did not return an export namespace");
  }
  if (isPlainObject(mod.default) && (mod.default.__rezePluginDef || typeof mod.default.setup === "function")) {
    return mod.default.__rezePluginDef ? mod.default : definePlugin({ id: defaultId, ...mod.default });
  }
  if (typeof mod.default === "function") {
    return definePlugin({ id: defaultId, setup: mod.default });
  }
  if (isPlainObject(mod.plugin) && (mod.plugin.__rezePluginDef || typeof mod.plugin.setup === "function")) {
    return mod.plugin.__rezePluginDef ? mod.plugin : definePlugin({ id: defaultId, ...mod.plugin });
  }
  if (typeof mod.setup === "function" || typeof mod.init === "function") {
    return definePlugin({
      id: String(mod.id || defaultId),
      name: mod.name,
      version: mod.version,
      description: mod.description,
      dependencies: mod.dependencies,
      configSchema: mod.configSchema,
      setup: mod.setup || mod.init,
      cleanup: mod.cleanup,
      snapshot: mod.snapshot,
      restore: mod.restore,
    });
  }
  throw new Error("Plugin must export default definePlugin(...), plugin, or setup(ctx)");
}

function orderLoadedPlugins(recordsById, builtInSet) {
  const ordered = [];
  const visiting = new Set();
  const visited = new Set();

  const markSkipped = (record, reason) => {
    if (record.status === "pending") {
      record.status = "skipped";
      record.error = reason;
    }
  };

  const visit = (record, stack) => {
    if (visited.has(record.id)) return;
    if (visiting.has(record.id)) {
      const cycleStart = stack.indexOf(record.id);
      const cycle = stack.slice(cycleStart).concat(record.id).join(" -> ");
      for (const cid of stack.slice(cycleStart)) {
        const rec = recordsById.get(cid);
        if (rec) markSkipped(rec, `Dependency cycle: ${cycle}`);
      }
      markSkipped(record, `Dependency cycle: ${cycle}`);
      return;
    }
    visiting.add(record.id);
    stack.push(record.id);

    for (const depId of record.def.dependencies) {
      if (builtInSet.has(depId)) continue;
      const dep = recordsById.get(depId);
      if (!dep) {
        markSkipped(record, `Missing dependency '${depId}'`);
        continue;
      }
      visit(dep, stack);
      if (dep.status !== "pending") {
        markSkipped(record, `Dependency '${depId}' unavailable (${dep.status}: ${dep.error || "inactive"})`);
      }
    }

    stack.pop();
    visiting.delete(record.id);
    visited.add(record.id);
    if (record.status === "pending") {
      ordered.push(record);
    }
  };

  for (const record of recordsById.values()) {
    visit(record, []);
  }
  return ordered;
}

/**
 * Discover, import, schema-register, dependency-order, and initialize all
 * enabled custom plugins with per-plugin fault isolation.
 */
export async function loadCustomPlugins({
  builtInIds = [],
  customDir = DEFAULT_CUSTOM_DIR,
  importer = null,
} = {}) {
  pluginRecords.clear();
  executionOrder.length = 0;

  const importFn = typeof importer === "function" ? importer : (spec) => import(spec);
  const discovered = discoverCustomPlugins(customDir);
  const builtInSet = new Set(builtInIds);
  const loadedById = new Map();
  let schemaRegistered = false;

  for (const entry of discovered) {
    if (entry.disabled) {
      pluginRecords.set(entry.defaultId, {
        id: entry.defaultId,
        name: entry.defaultId,
        version: "",
        description: "",
        specifier: entry.specifier,
        dependencies: [],
        status: "disabled",
        error: "Disabled in plugins.json",
        def: null,
        ctx: null,
        dispose: null,
        schemaUnsub: null,
      });
      continue;
    }

    let def;
    try {
      const mod = await importFn(entry.specifier);
      def = extractPluginDef(mod, entry.defaultId);
    } catch (err) {
      const msg = describeError(err);
      reze.server.error(`[ReZE Plugins] Failed to load '${entry.specifier}': ${msg}`);
      pluginRecords.set(entry.defaultId, {
        id: entry.defaultId,
        name: entry.defaultId,
        version: "",
        description: "",
        specifier: entry.specifier,
        dependencies: [],
        status: "error",
        error: msg,
        def: null,
        ctx: null,
        dispose: null,
        schemaUnsub: null,
      });
      continue;
    }

    // Re-check manifest.disabled against the explicit def.id: a plugin file may
    // define a different id than its filename, which discovery could not know.
    if (entry.disabledSet?.has(def.id)) {
      pluginRecords.set(def.id, {
        id: def.id,
        name: def.name,
        version: def.version,
        description: def.description,
        specifier: entry.specifier,
        dependencies: def.dependencies.slice(),
        status: "disabled",
        error: "Disabled in plugins.json",
        def: null,
        ctx: null,
        dispose: null,
        schemaUnsub: null,
      });
      continue;
    }

    if (builtInSet.has(def.id) || loadedById.has(def.id)) {
      const msg = `Duplicate plugin id '${def.id}'`;
      reze.server.error(`[ReZE Plugins] ${msg} (${entry.specifier})`);
      const errKey = `${def.id}@${entry.specifier}`;
      pluginRecords.set(errKey, {
        id: def.id,
        name: def.name,
        version: def.version,
        description: def.description,
        specifier: entry.specifier,
        dependencies: def.dependencies,
        status: "error",
        error: msg,
        def,
        ctx: null,
        dispose: null,
        schemaUnsub: null,
      });
      continue;
    }

    let schemaUnsub = null;
    if (def.configSchema) {
      try {
        schemaUnsub = cfg.registerSchema(def.id, def.configSchema);
        schemaRegistered = true;
      } catch (err) {
        reze.server.error(`[ReZE Plugins] Invalid configSchema for '${def.id}': ${err}`);
      }
    }

    const record = {
      id: def.id,
      name: def.name,
      version: def.version,
      description: def.description,
      specifier: entry.specifier,
      dependencies: def.dependencies.slice(),
      status: "pending",
      error: "",
      def,
      ctx: null,
      dispose: null,
      schemaUnsub,
    };
    loadedById.set(def.id, record);
    pluginRecords.set(def.id, record);
  }

  if (schemaRegistered) {
    // Re-validate custom plugin schemas without redundantly reloading native
    // precache/stripper rules (they were already loaded on boot).
    cfg.loadConfig({ reloadNativeRules: false });
  }

  // Re-apply manifest.order against explicit def.id (filenames may differ);
  // orderLoadedPlugins iterates loadedById in insertion order.
  const manifestOrder = Array.isArray(discovered.manifestOrder) ? discovered.manifestOrder : [];
  if (manifestOrder.length > 0 && loadedById.size > 0) {
    const priority = new Map();
    manifestOrder.forEach((key, idx) => {
      const k = String(key || "").trim();
      if (k && !priority.has(k)) priority.set(k, idx);
    });
    const insertionIndex = new Map();
    let pos = 0;
    for (const record of loadedById.values()) insertionIndex.set(record.id, pos++);
    const rankOf = (record) =>
      priority.has(record.id)
        ? priority.get(record.id)
        : priority.has(record.specifier)
          ? priority.get(record.specifier)
          : Number.MAX_SAFE_INTEGER;
    const sorted = [...loadedById.values()].sort((a, b) => {
      const ra = rankOf(a);
      const rb = rankOf(b);
      if (ra !== rb) return ra - rb;
      return insertionIndex.get(a.id) - insertionIndex.get(b.id);
    });
    loadedById.clear();
    for (const record of sorted) {
      loadedById.set(record.id, record);
    }
  }

  const ordered = orderLoadedPlugins(loadedById, builtInSet);

  for (const record of ordered) {
    const failedDep = record.def.dependencies.find((depId) => {
      if (builtInSet.has(depId)) return false;
      const dep = loadedById.get(depId);
      return !dep || dep.status !== "active";
    });
    if (failedDep) {
      record.status = "skipped";
      record.error = `Dependency '${failedDep}' failed during setup`;
      continue;
    }

    const { ctx, dispose } = createPluginContext(record.id);
    record.ctx = ctx;
    record.dispose = dispose;

    try {
      await record.def.setup(ctx);
      record.status = "active";
      executionOrder.push(record.id);
    } catch (err) {
      const msg = describeError(err);
      record.status = "error";
      record.error = msg;
      reze.server.error(`[ReZE Plugins] ERROR setting up '${record.id}': ${msg}`);
      try {
        dispose();
      } catch {
        // already logged per-callback
      }
      if (typeof record.schemaUnsub === "function") {
        record.schemaUnsub();
        record.schemaUnsub = null;
      }
    }
  }

  // Schemas for plugins that never became active (missing dependency, cycle,
  // failed dependency, or setup error) must not stay registered.
  for (const record of pluginRecords.values()) {
    if (record.status !== "active" && typeof record.schemaUnsub === "function") {
      record.schemaUnsub();
      record.schemaUnsub = null;
    }
  }

  return listPlugins();
}

/**
 * Snapshot state for all active custom plugins before a hot-reload.
 */
export function snapshotCustomPlugins() {
  for (const id of executionOrder) {
    const record = pluginRecords.get(id);
    if (!record || record.status !== "active" || !record.def?.snapshot) continue;
    try {
      record.def.snapshot(record.ctx);
    } catch (err) {
      reze.server.error(`[ReZE Plugins] Snapshot error in '${id}': ${err}`);
    }
  }
}

/**
 * Restore state for all active custom plugins after a hot-reload.
 */
export function restoreCustomPlugins() {
  for (const id of executionOrder) {
    const record = pluginRecords.get(id);
    if (!record || record.status !== "active" || !record.def?.restore) continue;
    try {
      record.def.restore(record.ctx);
    } catch (err) {
      reze.server.error(`[ReZE Plugins] Restore error in '${id}': ${err}`);
    }
  }
}

/**
 * Clean up all custom plugins: active ones in reverse initialization order,
 * then every remaining record (skipped/disabled/error included) so no schema
 * subscription or plugin context leaks outside executionOrder.
 */
export function cleanupCustomPlugins() {
  for (let i = executionOrder.length - 1; i >= 0; i--) {
    const id = executionOrder[i];
    const record = pluginRecords.get(id);
    if (!record) continue;
    if (record.def?.cleanup && record.ctx) {
      try {
        record.def.cleanup(record.ctx);
      } catch (err) {
        reze.server.error(`[ReZE Plugins] Cleanup error in '${id}': ${err}`);
      }
    }
    if (typeof record.dispose === "function") {
      record.dispose();
      record.dispose = null;
    }
    if (typeof record.schemaUnsub === "function") {
      record.schemaUnsub();
      record.schemaUnsub = null;
    }
    record.status = "unloaded";
  }
  executionOrder.length = 0;

  // Sweep all remaining pluginRecords (not only executionOrder).
  for (const record of pluginRecords.values()) {
    if (typeof record.dispose === "function") {
      record.dispose();
      record.dispose = null;
    }
    if (typeof record.schemaUnsub === "function") {
      record.schemaUnsub();
      record.schemaUnsub = null;
    }
  }
}

/**
 * Return serializable diagnostic summaries for all discovered/loaded custom plugins.
 */
export function listPlugins() {
  return [...pluginRecords.values()].map((r) => ({
    id: r.id,
    name: r.name,
    version: r.version,
    description: r.description,
    specifier: r.specifier,
    dependencies: r.dependencies.slice(),
    status: r.status,
    error: r.error,
  }));
}

/**
 * Return one plugin summary record by ID, or `null` when unknown.
 */
export function getPlugin(id) {
  const r = pluginRecords.get(id);
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    version: r.version,
    description: r.description,
    specifier: r.specifier,
    dependencies: r.dependencies.slice(),
    status: r.status,
    error: r.error,
  };
}

/**
 * Register the `reze_plugins` console diagnostic command.
 */
export function registerPluginsCommand() {
  return commands.registerCommand({
    id: "reze_plugins",
    console: ["reze_plugins"],
    server: ["reze_plugins"],
    adminOnly: true,
    description: "List custom plugins, status, and load errors",
    helpCategory: "custom",
    handler({ reply }) {
      const list = listPlugins();
      reply("=============== ReZE Custom Plugins ===============");
      if (list.length === 0) {
        reply("(no custom plugins discovered under addons/reze/scripts/custom/)");
      } else {
        for (const p of list) {
          const deps = p.dependencies.length > 0 ? ` deps=${p.dependencies.join(",")}` : "";
          const err = p.error ? ` error=${p.error}` : "";
          const ver = p.version ? ` v${p.version}` : "";
          reply(`  ${p.id}${ver}: ${p.status}${deps}${err}`);
        }
      }
      reply("===================================================");
    },
  });
}
