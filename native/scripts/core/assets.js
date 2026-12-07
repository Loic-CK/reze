/**
 * ReZE Native — GoldSrc-Safe Asset Precaching Helper (`core/assets.js`)
 *
 * Wraps `reze.server.precacheModel/Sound/Generic` with fallback resolution,
 * mid-map late-precache deferral tracking (resolved automatically on next
 * `map_start`), and `reze_precache_status` diagnostics.
 */

import * as reze from "reze";
import * as commands from "./commands.js";

let initialized = false;
const declaredModels = new Map();
const declaredSounds = new Map();
const declaredGeneric = new Set();
const pendingAssets = new Map();

let unsubMapStart = null;
let unsubStatusCmd = null;

function isPrecacheOpenSafe() {
  if (typeof reze.server?.isPrecacheOpen === "function") {
    return Boolean(reze.server.isPrecacheOpen());
  }
  return true;
}

function resolveWithFallback(path, fallback) {
  const target = String(path || "").trim();
  const fb = String(fallback || "").trim();
  if (!target && !fb) return { chosen: "", usedFallback: false };
  if (!target && fb) return { chosen: fb, usedFallback: true };
  if (fb && typeof reze.server?.fileExists === "function" && !reze.server.fileExists(target)) {
    return { chosen: fb, usedFallback: true };
  }
  return { chosen: target, usedFallback: false };
}

function normalizeEntry(entry) {
  if (typeof entry === "string") {
    return { path: entry.trim(), fallback: "" };
  }
  if (entry && typeof entry === "object") {
    return {
      path: String(entry.path || "").trim(),
      fallback: String(entry.fallback || "").trim(),
    };
  }
  return { path: "", fallback: "" };
}

/**
 * Safely precache a model or sprite, using `fallback` when `path` is missing on
 * disk and deferring cleanly if the map's precache window is already closed.
 */
export function precacheModel(path, fallback = "") {
  const { path: normPath, fallback: normFb } = normalizeEntry({ path, fallback });
  if (normPath) declaredModels.set(normPath, { path: normPath, fallback: normFb });

  const { chosen, usedFallback } = resolveWithFallback(normPath, normFb);
  if (!chosen) return { index: 0, path: "", deferred: false, usedFallback: false };

  const index = Number(reze.server?.precacheModel?.(chosen)) || 0;
  const key = `model:${chosen}`;
  if (index > 0) {
    pendingAssets.delete(key);
    return { index, path: chosen, deferred: false, usedFallback };
  }
  if (!isPrecacheOpenSafe()) {
    pendingAssets.set(key, { kind: "model", path: chosen, fallback: normFb });
    return { index: 0, path: chosen, deferred: true, usedFallback };
  }
  return { index: 0, path: chosen, deferred: false, usedFallback };
}

/**
 * Safely precache a `.wav` sound, using `fallback` when `path` is missing on
 * disk and deferring cleanly if the map's precache window is already closed.
 */
export function precacheSound(path, fallback = "") {
  const { path: normPath, fallback: normFb } = normalizeEntry({ path, fallback });
  if (normPath) declaredSounds.set(normPath, { path: normPath, fallback: normFb });

  const { chosen, usedFallback } = resolveWithFallback(normPath, normFb);
  if (!chosen) return { index: 0, path: "", deferred: false, usedFallback: false };

  const index = Number(reze.server?.precacheSound?.(chosen)) || 0;
  const key = `sound:${chosen}`;
  if (index > 0) {
    pendingAssets.delete(key);
    return { index, path: chosen, deferred: false, usedFallback };
  }
  if (!isPrecacheOpenSafe()) {
    pendingAssets.set(key, { kind: "sound", path: chosen, fallback: normFb });
    return { index: 0, path: chosen, deferred: true, usedFallback };
  }
  return { index: 0, path: chosen, deferred: false, usedFallback };
}

/**
 * Safely precache a generic asset (e.g. `.mp3`, `.tga`, skybox), deferring
 * cleanly if the map's precache window is already closed.
 */
export function precacheGeneric(path) {
  const target = String(path || "").trim();
  if (!target) return { index: 0, path: "", deferred: false };
  declaredGeneric.add(target);

  const index =
    typeof reze.server?.precacheGeneric === "function"
      ? Number(reze.server.precacheGeneric(target)) || 0
      : 0;
  const key = `generic:${target}`;
  if (index > 0) {
    pendingAssets.delete(key);
    return { index, path: target, deferred: false };
  }
  if (!isPrecacheOpenSafe()) {
    pendingAssets.set(key, { kind: "generic", path: target, fallback: "" });
    return { index: 0, path: target, deferred: true };
  }
  return { index: 0, path: target, deferred: false };
}

/**
 * Declare and precache a batch of `{ models, sounds, generic }` assets and
 * remember them across future `map_start` transitions.
 */
export function declareAssets(manifest = {}) {
  const models = [];
  const sounds = [];
  const generic = [];
  const deferred = [];

  for (const raw of Array.isArray(manifest.models) ? manifest.models : []) {
    const entry = normalizeEntry(raw);
    const res = precacheModel(entry.path, entry.fallback);
    models.push(res);
    if (res.deferred) deferred.push({ kind: "model", ...res });
  }
  for (const raw of Array.isArray(manifest.sounds) ? manifest.sounds : []) {
    const entry = normalizeEntry(raw);
    const res = precacheSound(entry.path, entry.fallback);
    sounds.push(res);
    if (res.deferred) deferred.push({ kind: "sound", ...res });
  }
  for (const raw of Array.isArray(manifest.generic) ? manifest.generic : []) {
    const res = precacheGeneric(typeof raw === "string" ? raw : raw?.path);
    generic.push(res);
    if (res.deferred) deferred.push({ kind: "generic", ...res });
  }

  return { models, sounds, generic, deferred };
}

/** Return native GoldSrc precache budget statistics. */
export function getPrecacheStats() {
  if (typeof reze.server?.precacheStats === "function") {
    return reze.server.precacheStats();
  }
  return {
    open: isPrecacheOpenSafe(),
    models: declaredModels.size,
    sounds: declaredSounds.size,
    generic: declaredGeneric.size,
    maxModels: 512,
    maxSounds: 512,
    maxGeneric: 512,
    lateBlocked: 0,
    engineModels: declaredModels.size,
    engineSounds: declaredSounds.size,
    engineGeneric: declaredGeneric.size,
    unprecacherEnabled: false,
    unprecacherRules: 0,
    blockedModels: 0,
    blockedSounds: 0,
    blockedGeneric: 0,
    replacedModels: 0,
    replacedSounds: 0,
    replacedGeneric: 0,
  };
}

/** Return any assets deferred until the next map change. */
export function getPendingAssets() {
  return [...pendingAssets.values()].map((entry) => ({ ...entry }));
}

function reprecacheDeclared() {
  for (const entry of declaredModels.values()) {
    precacheModel(entry.path, entry.fallback);
  }
  for (const entry of declaredSounds.values()) {
    precacheSound(entry.path, entry.fallback);
  }
  for (const path of declaredGeneric) {
    precacheGeneric(path);
  }
}

/** Initialize `map_start` asset re-precaching and `reze_precache_status`. */
export function initAssets() {
  if (initialized) return;
  initialized = true;

  unsubMapStart = reze.on("map_start", reprecacheDeclared);
  unsubStatusCmd = commands.registerCommand({
    id: "reze_precache_status",
    console: ["reze_precache_status"],
    server: ["reze_precache_status"],
    adminOnly: true,
    description: "Show GoldSrc precache budget usage and deferred assets",
    helpCategory: "custom",
    handler({ reply }) {
      const st = getPrecacheStats() || {};
      const pending = getPendingAssets();
      const maxModels = st.maxModels ?? 512;
      const maxSounds = st.maxSounds ?? 512;
      const maxGeneric = st.maxGeneric ?? 512;
      const hasEngineTotals =
        Number.isFinite(st.engineModels) ||
        Number.isFinite(st.engineSounds) ||
        Number.isFinite(st.engineGeneric);
      const hasUnprecacher =
        typeof st.unprecacherEnabled === "boolean" ||
        Number.isFinite(st.unprecacherRules) ||
        Number.isFinite(st.blockedModels) ||
        Number.isFinite(st.blockedSounds) ||
        Number.isFinite(st.blockedGeneric) ||
        Number.isFinite(st.replacedModels) ||
        Number.isFinite(st.replacedSounds) ||
        Number.isFinite(st.replacedGeneric);

      reply("=============== ReZE Precache Status ===============");
      reply(`Window       : ${st.open ? "OPEN" : "CLOSED (map active)"}`);
      reply(
        `Budget       : models=${st.models ?? 0}/${maxModels} sounds=${st.sounds ?? 0}/${maxSounds} generic=${st.generic ?? 0}/${maxGeneric}`
      );
      if (hasEngineTotals) {
        const engModels = Number.isFinite(st.engineModels) ? st.engineModels : 0;
        const engSounds = Number.isFinite(st.engineSounds) ? st.engineSounds : 0;
        const engGeneric = Number.isFinite(st.engineGeneric) ? st.engineGeneric : 0;
        reply(
          `Engine Total : models=${engModels}/${maxModels} sounds=${engSounds}/${maxSounds} generic=${engGeneric}/${maxGeneric}`
        );
      }
      if (hasUnprecacher) {
        const status = st.unprecacherEnabled ? "ON" : "OFF";
        const rules = Number.isFinite(st.unprecacherRules) ? st.unprecacherRules : 0;
        const bm = Number.isFinite(st.blockedModels) ? st.blockedModels : 0;
        const bs = Number.isFinite(st.blockedSounds) ? st.blockedSounds : 0;
        const bg = Number.isFinite(st.blockedGeneric) ? st.blockedGeneric : 0;
        const rm = Number.isFinite(st.replacedModels) ? st.replacedModels : 0;
        const rs = Number.isFinite(st.replacedSounds) ? st.replacedSounds : 0;
        const rg = Number.isFinite(st.replacedGeneric) ? st.replacedGeneric : 0;
        reply(
          `Unprecacher  : ${status} (rules=${rules}) | blocked: m=${bm} s=${bs} g=${bg} | replaced: m=${rm} s=${rs} g=${rg}`
        );
      }
      reply(`Late blocked : ${st.lateBlocked ?? 0} | Pending next map: ${pending.length}`);
      for (const item of pending) {
        reply(`  [deferred ${item.kind}] ${item.path}`);
      }
      reply("====================================================");
    },
  });
}

/** Tear down `assets` listeners and clear per-context declarations. */
export function cleanupAssets() {
  if (typeof unsubMapStart === "function") unsubMapStart();
  if (typeof unsubStatusCmd === "function") unsubStatusCmd();
  unsubMapStart = null;
  unsubStatusCmd = null;
  declaredModels.clear();
  declaredSounds.clear();
  declaredGeneric.clear();
  pendingAssets.clear();
  initialized = false;
}
