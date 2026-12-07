/**
 * ReZE Native — Stripper Admin & Authoring Tools (`addons/stripper.js`)
 *
 * Provides BSP entity inspection, Stripper rule snippet generation (`filter` /
 * `modify`), native rule/patch telemetry (`getStripperStats`), and unified
 * admin/RCON console commands (`reze_stripper_status`, `reze_stripper_inspect`,
 * `reze_stripper_export`).
 */

import * as reze from "reze";
import * as commands from "../core/commands.js";
import { toVec3 } from "../core/utils.js";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const INSPECT_FIELDS = ["classname", "targetname", "target", "model", "message"];
const MODIFY_STRUCTURED_KEYS = new Set(["match", "replace", "delete", "insert"]);

let initialized = false;
let unsubCmds = [];

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getEntityField(entity, key) {
  if (!entity || typeof entity !== "object") return "";
  const direct = entity[key];
  if (direct !== undefined && direct !== null && String(direct) !== "") {
    return String(direct);
  }
  const fromProps = entity.props?.[key];
  if (fromProps !== undefined && fromProps !== null && String(fromProps) !== "") {
    return String(fromProps);
  }
  return "";
}

function formatNumber(val, fallback = 0) {
  if (val === undefined || val === null || val === "") return String(fallback);
  const n = Number(val);
  if (!Number.isFinite(n)) return String(val);
  const rounded = Math.round(n * 100) / 100;
  return rounded === 0 ? "0" : String(rounded);
}

function formatOriginValue(entity) {
  if (!entity || typeof entity !== "object") return "";
  const rawPropOrigin = entity.props?.origin;
  if (typeof rawPropOrigin === "string" && rawPropOrigin.trim() !== "") {
    return rawPropOrigin.trim();
  }
  if (typeof entity.origin === "string" && entity.origin.trim() !== "") {
    return entity.origin.trim();
  }
  const v = toVec3(entity.origin);
  if (!v) return "";
  return `${formatNumber(v.x)} ${formatNumber(v.y)} ${formatNumber(v.z)}`;
}

function compileEntityMatcher(query) {
  const trimmed = String(query ?? "").trim();
  if (!trimmed) return () => true;
  if (trimmed.includes("*")) {
    const escaped = trimmed.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    const regex = new RegExp(`^${escaped}$`, "i");
    return (value) => regex.test(value);
  }
  const needle = trimmed.toLowerCase();
  return (value) => value.toLowerCase().includes(needle);
}

function toStringRecord(source) {
  const out = {};
  if (!isPlainObject(source)) return out;
  for (const [key, value] of Object.entries(source)) {
    if (FORBIDDEN_KEYS.has(key) || value === undefined || value === null) continue;
    out[key] = String(value);
  }
  return out;
}

function buildEntityMatcher(entity) {
  const match = {};
  if (!entity || typeof entity !== "object") return match;

  const classname = getEntityField(entity, "classname");
  if (classname) match.classname = classname;

  const targetname = getEntityField(entity, "targetname");
  if (targetname) {
    match.targetname = targetname;
    return match;
  }

  const model = getEntityField(entity, "model");
  if (model) match.model = model;

  const hasPropOrigin =
    isPlainObject(entity.props) && Object.prototype.hasOwnProperty.call(entity.props, "origin");
  const originVec = toVec3(entity.origin);
  const isNonZeroOrigin = Boolean(
    originVec && (originVec.x !== 0 || originVec.y !== 0 || originVec.z !== 0)
  );
  const originStr = formatOriginValue(entity);

  // Brush entities in GoldSrc BSPs omit "origin" in props (defaulting to 0,0,0);
  // include formatted origin when present in props, non-zero, or lacking a model.
  if (originStr && (hasPropOrigin || isNonZeroOrigin || !model)) {
    match.origin = originStr;
  }

  return match;
}

function toSafeCount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
}

/**
 * Return native Stripper rule and patch counters with a safe fallback when
 * running against mocks or older engine binaries.
 */
export function getStripperStats() {
  const fallback = {
    enabled: true,
    patched: false,
    mapName: String(reze.server?.mapName || ""),
    filterRules: 0,
    modifyRules: 0,
    addRules: 0,
    filteredCount: 0,
    modifiedCount: 0,
    addedCount: 0,
  };
  if (typeof reze.server?.stripperStats !== "function") {
    return fallback;
  }
  const raw = reze.server.stripperStats();
  if (!isPlainObject(raw)) {
    return fallback;
  }
  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : fallback.enabled,
    patched: raw.patched !== undefined ? Boolean(raw.patched) : fallback.patched,
    mapName: raw.mapName !== undefined ? String(raw.mapName || "") : fallback.mapName,
    filterRules: toSafeCount(raw.filterRules),
    modifyRules: toSafeCount(raw.modifyRules),
    addRules: toSafeCount(raw.addRules),
    filteredCount: toSafeCount(raw.filteredCount),
    modifiedCount: toSafeCount(raw.modifiedCount),
    addedCount: toSafeCount(raw.addedCount),
  };
}

/**
 * Query parsed BSP entities by case-insensitive substring or `*` wildcard across
 * `classname`, `targetname`, `target`, `model`, and `message`.
 */
export function inspectEntities(query = "", limit = 25) {
  let maxResults = 25;
  if (limit === Infinity) {
    maxResults = Infinity;
  } else if (limit !== undefined && limit !== null) {
    const num = Number(limit);
    if (Number.isFinite(num)) {
      maxResults = Math.max(0, Math.trunc(num));
    }
  }
  if (maxResults === 0) return [];

  const entities = reze.bsp?.getMapData?.()?.entities;
  if (!Array.isArray(entities) || entities.length === 0) return [];

  const trimmed = String(query ?? "").trim();
  if (!trimmed) return entities.slice(0, maxResults);

  const matches = compileEntityMatcher(trimmed);
  const out = [];
  for (const ent of entities) {
    if (!ent || typeof ent !== "object") continue;
    if (!INSPECT_FIELDS.some((field) => matches(getEntityField(ent, field)))) continue;
    out.push(ent);
    if (out.length >= maxResults) break;
  }
  return out;
}

/**
 * Build a Stripper `{ filter: [matcher] }` snippet targeting `classname` plus
 * `targetname`, or `model` and formatted `origin`.
 */
export function buildFilterSnippet(entity) {
  return {
    filter: [buildEntityMatcher(entity)],
  };
}

/**
 * Build a Stripper `{ modify: [{ match, replace, delete, insert }] }` snippet
 * ready to paste under `"stripper"` in `configs/reze/maps/<map>.json`.
 */
export function buildModifySnippet(entity, overrides = {}) {
  const opts = isPlainObject(overrides) ? overrides : {};
  const baseMatch = buildEntityMatcher(entity);
  const match = isPlainObject(opts.match)
    ? { ...baseMatch, ...toStringRecord(opts.match) }
    : baseMatch;

  const flatReplace = {};
  for (const [key, value] of Object.entries(opts)) {
    if (MODIFY_STRUCTURED_KEYS.has(key) || FORBIDDEN_KEYS.has(key)) continue;
    if (value !== undefined && value !== null) {
      flatReplace[key] = String(value);
    }
  }

  const replace = isPlainObject(opts.replace)
    ? { ...flatReplace, ...toStringRecord(opts.replace) }
    : flatReplace;

  const del = Array.isArray(opts.delete)
    ? opts.delete.map((v) => String(v ?? "").trim()).filter(Boolean)
    : [];

  const insert = isPlainObject(opts.insert) ? toStringRecord(opts.insert) : {};

  return {
    modify: [
      {
        match,
        replace,
        delete: del,
        insert,
      },
    ],
  };
}

function handleStripperStatus({ reply }) {
  const st = getStripperStats();
  const mapName = st.mapName || reze.server?.mapName || "(unknown)";
  reply("=============== ReZE Stripper Status ===============");
  reply(`Status       : ${st.enabled ? "ENABLED" : "DISABLED"} | Patched: ${st.patched ? "YES" : "NO"}`);
  reply(`Map          : ${mapName}`);
  reply(`Rules        : filter=${st.filterRules} modify=${st.modifyRules} add=${st.addRules}`);
  reply(`Applied      : filtered=${st.filteredCount} modified=${st.modifiedCount} added=${st.addedCount}`);
  reply("====================================================");
}

function handleStripperInspect({ args, reply }) {
  const argList = Array.isArray(args) ? args : [];
  let limit = 25;
  let queryParts = argList;
  if (argList.length >= 2 && /^\d+$/.test(String(argList[argList.length - 1]).trim())) {
    limit = Math.max(1, Math.min(200, Number(argList[argList.length - 1])));
    queryParts = argList.slice(0, -1);
  }
  const query = queryParts.map((a) => String(a ?? "")).join(" ").trim();
  const matches = inspectEntities(query, limit);
  const mapName = reze.server?.mapName || "(unknown)";

  reply(`=== ReZE Stripper Inspect: ${mapName} (query='${query || "*"}', matched=${matches.length}) ===`);
  if (matches.length === 0) {
    reply("  (no matching BSP entities)");
    return;
  }

  for (let i = 0; i < matches.length; i++) {
    const ent = matches[i];
    const idx = Number.isFinite(Number(ent.bspIndex)) ? Number(ent.bspIndex) : i;
    const cls = getEntityField(ent, "classname") || "-";
    const tn = getEntityField(ent, "targetname") || "-";
    const tgt = getEntityField(ent, "target") || "-";
    const mdl = getEntityField(ent, "model") || "-";
    const delay = formatNumber(ent.delay ?? ent.props?.delay);
    const wait = formatNumber(ent.wait ?? ent.props?.wait);
    const origin = formatOriginValue(ent) || "0 0 0";
    let line = `  #${idx} ${cls} targetname=${tn} target=${tgt} model=${mdl} delay=${delay} wait=${wait} origin="${origin}"`;
    if (ent.hasBrushBounds && ent.centroid) {
      const centroidStr = formatOriginValue({ origin: ent.centroid });
      if (centroidStr) line += ` centroid="${centroidStr}"`;
    }
    reply(line);
  }
}

function handleStripperExport({ args, reply }) {
  const argList = Array.isArray(args) ? args : [];
  const mode = String(argList[0] ?? "").trim().toLowerCase();
  const query = argList.slice(1).map((a) => String(a ?? "")).join(" ").trim();

  if ((mode !== "filter" && mode !== "modify") || !query) {
    reply("Usage: reze_stripper_export <filter|modify> <query>");
    return;
  }

  const matches = inspectEntities(query, 1);
  if (matches.length === 0) {
    reply(`[ReZE Stripper] No BSP entity matched query '${query}'.`);
    return;
  }

  const snippet =
    mode === "filter" ? buildFilterSnippet(matches[0]) : buildModifySnippet(matches[0]);
  for (const line of JSON.stringify(snippet, null, 2).split("\n")) {
    reply(line);
  }
}

/** Register Stripper admin/RCON commands (`reze_stripper_*`). */
export function initStripper() {
  if (initialized) return;
  initialized = true;

  try {
    unsubCmds = [
      commands.registerCommand({
        id: "reze_stripper_status",
        console: ["reze_stripper_status"],
        server: ["reze_stripper_status"],
        adminOnly: true,
        description: "Show Stripper status, rule counts, and active-map patch counts",
        helpCategory: "custom",
        handler: handleStripperStatus,
      }),
      commands.registerCommand({
        id: "reze_stripper_inspect",
        console: ["reze_stripper_inspect"],
        server: ["reze_stripper_inspect"],
        adminOnly: true,
        usage: "reze_stripper_inspect [query] [limit]",
        description: "List BSP entities matching classname, targetname, target, model, or message",
        helpCategory: "custom",
        handler: handleStripperInspect,
      }),
      commands.registerCommand({
        id: "reze_stripper_export",
        console: ["reze_stripper_export"],
        server: ["reze_stripper_export"],
        adminOnly: true,
        usage: "reze_stripper_export <filter|modify> <query>",
        description: "Export a copy-pasteable Stripper JSON snippet for the first matching BSP entity",
        helpCategory: "custom",
        handler: handleStripperExport,
      }),
    ];
  } catch (err) {
    cleanupStripper();
    throw err;
  }
}

/** Unregister Stripper commands during lifecycle cleanup or hot-reload. */
export function cleanupStripper() {
  for (const unsub of unsubCmds) {
    if (typeof unsub === "function") unsub();
  }
  unsubCmds = [];
  initialized = false;
}
