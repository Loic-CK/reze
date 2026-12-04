/**
 * ReZE Native — Cascading JSON Configuration Engine (`core/config.js`)
 *
 * Layer merge order (objects deep-merge; arrays & primitives replace):
 *   1. core.json + named domain files (classes.json, weapons.json, items.json, optional shop.json)
 *   2. maps/prefixes/<prefix>.json & maps/prefixes/<prefix>_.json (e.g. ze.json / ze_.json)
 *   3. maps/<mapname>.json
 *   4. maps/<mapname>.local.json — server-local overrides, win over every other layer
 *      (protected from `scripts/deploy.sh --clean`; never commit these)
 *
 * Config directories (CONFIG_DIRS below) are searched in order and later dirs overlay
 * earlier ones at every layer: `addons/amxmodx/configs/reze/` first (AMXX coexistence),
 * then `addons/reze/configs/` (native standalone). The dual-dir loading is kept on
 * purpose so both AMXX-deployed configs and native-only configs work seamlessly.
 */

import * as reze from "reze";

const CONFIG_DIRS = [
  "addons/amxmodx/configs/reze",
  "addons/reze/configs",
];

const DOMAINS = ["classes", "weapons", "items", "rpg", "bots"];

let rootConfig = {};
let domainConfigs = {
  classes: {},
  weapons: {},
  items: {},
  rpg: {},
  bots: {},
};
let revision = 0;
let loaded = false;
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

function deepMerge(target, source) {
  if (!isPlainObject(source)) return target;
  const out = isPlainObject(target) ? target : {};
  for (const key of Object.keys(source)) {
    if (FORBIDDEN_MERGE_KEYS.has(key)) continue;
    const srcVal = source[key];
    if (isPlainObject(srcVal) && isPlainObject(out[key])) {
      out[key] = deepMerge(out[key], srcVal);
    } else {
      out[key] = deepClone(srcVal);
    }
  }
  return out;
}

function readJsonFile(relPath) {
  if (!reze.server.fileExists(relPath)) return null;
  const raw = reze.server.readFile(relPath);
  if (raw === null || raw.trim() === "") return null;
  try {
    return JSON.parse(raw);
  } catch (err) {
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

function applyLayer(mergedRoot, mergedDomains, obj) {
  if (!isPlainObject(obj)) return;
  deepMerge(mergedRoot, obj);
  for (const domain of DOMAINS) {
    if (isPlainObject(obj[domain])) {
      mergedDomains[domain] = deepMerge(mergedDomains[domain], obj[domain]);
    }
  }
}

/**
 * Rebuild the effective configuration from base, domain, prefix, map, and
 * map-local layers. Publishes the merged root and refreshes domain caches.
 * @returns The mutable root configuration object used internally by this module.
 */
export function loadConfig() {
  const mergedRoot = {};
  const mergedDomains = {
    classes: {},
    weapons: {},
    items: {},
    rpg: {},
    bots: {},
  };

  const mapName = String(reze.server.mapName || "").toLowerCase();
  const prefix = extractMapPrefix(mapName);

  // 1. Base core.json + named domain files across candidate config directories
  for (const dir of CONFIG_DIRS) {
    const coreObj = readJsonFile(`${dir}/core.json`);
    if (coreObj) {
      applyLayer(mergedRoot, mergedDomains, coreObj);
    }

    for (const domain of DOMAINS) {
      const domObj = readJsonFile(`${dir}/${domain}.json`);
      if (domObj) {
        if (isPlainObject(domObj)) {
          mergedDomains[domain] = deepMerge(mergedDomains[domain], domObj);
          mergedRoot[domain] = deepMerge(
            isPlainObject(mergedRoot[domain]) ? mergedRoot[domain] : {},
            domObj
          );
        } else {
          mergedDomains[domain] = deepClone(domObj);
          mergedRoot[domain] = deepClone(domObj);
        }
      }
    }
  }

  // 2. Prefix overrides: maps/prefixes/<prefix>.json and <prefix>_.json
  if (prefix) {
    for (const dir of CONFIG_DIRS) {
      const p1 = readJsonFile(`${dir}/maps/prefixes/${prefix}.json`);
      if (p1) applyLayer(mergedRoot, mergedDomains, p1);

      const p2 = readJsonFile(`${dir}/maps/prefixes/${prefix}_.json`);
      if (p2) applyLayer(mergedRoot, mergedDomains, p2);
    }
  }

  // 3. Per-map overrides: maps/<mapname>.json, then server-local maps/<mapname>.local.json
  //    (local overrides win; *.local.json files are protected from deploy.sh --clean)
  if (mapName) {
    for (const dir of CONFIG_DIRS) {
      const mObj = readJsonFile(`${dir}/maps/${mapName}.json`);
      if (mObj) applyLayer(mergedRoot, mergedDomains, mObj);

      const localObj = readJsonFile(`${dir}/maps/${mapName}.local.json`);
      if (localObj) applyLayer(mergedRoot, mergedDomains, localObj);
    }
  }

  rootConfig = mergedRoot;
  domainConfigs = mergedDomains;
  loaded = true;
  if (revision === 0) revision = 1;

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
    if (cur === null || typeof cur !== "object" || !(parts[i] in cur)) {
      return { found: false, value: undefined };
    }
    cur = cur[parts[i]];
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
 * Return a deep-cloned named domain (`classes`, `weapons`, `items`, `rpg`, or
 * `bots`); `core` returns the entire root, and unknown domains return `{}`.
 */
export function getDomain(domain) {
  if (!loaded) loadConfig();
  const key = String(domain || "").toLowerCase();
  if (key === "core") {
    return deepClone(rootConfig);
  }
  if (key in domainConfigs) {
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
