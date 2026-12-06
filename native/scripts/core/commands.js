/**
 * ReZE Native — Unified Chat, Client-Console & Server Command Registry (`core/commands.js`)
 *
 * Centralizes command parsing, permission/team/alive/cooldown checks, collision
 * diagnostics, and `/help` discovery so modules and custom plugins do not have to
 * manually hook `client_command` or hand-parse `say` / `say_team`.
 */

import * as reze from "reze";
import * as core from "./engine.js";
import { stripQuotes, tokenizeArgs } from "./utils.js";

const VALID_HELP_CATEGORIES = new Set(["combat", "rpg", "team", "prefs", "custom"]);

let initialized = false;
const commandsById = new Map();
const chatTriggers = new Map();
const consoleTriggers = new Map();
const serverTriggers = new Map();
const registeredNativeServerCmds = new Set();
const cooldowns = new Map();

let isAdminChecker = null;
let hasAllFlagsChecker = null;
let unsubClientCommand = null;
let unsubPlayerDisconnect = null;

function toStringList(value) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.map((v) => String(v || ""));
  return [];
}

function normalizeChatTriggers(raw) {
  const out = [];
  for (const entry of toStringList(raw)) {
    const cleaned = entry.trim().toLowerCase().replace(/^[/!]+/, "");
    if (!cleaned || /\s/.test(cleaned)) continue;
    if (!out.includes(cleaned)) out.push(cleaned);
  }
  return out;
}

function normalizeConsoleTriggers(raw) {
  const out = [];
  for (const entry of toStringList(raw)) {
    const cleaned = entry.trim().toLowerCase();
    if (!cleaned || /\s/.test(cleaned)) continue;
    if (!out.includes(cleaned)) out.push(cleaned);
  }
  return out;
}

function normalizeServerTriggers(raw, fallbackTriggers) {
  if (raw === true) return fallbackTriggers.slice();
  if (!raw) return [];
  return normalizeConsoleTriggers(raw);
}

function clearPlayerCooldowns(playerId) {
  const prefix = `${playerId}:`;
  for (const key of [...cooldowns.keys()]) {
    if (key.startsWith(prefix)) cooldowns.delete(key);
  }
}

function clearCommandCooldowns(cmdId) {
  const suffix = `:${cmdId}`;
  for (const key of [...cooldowns.keys()]) {
    if (key.endsWith(suffix)) cooldowns.delete(key);
  }
}

function ensureNativeServerCommand(cmdName) {
  if (registeredNativeServerCmds.has(cmdName)) return;
  if (typeof reze.registerCommand !== "function") return;
  registeredNativeServerCmds.add(cmdName);
  reze.registerCommand(cmdName, (args) => {
    const cmdId = serverTriggers.get(cmdName);
    if (!cmdId) return;
    const entry = commandsById.get(cmdId);
    if (!entry) return;
    const argList = Array.isArray(args) ? args.map((a) => String(a)) : [];
    dispatchCommand(entry, null, argList, argList.join(" "), "server", cmdName, null);
  });
}

function makeReplyFn(player, source) {
  return (msg) => {
    const text = String(msg ?? "");
    if (!player || source === "server") {
      reze.server.print(text.endsWith("\n") ? text : `${text}\n`);
      return;
    }
    if (source === "console" && typeof player.consolePrint === "function") {
      player.consolePrint(text.endsWith("\n") ? text : `${text}\n`);
      return;
    }
    if (typeof player.chat === "function") {
      player.chat(text);
    }
  };
}

function dispatchCommand(entry, player, args, rawArgs, source, command, ev) {
  const reply = makeReplyFn(player, source);

  if (source !== "server") {
    if (!player || !player.connected || player.bot) return;

    if (entry.adminOnly) {
      const ok = typeof isAdminChecker === "function" ? Boolean(isAdminChecker(player.id)) : false;
      if (!ok) {
        reply("^4[ReZE]^1 You do not have permission to use this command.");
        return;
      }
    }

    if (entry.adminFlags) {
      const ok =
        typeof hasAllFlagsChecker === "function"
          ? Boolean(hasAllFlagsChecker(player.id, entry.adminFlags))
          : false;
      if (!ok) {
        reply("^4[ReZE]^1 You do not have the required admin flags for this command.");
        return;
      }
    }

    if (entry.aliveOnly && !player.alive) {
      reply("^4[ReZE]^1 You must be alive to use this command.");
      return;
    }

    if (entry.team === "human" && !core.isHuman(player.id)) {
      reply("^4[ReZE]^1 This command is only available to Humans.");
      return;
    }
    if (entry.team === "zombie" && !core.isZombie(player.id)) {
      reply("^4[ReZE]^1 This command is only available to Zombies.");
      return;
    }

    if (entry.cooldown > 0) {
      const now = Number(reze.server?.gameTime) || 0;
      const cdKey = `${player.id}:${entry.id}`;
      const until = cooldowns.get(cdKey) || 0;
      if (until > now) {
        reply(`^4[ReZE]^1 Please wait ^3${Math.ceil(until - now)}s^1 before using this command again.`);
        return;
      }
    }
  }

  const ctx = {
    player,
    playerId: player ? player.id : 0,
    args,
    rawArgs,
    source,
    command,
    event: ev,
    reply,
  };

  try {
    const result = entry.handler(ctx);
    if (source !== "server" && entry.cooldown > 0 && result !== false) {
      const now = Number(reze.server?.gameTime) || 0;
      cooldowns.set(`${player.id}:${entry.id}`, now + entry.cooldown);
    }
  } catch (err) {
    reze.server.error(`[ReZE Commands] Handler error in '${entry.id}' (${source}): ${err}`);
  }
}

function handleClientCommand(ev) {
  if (!ev || ev.cancelled) return;
  const p = ev.player;
  if (!p || !p.connected || p.bot) return;

  const cmd = String(ev.command || "").toLowerCase();
  if (!cmd) return;

  if (cmd === "say" || cmd === "say_team") {
    const text = stripQuotes(ev.args || "");
    const match = text.match(/^([/!])([^\s]+)(?:\s+([\s\S]*))?$/);
    if (!match) return;

    const trigger = match[2].toLowerCase();
    const cmdId = chatTriggers.get(trigger);
    if (!cmdId) return;

    const entry = commandsById.get(cmdId);
    if (!entry) return;

    const rawArgs = String(match[3] || "").trim();
    const args = tokenizeArgs(rawArgs);
    if (entry.hideChat) ev.cancel();
    dispatchCommand(entry, p, args, rawArgs, "chat", `${match[1]}${trigger}`, ev);
    return;
  }

  const cmdId = consoleTriggers.get(cmd);
  if (!cmdId) return;

  const entry = commandsById.get(cmdId);
  if (!entry) return;

  const rawArgs = String(ev.args || "").trim();
  const args = tokenizeArgs(rawArgs);
  ev.cancel();
  dispatchCommand(entry, p, args, rawArgs, "console", cmd, ev);
}

/**
 * Wire admin permission callbacks without creating a circular dependency on
 * `modules/admin.js`.
 */
export function setAdminChecker(isAdminFn, hasAllFlagsFn = null) {
  isAdminChecker = typeof isAdminFn === "function" ? isAdminFn : null;
  hasAllFlagsChecker = typeof hasAllFlagsFn === "function" ? hasAllFlagsFn : null;
}

/**
 * Register a unified command across chat (`/cmd`, `!cmd`), client console, and
 * optional server/RCON console triggers. Returns an idempotent `unregister()`.
 */
export function registerCommand(spec) {
  if (!spec || typeof spec !== "object") {
    throw new TypeError("registerCommand(spec) requires a specification object");
  }
  if (typeof spec.handler !== "function") {
    throw new TypeError("registerCommand(spec) requires a handler function");
  }

  const chat = normalizeChatTriggers(spec.chat);
  const consoleCmds = normalizeConsoleTriggers(spec.console);
  const serverCmds = normalizeServerTriggers(spec.server, consoleCmds);
  const id = String(spec.id || chat[0] || consoleCmds[0] || serverCmds[0] || "").trim();

  if (!id) {
    throw new TypeError("registerCommand(spec) requires an id or at least one trigger");
  }
  if (chat.length === 0 && consoleCmds.length === 0 && serverCmds.length === 0) {
    throw new TypeError(`Command '${id}' must define at least one chat, console, or server trigger`);
  }

  if (commandsById.has(id)) {
    reze.server.print(`[ReZE Commands] WARNING: Replacing existing command '${id}'.\n`);
    unregisterCommand(id);
  }

  const teamRaw = String(spec.team || "any").toLowerCase();
  const team = teamRaw === "human" || teamRaw === "zombie" ? teamRaw : "any";
  const categoryRaw = String(spec.helpCategory || "custom").toLowerCase();
  const helpCategory = VALID_HELP_CATEGORIES.has(categoryRaw) ? categoryRaw : "custom";

  const entry = {
    id,
    chat,
    console: consoleCmds,
    server: serverCmds,
    description: String(spec.description || "").trim(),
    usage: String(spec.usage || "").trim(),
    helpCategory,
    adminOnly: Boolean(spec.adminOnly),
    adminFlags: String(spec.adminFlags || "").trim(),
    team,
    aliveOnly: Boolean(spec.aliveOnly),
    cooldown: Math.max(0, Number(spec.cooldown) || 0),
    hideChat: spec.hideChat !== false,
    pluginId: String(spec.pluginId || "").trim(),
    handler: spec.handler,
  };

  for (const tr of chat) {
    const prev = chatTriggers.get(tr);
    if (prev && prev !== id) {
      reze.server.print(
        `[ReZE Commands] WARNING: Chat trigger '/${tr}' overridden by '${id}' (was '${prev}').\n`
      );
    }
    chatTriggers.set(tr, id);
  }
  for (const tr of consoleCmds) {
    const prev = consoleTriggers.get(tr);
    if (prev && prev !== id) {
      reze.server.print(
        `[ReZE Commands] WARNING: Console trigger '${tr}' overridden by '${id}' (was '${prev}').\n`
      );
    }
    consoleTriggers.set(tr, id);
  }
  for (const tr of serverCmds) {
    const prev = serverTriggers.get(tr);
    if (prev && prev !== id) {
      reze.server.print(
        `[ReZE Commands] WARNING: Server trigger '${tr}' overridden by '${id}' (was '${prev}').\n`
      );
    }
    serverTriggers.set(tr, id);
    ensureNativeServerCommand(tr);
  }

  commandsById.set(id, entry);
  return () => {
    if (commandsById.get(id) === entry) {
      unregisterCommand(id);
    }
  };
}

/**
 * Remove a registered command and all of its active triggers.
 */
export function unregisterCommand(id) {
  const entry = commandsById.get(id);
  if (!entry) return false;
  commandsById.delete(id);

  for (const tr of entry.chat) {
    if (chatTriggers.get(tr) === id) chatTriggers.delete(tr);
  }
  for (const tr of entry.console) {
    if (consoleTriggers.get(tr) === id) consoleTriggers.delete(tr);
  }
  for (const tr of entry.server) {
    if (serverTriggers.get(tr) === id) serverTriggers.delete(tr);
  }
  clearCommandCooldowns(id);
  return true;
}

/**
 * List registered commands, optionally filtered by `pluginId` or `helpCategory`.
 */
export function listCommands(filter = null) {
  const out = [];
  for (const entry of commandsById.values()) {
    if (filter && typeof filter === "object") {
      if (filter.pluginId && entry.pluginId !== filter.pluginId) continue;
      if (filter.helpCategory && entry.helpCategory !== filter.helpCategory) continue;
    }
    out.push({
      id: entry.id,
      chat: entry.chat.slice(),
      console: entry.console.slice(),
      server: entry.server.slice(),
      description: entry.description,
      usage: entry.usage,
      helpCategory: entry.helpCategory,
      adminOnly: entry.adminOnly,
      adminFlags: entry.adminFlags,
      team: entry.team,
      aliveOnly: entry.aliveOnly,
      cooldown: entry.cooldown,
      pluginId: entry.pluginId,
    });
  }
  return out;
}

/**
 * Return `/help`-eligible entries, optionally filtered by category.
 */
export function getHelpEntries(category = "") {
  const cat = String(category || "").trim().toLowerCase();
  return listCommands(cat ? { helpCategory: cat } : null).filter(
    (entry) => entry.chat.length > 0 || entry.console.length > 0
  );
}

/**
 * Initialize unified command listeners on the `reze` event bridge.
 */
export function initCommands() {
  if (initialized) return;
  initialized = true;
  unsubClientCommand = reze.on("client_command", handleClientCommand);
  unsubPlayerDisconnect = reze.on("player_disconnect", (ev) => {
    if (ev && ev.playerId) clearPlayerCooldowns(ev.playerId);
  });
}

/**
 * Tear down command listeners and clear registry state during context cleanup.
 */
export function cleanupCommands() {
  if (typeof unsubClientCommand === "function") unsubClientCommand();
  if (typeof unsubPlayerDisconnect === "function") unsubPlayerDisconnect();
  unsubClientCommand = null;
  unsubPlayerDisconnect = null;
  commandsById.clear();
  chatTriggers.clear();
  consoleTriggers.clear();
  serverTriggers.clear();
  registeredNativeServerCmds.clear();
  cooldowns.clear();
  isAdminChecker = null;
  hasAllFlagsChecker = null;
  initialized = false;
}
