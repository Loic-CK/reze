const SAFE_EXT_NS_RE = /^[a-zA-Z0-9_-]{1,48}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const registeredExtensions = new Map();

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function cloneSafe(v) {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(cloneSafe);
  const out = {};
  for (const k of Object.keys(v)) {
    if (!FORBIDDEN_KEYS.has(k)) out[k] = cloneSafe(v[k]);
  }
  return out;
}

function mergeMissing(target, defaults) {
  if (!isPlainObject(defaults)) return target;
  const out = isPlainObject(target) ? target : {};
  for (const k of Object.keys(defaults)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    if (!(k in out)) {
      out[k] = cloneSafe(defaults[k]);
    } else if (isPlainObject(out[k]) && isPlainObject(defaults[k])) {
      mergeMissing(out[k], defaults[k]);
    }
  }
  return out;
}

/**
 * Register a persistent profile extension namespace under `profile.extensions[namespace]`.
 * Returns an idempotent `unregister()` callback.
 */
export function registerExtension(namespace, defaults = {}, options = {}) {
  const ns = String(namespace || "").trim();
  if (!SAFE_EXT_NS_RE.test(ns) || FORBIDDEN_KEYS.has(ns)) {
    throw new TypeError(`Profile extension namespace '${ns}' must match ${SAFE_EXT_NS_RE}`);
  }
  if (!isPlainObject(defaults)) {
    throw new TypeError(`Profile extension '${ns}' defaults must be a plain object`);
  }

  const entry = {
    namespace: ns,
    defaults: cloneSafe(defaults),
    merge: typeof options?.merge === "function" ? options.merge : null,
  };
  registeredExtensions.set(ns, entry);
  return () => {
    if (registeredExtensions.get(ns) === entry) {
      registeredExtensions.delete(ns);
    }
  };
}

/**
 * Populate default keys for all currently registered extensions without
 * overwriting existing values or stripping unregistered extension data from disk.
 */
export function applyExtensionDefaults(profile) {
  if (!isPlainObject(profile)) return profile;
  if (!isPlainObject(profile.extensions)) {
    profile.extensions = {};
  }
  for (const [ns, entry] of registeredExtensions.entries()) {
    if (FORBIDDEN_KEYS.has(ns)) continue;
    profile.extensions[ns] = mergeMissing(profile.extensions[ns], entry.defaults);
  }
  return profile;
}

/**
 * Merge `sourceProfile.extensions` into `targetProfile.extensions`, using any
 * custom per-extension `merge(targetVal, sourceVal)` hook when registered.
 */
export function mergeProfileExtensions(targetProfile, sourceProfile) {
  if (!isPlainObject(targetProfile) || !isPlainObject(sourceProfile)) return;
  if (!isPlainObject(targetProfile.extensions)) targetProfile.extensions = {};
  if (!isPlainObject(sourceProfile.extensions)) return;

  for (const [ns, srcVal] of Object.entries(sourceProfile.extensions)) {
    if (FORBIDDEN_KEYS.has(ns)) continue;
    const ext = registeredExtensions.get(ns);
    if (ext && typeof ext.merge === "function") {
      targetProfile.extensions[ns] = ext.merge(targetProfile.extensions[ns], cloneSafe(srcVal));
    } else if (!(ns in targetProfile.extensions)) {
      targetProfile.extensions[ns] = cloneSafe(srcVal);
    } else if (isPlainObject(targetProfile.extensions[ns]) && isPlainObject(srcVal)) {
      mergeMissing(targetProfile.extensions[ns], srcVal);
    }
  }
}

export function getExtensionData(profile, namespace) {
  if (!isPlainObject(profile)) return null;
  const ns = String(namespace || "").trim();
  if (!SAFE_EXT_NS_RE.test(ns) || FORBIDDEN_KEYS.has(ns)) return null;
  if (!isPlainObject(profile.extensions)) profile.extensions = {};

  const ext = registeredExtensions.get(ns);
  if (ext) {
    profile.extensions[ns] = mergeMissing(profile.extensions[ns], ext.defaults);
  } else if (!(ns in profile.extensions)) {
    return null;
  }
  return profile.extensions[ns];
}

export function setExtensionData(profile, namespace, value, markDirtyFn = null) {
  if (!isPlainObject(profile)) return false;
  const ns = String(namespace || "").trim();
  if (!SAFE_EXT_NS_RE.test(ns) || FORBIDDEN_KEYS.has(ns)) return false;
  if (!isPlainObject(profile.extensions)) profile.extensions = {};
  profile.extensions[ns] = cloneSafe(value);
  if (typeof markDirtyFn === "function" && profile.profileId) {
    markDirtyFn(profile.profileId);
  }
  return true;
}

export function updateExtensionData(profile, namespace, updaterOrPatch, markDirtyFn = null) {
  if (!isPlainObject(profile)) return null;
  const ns = String(namespace || "").trim();
  if (!SAFE_EXT_NS_RE.test(ns) || FORBIDDEN_KEYS.has(ns)) return null;
  const current = getExtensionData(profile, ns) ?? {};
  const next =
    typeof updaterOrPatch === "function"
      ? updaterOrPatch(cloneSafe(current))
      : isPlainObject(current) && isPlainObject(updaterOrPatch)
        ? { ...current, ...cloneSafe(updaterOrPatch) }
        : cloneSafe(updaterOrPatch);
  setExtensionData(profile, ns, next, markDirtyFn);
  return profile.extensions[ns];
}

export function clearRegisteredExtensions() {
  registeredExtensions.clear();
}
