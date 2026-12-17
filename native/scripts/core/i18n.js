/**
 * ReZE Native — Multi-Language JSON i18n Core & `/lang` Selector (`core/i18n.js`)
 *
 * Loads flat or 2-level nested JSON catalogs from `addons/reze/configs/lang/<lang>.json`
 * (with AMXX fallback and `<lang>.local.json` overrides), enforces `FORBIDDEN_KEYS`
 * prototype-pollution guards, hot-reloads on `reze_reload`, persists `profile.lang`,
 * and provides `/lang [code]` + interactive language selector menu.
 */

import * as reze from "reze";
import * as cfg from "./config.js";
import { FORBIDDEN_KEYS, isPlainObject, isValidPlayerId, stripQuotes } from "./utils.js";

const DEFAULT_ENABLED_LANGS = Object.freeze(["en", "es", "pt", "tr", "ro", "fr"]);
const LANG_CODE_RE = /^[a-z0-9_-]{2,16}$/;
const SNAPSHOT_KEY = "i18n.playerLangs";
const DEFAULT_DISPLAY_NAMES = Object.freeze({
  en: "English", es: "Espanol", pt: "Portugues", tr: "Turkce", ro: "Romana", fr: "Francais",
});

let initialized = false;
let loadedOnce = false;
let defaultLang = "en";
let allowPlayerOverride = true;
let enabledLangs = [...DEFAULT_ENABLED_LANGS];

const catalogs = new Map(); // langCode -> Map<key, string>
const playerLangs = new Map(); // playerId -> langCode
let profileAdapter = null;
let unsubs = [];

function normalizeLangCode(raw) {
  if (typeof raw !== "string") return "";
  const code = raw.trim().toLowerCase();
  return code && !FORBIDDEN_KEYS.has(code) && LANG_CODE_RE.test(code) ? code : "";
}

function flattenCatalog(rawObj, outMap, prefix = "", depth = 0) {
  if (!isPlainObject(rawObj) || depth > 2) return;
  for (const key of Object.keys(rawObj)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (FORBIDDEN_KEYS.has(fullKey)) continue;
    const val = rawObj[key];
    if (typeof val === "string") outMap.set(fullKey, val);
    else if (isPlainObject(val) && depth < 2) flattenCatalog(val, outMap, fullKey, depth + 1);
  }
}

function readLangFiles(lang) {
  const map = new Map();
  const candidates = [
    `addons/amxmodx/configs/reze/lang/${lang}.json`,
    `addons/reze/configs/lang/${lang}.json`,
    `addons/amxmodx/configs/reze/lang/${lang}.local.json`,
    `addons/reze/configs/lang/${lang}.local.json`,
  ];
  let foundAny = false;
  for (const relPath of candidates) {
    if (!reze.server?.fileExists?.(relPath)) continue;
    const raw = reze.server.readFile(relPath);
    if (!raw || raw.trim() === "") continue;
    try {
      const parsed = JSON.parse(raw);
      if (isPlainObject(parsed)) {
        flattenCatalog(parsed, map);
        foundAny = true;
      } else {
        reze.server?.error?.(`[ReZE i18n] ${relPath}: root must be a JSON object`);
      }
    } catch (err) {
      reze.server?.error?.(`[ReZE i18n] Failed to parse ${relPath}: ${err}`);
    }
  }
  return foundAny ? map : null;
}

function readI18nConfig() {
  const rawEnabled = cfg.get("i18n.enabled_langs", DEFAULT_ENABLED_LANGS);
  const parsedEnabled = [];
  if (Array.isArray(rawEnabled)) {
    for (const entry of rawEnabled) {
      const code = normalizeLangCode(String(entry || ""));
      if (code && !parsedEnabled.includes(code)) parsedEnabled.push(code);
    }
  }
  enabledLangs = parsedEnabled.length > 0 ? parsedEnabled : [...DEFAULT_ENABLED_LANGS];
  const cfgDefault = normalizeLangCode(String(cfg.get("i18n.default_lang", "en") || "en"));
  defaultLang = cfgDefault && enabledLangs.includes(cfgDefault) ? cfgDefault : enabledLangs[0] || "en";
  allowPlayerOverride = Boolean(cfg.get("i18n.allow_player_override", true));
}

/** Reload `core.i18n` settings and all locale JSON dictionaries from disk/VFS. */
export function reloadI18n() {
  readI18nConfig();
  catalogs.clear();
  for (const lang of new Set([...enabledLangs, defaultLang, "en"])) {
    const dict = readLangFiles(lang);
    if (dict) catalogs.set(lang, dict);
  }
  loadedOnce = true;
  for (const [pid, lang] of [...playerLangs.entries()]) {
    if (!enabledLangs.includes(lang)) playerLangs.delete(pid);
  }
  return catalogs.size;
}

function ensureLoaded() {
  if (!loadedOnce) reloadI18n();
}

function interpolate(template, vars) {
  if (!vars || typeof vars !== "object") return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, token) => {
    if (FORBIDDEN_KEYS.has(token) || !Object.prototype.hasOwnProperty.call(vars, token)) return match;
    const val = vars[token];
    return val === undefined || val === null ? match : String(val);
  });
}

function syncPlayerLangFromProfile(playerId) {
  if (!isValidPlayerId(playerId) || !profileAdapter?.getLang) return;
  const saved = normalizeLangCode(profileAdapter.getLang(playerId));
  if (saved && enabledLangs.includes(saved)) playerLangs.set(playerId, saved);
  else playerLangs.delete(playerId);
}

/** Register a profile persistence bridge (`{ getLang(id), setLang(id, lang) }`). */
export function registerProfileAdapter(adapter) {
  profileAdapter = adapter && typeof adapter === "object"
    ? {
        getLang: typeof adapter.getLang === "function" ? adapter.getLang : null,
        setLang: typeof adapter.setLang === "function" ? adapter.setLang : null,
      }
    : null;
}

/** Return the server's configured default language code (e.g. `"en"`). */
export function getDefaultLang() { ensureLoaded(); return defaultLang; }

/** Return whether players are allowed to override their language with `/lang`. */
export function isPlayerOverrideAllowed() { ensureLoaded(); return allowPlayerOverride; }

/** Return a copy of enabled language codes in configured order. */
export function getEnabledLangs() { ensureLoaded(); return enabledLangs.slice(); }

/** Return the human-readable native display name for a language code. */
export function getLangDisplayName(lang) {
  ensureLoaded();
  const code = normalizeLangCode(lang);
  if (!code) return "";
  return catalogs.get(code)?.get("meta.native_name") || DEFAULT_DISPLAY_NAMES[code] || code.toUpperCase();
}

/** Return the active language code for a player ID (respecting `allow_player_override`). */
export function getPlayerLang(playerId) {
  ensureLoaded();
  if (!allowPlayerOverride || !isValidPlayerId(playerId)) return defaultLang;
  const cached = playerLangs.get(playerId);
  if (cached && enabledLangs.includes(cached)) return cached;
  if (profileAdapter?.getLang) {
    const fromProfile = normalizeLangCode(profileAdapter.getLang(playerId));
    if (fromProfile && enabledLangs.includes(fromProfile)) {
      playerLangs.set(playerId, fromProfile);
      return fromProfile;
    }
  }
  return defaultLang;
}

/** Set a player's display language and persist it on their profile when available. */
export function setPlayerLang(playerId, lang) {
  ensureLoaded();
  if (!allowPlayerOverride || !isValidPlayerId(playerId)) return false;
  const code = normalizeLangCode(lang);
  if (!code || !enabledLangs.includes(code)) return false;
  playerLangs.set(playerId, code);
  if (profileAdapter?.setLang) {
    try {
      profileAdapter.setLang(playerId, code);
    } catch (err) {
      reze.server?.error?.(`[ReZE i18n] Failed to persist lang '${code}' for #${playerId}: ${err}`);
    }
  }
  return true;
}

function resolveLangArg(playerOrLang) {
  if (typeof playerOrLang === "string") return normalizeLangCode(playerOrLang) || defaultLang;
  if (typeof playerOrLang === "number") return getPlayerLang(playerOrLang);
  if (playerOrLang && typeof playerOrLang === "object") {
    const explicit = typeof playerOrLang.lang === "string" ? normalizeLangCode(playerOrLang.lang) : "";
    if (explicit) return explicit;
    if (typeof playerOrLang.id === "number") return getPlayerLang(playerOrLang.id);
  }
  return defaultLang;
}

/**
 * Translate `key` for a player ID, player object, or explicit language code.
 * Fallback chain: `player.lang` -> `core.i18n.default_lang` -> `"en"` -> `key`.
 */
export function t(playerOrLang, key, vars = null) {
  ensureLoaded();
  if (typeof key !== "string" || !key || FORBIDDEN_KEYS.has(key)) return String(key ?? "");
  const lang = resolveLangArg(playerOrLang);
  let template = catalogs.get(lang)?.get(key);
  if (template === undefined && lang !== defaultLang) template = catalogs.get(defaultLang)?.get(key);
  if (template === undefined && defaultLang !== "en" && lang !== "en") template = catalogs.get("en")?.get(key);
  return template === undefined ? key : interpolate(template, vars);
}

/** Broadcast a localized chat message to all connected human players. */
export function broadcastChat(key, vars = null) {
  ensureLoaded();
  const humans = [];
  const langs = new Set();
  for (const p of reze.players?.all?.() || []) {
    if (!p || !p.connected || p.bot || p.hltv) continue;
    humans.push(p);
    langs.add(getPlayerLang(p.id));
  }
  if (langs.size <= 1) {
    const msg = t(langs.size === 1 ? [...langs][0] : defaultLang, key, vars);
    if (typeof reze.hud?.chat === "function") reze.hud.chat(0, msg);
    else reze.players?.chat?.(msg);
    return;
  }
  for (const p of humans) p.chat?.(t(p.id, key, vars));
}

/** Open the interactive CS 1.6 `/lang` language selection menu for a player. */
export function openLangMenu(playerId) {
  ensureLoaded();
  const p = reze.players?.byId?.(playerId);
  if (!p || !p.connected || p.bot || p.hltv) return false;
  if (!allowPlayerOverride) {
    p.chat?.(t(playerId, "lang.override_disabled"));
    return false;
  }
  const current = getPlayerLang(playerId);
  const items = enabledLangs.map((code) => ({
    id: code,
    label: `\\w${getLangDisplayName(code)} \\d(${code.toUpperCase()})${code === current ? ` ${t(playerId, "lang.active_tag")}` : ""}`,
    enabled: true,
  }));
  p.showMenu(
    { title: t(playerId, "lang.menu_title"), items, timeoutSec: 30, exitOption: true },
    (_idx, chosenCode) => {
      if (chosenCode && setPlayerLang(playerId, chosenCode)) {
        p.chat?.(t(playerId, "lang.changed", {
          language: getLangDisplayName(chosenCode),
          code: chosenCode.toUpperCase(),
        }));
      }
    }
  );
  return true;
}

function handleLangCommand(playerId, rawArg) {
  const p = reze.players?.byId?.(playerId);
  if (!p || !p.connected || p.bot || p.hltv) return false;
  if (!allowPlayerOverride) {
    p.chat?.(t(playerId, "lang.override_disabled"));
    return false;
  }
  const arg = String(rawArg || "").trim().toLowerCase();
  if (!arg) return openLangMenu(playerId);
  if (setPlayerLang(playerId, arg)) {
    p.chat?.(t(playerId, "lang.changed", { language: getLangDisplayName(arg), code: arg.toUpperCase() }));
    return true;
  }
  p.chat?.(t(playerId, "lang.invalid", { langs: enabledLangs.join(", ") }));
  return false;
}

/** Initialize the i18n subsystem, hot-reload hooks, profile bridge, and `/lang` command. */
export function initI18n(deps = {}) {
  if (initialized) return;
  initialized = true;
  if (deps.profileAdapter) {
    registerProfileAdapter(deps.profileAdapter);
  } else if (deps.profiles) {
    const profMod = deps.profiles;
    registerProfileAdapter({
      getLang(playerId) {
        const prof = profMod.getLoadedProfile?.(playerId);
        return prof && typeof prof.lang === "string" ? prof.lang : "";
      },
      setLang(playerId, lang) {
        const prof = profMod.getProfileForPlayerId?.(playerId);
        if (!prof) return false;
        prof.lang = lang;
        if (prof.profileId) profMod.markDirty?.(prof.profileId);
        if (typeof reze.server?.writeFileAtomic === "function") profMod.saveProfileNow?.(prof);
        return true;
      },
    });
  }

  reloadI18n();
  unsubs = [
    cfg.onReload(() => reloadI18n()),
    reze.on("player_disconnect", (ev) => { if (ev?.playerId) playerLangs.delete(ev.playerId); }),
  ];
  if (deps.core?.on) {
    unsubs.push(deps.core.on("profile_loaded", (ev) => { if (ev?.playerId) syncPlayerLangFromProfile(ev.playerId); }));
  }
  if (deps.commands?.registerCommand) {
    unsubs.push(deps.commands.registerCommand({
      id: "core.lang",
      chat: ["lang", "language"],
      console: ["reze_lang", "lang"],
      description: "Choose your display language",
      helpCategory: "prefs",
      handler({ player, playerId, args }) {
        return player ? handleLangCommand(playerId, Array.isArray(args) ? args[0] || "" : "") : false;
      },
    }));
  } else {
    unsubs.push(reze.on("client_command", (ev) => {
      const p = ev?.player;
      if (!p || !p.connected || p.bot || p.hltv) return;
      const cmd = String(ev.command || "").toLowerCase();
      if (cmd === "reze_lang" || cmd === "lang") {
        ev.cancel?.();
        handleLangCommand(p.id, stripQuotes(ev.args || "").split(/\s+/)[0] || "");
      } else if (cmd === "say" || cmd === "say_team") {
        const text = stripQuotes(ev.args || "").trim();
        const m = /^[!/](?:lang|language)(?:\s+(\S+))?$/i.exec(text);
        if (m) {
          ev.cancel?.();
          handleLangCommand(p.id, m[1] || "");
        }
      }
    }));
  }
}

/** Persist active slot language choices across `reze_js_reload`. */
export function snapshotI18n() {
  reze.state?.set?.(SNAPSHOT_KEY, [...playerLangs.entries()]);
}

/** Restore active slot language choices after `reze_js_reload`. */
export function restoreI18n() {
  ensureLoaded();
  const saved = reze.state?.get?.(SNAPSHOT_KEY);
  if (typeof reze.state?.del === "function") reze.state.del(SNAPSHOT_KEY);
  if (!Array.isArray(saved)) return;
  for (const entry of saved) {
    if (!Array.isArray(entry) || entry.length !== 2) continue;
    const code = normalizeLangCode(entry[1]);
    if (isValidPlayerId(entry[0]) && code && enabledLangs.includes(code)) playerLangs.set(entry[0], code);
  }
}

/** Tear down all i18n listeners, commands, caches, and profile hooks. */
export function cleanupI18n() {
  while (unsubs.length > 0) {
    const fn = unsubs.pop();
    if (typeof fn === "function") fn();
  }
  playerLangs.clear();
  catalogs.clear();
  profileAdapter = null;
  defaultLang = "en";
  allowPlayerOverride = true;
  enabledLangs = [...DEFAULT_ENABLED_LANGS];
  loadedOnce = false;
  initialized = false;
}
