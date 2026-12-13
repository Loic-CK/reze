/**
 * ReZE Native — Cascading JSON Configuration Engine (`core/config.js`)
 *
 * Layer merge order (objects deep-merge; arrays & primitives replace):
 *   1. core.json + named domain files (classes.json, weapons.json, items.json,
 *      rpg.json, bots.json, precache.json, stripper.json, retention.json,
 *      nextclient.json)
 *   2. maps/prefixes/<prefix>.json & maps/prefixes/<prefix>_.json (e.g. ze.json / ze_.json)
 *   3. maps/<mapname>.json
 *   4. maps/<mapname>.local.json — server-local overrides, win over every other layer
 *      (protected from `scripts/deploy.sh --clean`; never commit these)
 *
 * Config directories (CONFIG_DIRS below) are searched in order. All BASE layers
 * (core/domain/custom/map files) are applied across every directory first, then
 * a separate pass applies all `*.local.json` overlays across every directory, so
 * a later directory's base configs can never overwrite an earlier directory's
 * server-local overrides.
 */

import * as reze from "reze";
import {
  registerConfigSchema,
  unregisterConfigSchema,
  validateEffectiveConfig,
} from "./config_validation.js";

const CONFIG_DIRS = [
  "addons/amxmodx/configs/reze",
  "addons/reze/configs",
];

const DOMAINS = [
  "classes",
  "weapons",
  "items",
  "rpg",
  "bots",
  "precache",
  "stripper",
  "retention",
  "nextclient",
];
const SAFE_CUSTOM_CONFIG_RE = /^[a-zA-Z0-9_-]+(?:\.local)?\.json$/;

let rootConfig = {};
let domainConfigs = {
  classes: {},
  weapons: {},
  items: {},
  rpg: {},
  bots: {},
  precache: {},
  stripper: {},
  retention: {},
  nextclient: {},
};
let revision = 0;
let loaded = false;
let diagnostics = [];
const reloadListeners = new Set();

function isPlainObject(val) {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

// Malicious JSON overrides must never pollute Object.prototype
const FORBIDDEN_MERGE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function deepClone(val) {
  if (val === null || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map(deepClone);
  const out = {};
  for (const key of Object.keys(val)) {
    if (FORBIDDEN_MERGE_KEYS.has(key)) continue;
    out[key] = deepClone(val[key]);
  }
  return out;
}

function deepMerge(target, source, origins, sourceFile, basePath = "") {
  if (!isPlainObject(source)) return target;
  const out = isPlainObject(target) ? target : {};
  for (const key of Object.keys(source)) {
    if (FORBIDDEN_MERGE_KEYS.has(key)) continue;
    const path = basePath ? `${basePath}.${key}` : key;
    const srcVal = source[key];
    if (isPlainObject(srcVal) && isPlainObject(out[key])) {
      out[key] = deepMerge(out[key], srcVal, origins, sourceFile, path);
    } else {
      out[key] = deepClone(srcVal);
      recordDescendantOrigins(origins, path, srcVal, sourceFile);
    }
  }
  return out;
}

function recordDescendantOrigins(origins, path, value, sourceFile) {
  origins.set(path, sourceFile);
  if (Array.isArray(value)) return;
  if (!isPlainObject(value)) return;
  for (const key of Object.keys(value)) {
    if (!FORBIDDEN_MERGE_KEYS.has(key)) {
      recordDescendantOrigins(origins, `${path}.${key}`, value[key], sourceFile);
    }
  }
}

function readJsonFile(relPath) {
  if (!reze.server.fileExists(relPath)) return null;
  const raw = reze.server.readFile(relPath);
  if (raw === null || raw.trim() === "") return null;
  try {
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
      const message = `${relPath}: top-level JSON value must be an object; layer ignored`;
      diagnostics.push({
        path: "",
        file: relPath,
        code: "invalid-config-layer",
        message,
      });
      reze.server.error(`[ReZE Config] ${message}`);
      return null;
    }
    return parsed;
  } catch (err) {
    diagnostics.push({
      path: "",
      file: relPath,
      code: "json-parse-error",
      message: `${relPath}: JSON parse error: ${err}`,
    });
    reze.server.error(`[ReZE Config] JSON parse error in ${relPath}: ${err}`);
    return null;
  }
}

function extractMapPrefix(mapName) {
  const lower = String(mapName || "").toLowerCase();
  const idx = lower.indexOf("_");
  if (idx <= 0) return "";
  return lower.slice(0, idx);
}

function applyLayer(mergedRoot, obj, origins, sourceFile) {
  if (!isPlainObject(obj)) return;
  deepMerge(mergedRoot, obj, origins, sourceFile);
}

/**
 * Rebuild the effective configuration from base, domain, prefix, map, and
 * map-local layers. Publishes the merged root and refreshes domain caches.
 * @param opts Optional `{ reloadNativeRules }`; plugins.js passes
 *   `reloadNativeRules: false` to re-validate custom plugin schemas without
 *   redundantly reloading native precache/stripper rules.
 * @returns The mutable root configuration object used internally by this module.
 */
export function loadConfig(opts = {}) {
  const reloadNativeRules = opts?.reloadNativeRules !== false;
  diagnostics = [];
  const origins = new Map();
  const mergedRoot = {};

  const mapName = String(reze.server.mapName || "").toLowerCase();
  const prefix = extractMapPrefix(mapName);

  // Merge one custom/<name>.json (or .local.json) file into
  // mergedRoot.custom.<baseName>.
  const mergeCustomConfig = (dir, fileName, baseName) => {
    if (FORBIDDEN_MERGE_KEYS.has(baseName)) return;
    const sourceFile = `${dir}/custom/${fileName}`;
    const obj = readJsonFile(sourceFile);
    if (!obj) return;
    if (!isPlainObject(mergedRoot.custom)) mergedRoot.custom = {};
    mergedRoot.custom[baseName] = deepMerge(
      isPlainObject(mergedRoot.custom[baseName]) ? mergedRoot.custom[baseName] : {},
      obj,
      origins,
      sourceFile,
      `custom.${baseName}`
    );
  };

  const listCustomFiles = (dir) => {
    if (typeof reze.server?.listDir !== "function") return [];
    return (reze.server.listDir(`${dir}/custom`) || [])
      .filter((name) => typeof name === "string" && SAFE_CUSTOM_CONFIG_RE.test(name))
      .sort();
  };

  // 1. Base core.json + named domain files + custom base configs across ALL
  //    candidate config directories (later dirs overlay earlier base layers)
  for (const dir of CONFIG_DIRS) {
    const coreObj = readJsonFile(`${dir}/core.json`);
    if (coreObj) {
      applyLayer(mergedRoot, coreObj, origins, `${dir}/core.json`);
    }

    for (const domain of DOMAINS) {
      const domObj = readJsonFile(`${dir}/${domain}.json`);
      if (domObj) {
        const sourceFile = `${dir}/${domain}.json`;
        mergedRoot[domain] = deepMerge(
          isPlainObject(mergedRoot[domain]) ? mergedRoot[domain] : {},
          domObj,
          origins,
          sourceFile,
          domain
        );
      }
    }

    // 1b. Custom plugin base configs: custom/<name>.json
    for (const fileName of listCustomFiles(dir)) {
      if (fileName.endsWith(".local.json")) continue;
      mergeCustomConfig(dir, fileName, fileName.slice(0, -".json".length));
    }
  }

  // 1c. Global *.local.json overlays across ALL config directories, applied
  //     after every base layer so base native configs never overwrite an
  //     AMXX-dir `*.local.json` override.
  for (const dir of CONFIG_DIRS) {
    // Core local overlay: core.local.json
    const coreLocalObj = readJsonFile(`${dir}/core.local.json`);
    if (coreLocalObj) {
      applyLayer(mergedRoot, coreLocalObj, origins, `${dir}/core.local.json`);
    }

    // Domain local overlays: <domain>.local.json
    for (const domain of DOMAINS) {
      const domLocalObj = readJsonFile(`${dir}/${domain}.local.json`);
      if (domLocalObj) {
        const sourceFile = `${dir}/${domain}.local.json`;
        mergedRoot[domain] = deepMerge(
          isPlainObject(mergedRoot[domain]) ? mergedRoot[domain] : {},
          domLocalObj,
          origins,
          sourceFile,
          domain
        );
      }
    }

    // Custom plugin local configs: custom/<name>.local.json
    for (const fileName of listCustomFiles(dir)) {
      if (!fileName.endsWith(".local.json")) continue;
      mergeCustomConfig(dir, fileName, fileName.slice(0, -".local.json".length));
    }
  }

  // 2. Prefix overrides: maps/prefixes/<prefix>.json and <prefix>_.json
  if (prefix) {
    for (const dir of CONFIG_DIRS) {
      const p1 = readJsonFile(`${dir}/maps/prefixes/${prefix}.json`);
      if (p1) {
        applyLayer(
          mergedRoot, p1, origins,
          `${dir}/maps/prefixes/${prefix}.json`
        );
      }

      const p2 = readJsonFile(`${dir}/maps/prefixes/${prefix}_.json`);
      if (p2) {
        applyLayer(
          mergedRoot, p2, origins,
          `${dir}/maps/prefixes/${prefix}_.json`
        );
      }
    }
  }

  // 3. Per-map base overrides: maps/<mapname>.json across every config directory
  if (mapName) {
    for (const dir of CONFIG_DIRS) {
      const mObj = readJsonFile(`${dir}/maps/${mapName}.json`);
      if (mObj) {
        applyLayer(mergedRoot, mObj, origins, `${dir}/maps/${mapName}.json`);
      }
    }

    // 3b. Server-local map overrides: maps/<mapname>.local.json — applied after
    //     every base map layer in every directory (local overrides win;
    //     *.local.json files are protected from deploy.sh --clean)
    for (const dir of CONFIG_DIRS) {
      const localObj = readJsonFile(`${dir}/maps/${mapName}.local.json`);
      if (localObj) {
        applyLayer(
          mergedRoot, localObj, origins,
          `${dir}/maps/${mapName}.local.json`
        );
      }
    }
  }

  const validation = validateEffectiveConfig(mergedRoot, origins);
  diagnostics.push(...validation.diagnostics);
  rootConfig = validation.config;
  for (const domain of DOMAINS) {
    domainConfigs[domain] = isPlainObject(rootConfig[domain])
      ? rootConfig[domain]
      : {};
  }
  for (const diagnostic of validation.diagnostics) {
    const origin = diagnostic.file ? ` in ${diagnostic.file}` : "";
    reze.server.error(`[ReZE Config] ${diagnostic.message}${origin}`);
  }
  loaded = true;
  if (revision === 0) revision = 1;

  if (reloadNativeRules) {
    try {
      reze.server?.reloadPrecacheRules?.();
    } catch (err) {
      reze.server?.error?.(`[ReZE Config] reloadPrecacheRules error: ${err}`);
    }

    try {
      reze.server?.reloadStripperRules?.();
    } catch (err) {
      reze.server?.error?.(`[ReZE Config] reloadStripperRules error: ${err}`);
    }
  }

  return rootConfig;
}

/**
 * Reload every configuration layer, advance the revision, and notify listeners.
 * Listener failures are logged without interrupting the remaining listeners.
 * @returns The new configuration revision.
 */
export function reloadConfig() {
  loadConfig();
  revision += 1;

  for (const fn of reloadListeners) {
    try {
      fn(revision);
    } catch (err) {
      reze.server.error(`[ReZE Config] Reload listener error: ${err}`);
    }
  }

  return revision;
}

function resolvePath(obj, dotPath) {
  if (!dotPath || typeof dotPath !== "string") {
    return { found: false, value: undefined };
  }
  const parts = dotPath.split(".");
  let cur = obj;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (
      cur === null ||
      typeof cur !== "object" ||
      FORBIDDEN_MERGE_KEYS.has(part) ||
      !Object.prototype.hasOwnProperty.call(cur, part)
    ) {
      return { found: false, value: undefined };
    }
    cur = cur[part];
  }
  return { found: true, value: cur };
}

/**
 * Test whether a dot-delimited path exists in the effective root config.
 * @param dotPath Path such as `economy.rewards.kill`.
 * @returns `true` when the path resolves, even when its value is undefined.
 */
export function has(dotPath) {
  if (!loaded) loadConfig();
  return resolvePath(rootConfig, dotPath).found;
}

/**
 * Read a dot-delimited config value, returning `fallback` when absent.
 * Object and array values are deep-cloned so callers cannot mutate cached config.
 */
export function get(dotPath, fallback = undefined) {
  if (!loaded) loadConfig();
  const res = resolvePath(rootConfig, dotPath);
  if (!res.found || res.value === undefined) {
    return fallback;
  }
  if (typeof res.value === "object" && res.value !== null) {
    return deepClone(res.value);
  }
  return res.value;
}

/**
 * Return a deep-cloned named domain (`classes`, `weapons`, `items`, `rpg`,
 * `bots`, `precache`, `stripper`, `retention`, or `nextclient`); `core` returns
 * the entire root, and unknown domains return `{}`.
 */
export function getDomain(domain) {
  if (!loaded) loadConfig();
  const key = String(domain || "").toLowerCase();
  if (key === "core") {
    return deepClone(rootConfig);
  }
  if (FORBIDDEN_MERGE_KEYS.has(key)) {
    return {};
  }
  if (Object.prototype.hasOwnProperty.call(domainConfigs, key)) {
    return deepClone(domainConfigs[key]);
  }
  const res = resolvePath(rootConfig, key);
  return res.found ? deepClone(res.value) : {};
}

/**
 * Return the current configuration revision, loading config first if needed.
 */
export function getRevision() {
  if (!loaded) loadConfig();
  return revision;
}

/**
 * Return diagnostics produced while loading and validating the current
 * effective configuration. Returned entries are safe for callers to retain.
 */
export function getDiagnostics() {
  if (!loaded) loadConfig();
  return diagnostics.map((diagnostic) => ({ ...diagnostic }));
}

// Typed getters with type-checked fallback (parity with AMXX reze_cfg_get_int/float/bool/string:
// a value of the wrong JSON type falls back to the default instead of being coerced)
/**
 * Read a finite numeric config value as a truncated integer.
 * @returns `fallback` unless the stored value is a number.
 */
export function getInt(dotPath, fallback = 0) {
  const v = get(dotPath, undefined);
  return typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : fallback;
}

/**
 * Read a finite numeric config value as a float without coercing other JSON types.
 */
export function getFloat(dotPath, fallback = 0.0) {
  const v = get(dotPath, undefined);
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/**
 * Read a boolean config value without coercing strings or numbers.
 */
export function getBool(dotPath, fallback = false) {
  const v = get(dotPath, undefined);
  return typeof v === "boolean" ? v : fallback;
}

/**
 * Read a string config value without coercing other JSON types.
 */
export function getString(dotPath, fallback = "") {
  const v = get(dotPath, undefined);
  return typeof v === "string" ? v : fallback;
}

/**
 * Register a callback invoked with the new revision after each reload.
 * @returns An idempotent unsubscribe function; invalid callbacks return a no-op.
 */
export function onReload(fn) {
  if (typeof fn !== "function") return () => {};
  reloadListeners.add(fn);
  return () => {
    reloadListeners.delete(fn);
  };
}

/**
 * Register a validation schema for a custom config namespace (typically under `custom.<namespace>`).
 * Returns an idempotent unregister callback.
 */
export function registerSchema(namespace, rule) {
  return registerConfigSchema(namespace, rule);
}

/**
 * Unregister a previously registered custom config schema by namespace.
 */
export function unregisterSchema(namespace) {
  return unregisterConfigSchema(namespace);
}
